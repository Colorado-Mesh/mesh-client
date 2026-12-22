// @vitest-environment node
import type { IpcMain } from 'electron';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { IDENTITY_HYDRATION_INITIAL_NODE_LIMIT } from '../shared/identityNodeHydrationLimits';
import { NodeSqliteDB } from './db-compat';
import { runSchemaUpgrade } from './db-schema-sync';
import {
  readMeshcoreIdentityHydration,
  readMeshtasticIdentityHydration,
  readMeshtasticMessages,
  readNodesTableForHydration,
  registerIdentityHydrationIpcHandlers,
} from './identityHydrationSnapshot';

describe('identity hydration IPC handlers', () => {
  const CHANNELS = [
    'db:getMessages',
    'db:getMeshtasticIdentityHydration',
    'db:getMeshcoreIdentityHydration',
  ] as const;

  function register() {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const ipcMain = {
      handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => {
        handlers.set(channel, handler);
      },
    } as unknown as IpcMain;
    const refused = new Error('untrusted sender');
    const assertIpcSender = vi.fn((event: unknown) => {
      if (event !== 'trusted') throw refused;
    });
    const getDbForIpc = vi.fn(() => null);
    const finishDbIpcHandler = vi.fn();
    const wasDatabaseCreatedThisLaunch = vi.fn(() => true);
    registerIdentityHydrationIpcHandlers({
      ipcMain,
      assertIpcSender,
      getDbForIpc,
      finishDbIpcHandler,
      wasDatabaseCreatedThisLaunch,
    });
    return {
      handlers,
      refused,
      assertIpcSender,
      getDbForIpc,
      finishDbIpcHandler,
      wasDatabaseCreatedThisLaunch,
    };
  }

  it.each([true, false])(
    'db:wasCreatedThisLaunch answers the main-process flag (%s)',
    (created) => {
      const { handlers, wasDatabaseCreatedThisLaunch, assertIpcSender } = register();
      wasDatabaseCreatedThisLaunch.mockReturnValue(created);
      expect(handlers.get('db:wasCreatedThisLaunch')?.('trusted')).toBe(created);
      expect(assertIpcSender).toHaveBeenCalledWith('trusted', 'db:wasCreatedThisLaunch');
    },
  );

  it('db:wasCreatedThisLaunch refuses an untrusted sender before reading the flag', () => {
    const { handlers, refused, wasDatabaseCreatedThisLaunch } = register();
    expect(() => handlers.get('db:wasCreatedThisLaunch')?.('untrusted')).toThrow(refused);
    expect(wasDatabaseCreatedThisLaunch).not.toHaveBeenCalled();
  });

  it.each(CHANNELS)('%s checks the sender before it opens the database', (channel) => {
    const { handlers, refused, assertIpcSender, getDbForIpc, finishDbIpcHandler } = register();
    const handler = handlers.get(channel);
    expect(handler).toBeDefined();
    handler?.('untrusted');
    expect(assertIpcSender).toHaveBeenCalledWith('untrusted', channel);
    expect(getDbForIpc).not.toHaveBeenCalled();
    expect(finishDbIpcHandler).toHaveBeenCalledWith(channel, refused);
    // A trusted sender reaches the database.
    handler?.('trusted');
    expect(getDbForIpc).toHaveBeenCalledWith(channel);
  });
});

describe('identityHydrationSnapshot', () => {
  let db: NodeSqliteDB | undefined;

  afterEach(() => {
    db?.close();
    db = undefined;
  });

  function openDb(): NodeSqliteDB {
    db = new NodeSqliteDB(':memory:');
    runSchemaUpgrade(db);
    return db;
  }

  it('reads Meshtastic nodes + contacts + messages in one snapshot', () => {
    const d = openDb();
    d.prepareOnce(
      `INSERT INTO nodes (node_id, long_name, short_name, hw_model, battery, snr, last_heard, favorited, source)
       VALUES (1, 'A', 'A1', 'T', 50, 0, 1, 0, 'rf')`,
    ).run();
    d.prepareOnce(
      `INSERT INTO messages (sender_id, sender_name, payload, channel, timestamp)
       VALUES (1, 'A', 'hi', 0, 100)`,
    ).run();
    d.prepareOnce(
      `INSERT INTO meshcore_contacts (node_id, public_key, adv_name, contact_type, last_advert, hops_away)
       VALUES (2, 'aa', 'MC', 1, 1, 1)`,
    ).run();
    const snap = readMeshtasticIdentityHydration(d, 'offline-meshtastic', 10);
    expect(snap.nodes).toHaveLength(1);
    expect(snap.meshcoreContacts).toHaveLength(1);
    expect(snap.messages).toHaveLength(1);
  });

  it('decodes Mesh Beacon metadata from the persisted column', () => {
    const d = openDb();
    d.prepareOnce(
      `INSERT INTO messages (sender_id, sender_name, payload, channel, timestamp, mesh_beacon)
       VALUES (9, 'Peer', '', 0, 100, ?)`,
    ).run(JSON.stringify({ source: 'port37', offerChannelName: 'Ops', psk: 'strip' }));
    const snap = readMeshtasticIdentityHydration(d, 'offline-meshtastic', 10);
    expect((snap.messages as { meshBeacon?: unknown }[])[0]?.meshBeacon).toEqual({
      source: 'port37',
      offerChannelName: 'Ops',
    });
  });

  it('loads the most recently stored Meshtastic rows with their receipt, whatever their radio time', () => {
    const d = openDb();
    const insert = d.prepareOnce(
      `INSERT INTO messages (sender_id, sender_name, payload, channel, timestamp, received_at)
       VALUES (1, 'A', ?, 0, ?, ?)`,
    );
    insert.run('first in', 1_700_000_000_000, 1_700_000_000_000);
    insert.run('second in', 1_700_000_060_000, 1_700_000_060_000);
    // A Store & Forward replay heard by another radio two hours earlier, stored last.
    insert.run('replayed', 1_699_992_800_000, 1_700_000_120_000);
    const snap = readMeshtasticIdentityHydration(d, 'offline-meshtastic', 2);
    const rows = snap.messages as { payload: string; receivedAt: number }[];
    expect(rows.map((row) => [row.payload, row.receivedAt]).sort()).toEqual([
      ['replayed', 1_700_000_120_000],
      ['second in', 1_700_000_060_000],
    ]);
  });

  it('keeps rows copied in by a database merge out of the newest window', () => {
    const d = openDb();
    d.prepareOnce(
      `INSERT INTO messages (sender_id, sender_name, payload, channel, timestamp, received_at)
       VALUES (1, 'A', 'received today', 0, ?, ?)`,
    ).run(1_700_000_000_000, 1_700_000_000_000);
    // A merge inserts old rows without receipts after newer ones (`mergeDatabase`).
    d.prepareOnce(
      `INSERT INTO messages (sender_id, sender_name, payload, channel, timestamp)
       VALUES (2, 'B', 'merged from last year', 0, ?)`,
    ).run(1_670_000_000_000);
    const rows = readMeshtasticMessages(d, 'offline-meshtastic', undefined, 1) as {
      payload: string;
    }[];
    expect(rows.map((row) => row.payload)).toEqual(['received today']);
  });

  it('limits nodes table hydration to newest last_heard rows', () => {
    const d = openDb();
    const insert = d.prepareOnce(
      `INSERT INTO nodes (node_id, long_name, short_name, hw_model, battery, snr, last_heard, favorited, source)
       VALUES (@node_id, 'N', 'n', 'T', 50, 0, @last_heard, 0, 'rf')`,
    );
    for (let i = 1; i <= 5; i++) {
      insert.run({ node_id: i, last_heard: i });
    }
    const rows = readNodesTableForHydration(d, 2) as { node_id: number; last_heard: number }[];
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.node_id)).toEqual([5, 4]);
    const full = readNodesTableForHydration(d, undefined);
    expect(full).toHaveLength(5);
    expect(IDENTITY_HYDRATION_INITIAL_NODE_LIMIT).toBe(2000);
  });

  it('reads MeshCore contacts + hops + messages in one snapshot', () => {
    const d = openDb();
    d.prepareOnce(
      `INSERT INTO meshcore_contacts (node_id, public_key, adv_name, contact_type, last_advert, hops_away)
       VALUES (3, 'bb', 'R', 2, 1, 0)`,
    ).run();
    d.prepareOnce(
      `INSERT INTO meshcore_hop_history (node_id, timestamp, hops, snr, rssi) VALUES (3, 1, 2, 1, -70)`,
    ).run();
    d.prepareOnce(
      `INSERT INTO meshcore_messages (sender_id, sender_name, payload, channel_idx, timestamp, status)
       VALUES (3, 'R', 'ping', 0, 50, 'acked')`,
    ).run();
    const snap = readMeshcoreIdentityHydration(d, 'offline-meshcore');
    expect(snap.contacts).toHaveLength(1);
    expect(snap.hopHistory).toHaveLength(1);
    expect(snap.messages.length).toBeGreaterThanOrEqual(1);
  });
});
