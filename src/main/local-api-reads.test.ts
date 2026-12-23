// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { OFFLINE_MESHCOM_IDENTITY_ID } from '../shared/offlineProtocolIdentityIds';
import { NodeSqliteDB } from './db-compat';
import { runSchemaUpgrade } from './db-schema-sync';
import {
  parseLocalApiFocus,
  parseLocalApiIdentities,
  readLocalApiMessages,
  readLocalApiMessagesPage,
  readLocalApiNodes,
} from './local-api-reads';

describe('local-api-reads', () => {
  let db: NodeSqliteDB;

  const run = (sql: string, ...params: unknown[]) => {
    db.prepareOnce(sql).run(...(params as never[]));
  };

  const columns = (table: string): string[] =>
    (db.prepareOnce(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);

  beforeEach(() => {
    db = new NodeSqliteDB(':memory:');
    runSchemaUpgrade(db);
  });

  afterEach(() => {
    db.close();
  });

  it('reads MeshCom rows from the offline persist slot, whatever the session id', () => {
    run(
      'INSERT INTO meshcom_messages (identity_id, from_call, text, timestamp) VALUES (?, ?, ?, 100)',
      OFFLINE_MESHCOM_IDENTITY_ID,
      'OE1ABC',
      'persisted',
    );
    run(
      'INSERT INTO meshcom_messages (identity_id, from_call, text, timestamp) VALUES (?, ?, ?, 200)',
      'id-session',
      'OE1ABC',
      'stray',
    );
    run(
      'INSERT INTO meshcom_contacts (callsign, identity_id, node_id, last_heard) VALUES (?, ?, 1, 100)',
      'OE1ABC',
      OFFLINE_MESHCOM_IDENTITY_ID,
    );
    const focus = { identityId: 'id-session', protocol: 'meshcom' as const };
    expect((readLocalApiMessages(db, focus, 10) as { text: string }[]).map((r) => r.text)).toEqual([
      'persisted',
    ]);
    expect((readLocalApiNodes(db, focus) as { callsign: string }[]).map((r) => r.callsign)).toEqual(
      ['OE1ABC'],
    );
  });

  it('scopes Reticulum messages to the identity, newest first, within the limit', () => {
    run(
      'INSERT INTO reticulum_messages (identity_id, sender_id, payload, timestamp) VALUES (?, ?, ?, ?)',
      'ret-a',
      'peer',
      'old',
      100,
    );
    run(
      'INSERT INTO reticulum_messages (identity_id, sender_id, payload, timestamp) VALUES (?, ?, ?, ?)',
      'ret-a',
      'peer',
      'new',
      200,
    );
    run(
      'INSERT INTO reticulum_messages (identity_id, sender_id, payload, timestamp) VALUES (?, ?, ?, ?)',
      'ret-b',
      'peer',
      'other',
      300,
    );
    const focus = { identityId: 'ret-a', protocol: 'reticulum' as const };
    expect(
      (readLocalApiMessages(db, focus, 1) as { payload: string }[]).map((r) => r.payload),
    ).toEqual(['new']);
  });

  it('documents that Meshtastic nodes and Reticulum destinations have no identity column', () => {
    // The Local API doc says these two routes return every identity's rows; this pins why.
    expect(columns('nodes')).not.toContain('identity_id');
    expect(columns('reticulum_destinations')).not.toContain('identity_id');
  });

  it('sanitizes malformed stored mesh beacon metadata in Meshtastic rows', () => {
    run(
      'INSERT INTO messages (identity_id, payload, timestamp, mesh_beacon) VALUES (?, ?, 1, ?)',
      'api-mt',
      'beacon',
      JSON.stringify({ source: 'port37', offerChannelName: 'Ops', psk: 'secret' }),
    );
    run(
      'INSERT INTO messages (identity_id, payload, timestamp, mesh_beacon) VALUES (?, ?, 2, ?)',
      'api-mt',
      'bad',
      JSON.stringify({ source: 'evil', psk: 'secret' }),
    );
    const rows = readLocalApiMessages(db, { identityId: 'api-mt', protocol: 'meshtastic' }, 10) as {
      payload: string;
      mesh_beacon: string | null;
    }[];
    expect(rows.map((r) => r.mesh_beacon)).toEqual([
      null,
      JSON.stringify({ source: 'port37', offerChannelName: 'Ops' }),
    ]);
  });

  it.each([
    [null, null],
    [{ identityId: 'x', protocol: 'carrier-pigeon' }, null],
    [{ identityId: '  ', protocol: 'meshcore' }, null],
    [{ identityId: 7, protocol: 'meshcore' }, null],
    [
      { identityId: ' id-1 ', protocol: 'reticulum' },
      { identityId: 'id-1', protocol: 'reticulum' },
    ],
  ])('parses focus %j as %j', (raw, expected) => {
    expect(parseLocalApiFocus(raw)).toEqual(expected);
  });

  it.each(['meshtastic', 'meshcore', 'meshcom', 'reticulum'] as const)(
    'returns every %s column except channel secrets',
    (protocol) => {
      // channel_key is a 64-bit digest of the channel name and secret: a guessable PSK could be
      // confirmed against it offline, so the API never returns it.
      const DENIED = ['channel_key'];
      const id = protocol === 'meshcom' ? OFFLINE_MESHCOM_IDENTITY_ID : `api-${protocol}`;
      run(
        'INSERT INTO messages (identity_id, payload, timestamp, channel_key) VALUES (?, ?, 1, ?)',
        id,
        'm',
        '0123456789abcdef',
      );
      run(
        'INSERT INTO meshcore_messages (identity_id, payload, timestamp, channel_key) VALUES (?, ?, 1, ?)',
        id,
        'm',
        '0123456789abcdef',
      );
      run('INSERT INTO meshcom_messages (identity_id, text, timestamp) VALUES (?, ?, 1)', id, 'm');
      run(
        'INSERT INTO reticulum_messages (identity_id, sender_id, payload, timestamp) VALUES (?, ?, ?, 1)',
        id,
        'peer',
        'm',
      );
      run('INSERT INTO nodes (node_id, last_heard) VALUES (1, 1)');
      run(
        'INSERT INTO meshcore_contacts (identity_id, node_id, public_key) VALUES (?, 1, ?)',
        id,
        'aa'.repeat(32),
      );
      run(
        'INSERT INTO meshcom_contacts (callsign, identity_id, node_id) VALUES (?, ?, 1)',
        'OE1ABC',
        id,
      );
      run('INSERT INTO reticulum_destinations (destination_hash) VALUES (?)', 'ab'.repeat(16));
      const tables = {
        meshtastic: ['nodes', 'messages'],
        meshcore: ['meshcore_contacts', 'meshcore_messages'],
        meshcom: ['meshcom_contacts', 'meshcom_messages'],
        reticulum: ['reticulum_destinations', 'reticulum_messages'],
      }[protocol];
      const focus = { identityId: id, protocol };
      const answers = [readLocalApiNodes(db, focus), readLocalApiMessages(db, focus, 10)];
      answers.forEach((rows, i) => {
        expect(rows).toHaveLength(1);
        const keys = Object.keys(rows[0] as object).sort();
        expect(keys).toEqual(
          columns(tables[i])
            .filter((c) => !DENIED.includes(c))
            .sort(),
        );
      });
    },
  );

  it('returns nothing without a focus, and rejects a cursor when focus is lost', () => {
    expect(readLocalApiNodes(db, null)).toEqual([]);
    expect(readLocalApiMessages(db, null, 10)).toEqual([]);
    expect(readLocalApiMessagesPage(db, null, { limit: 10, cursor: 'any' })).toEqual({
      ok: false,
      error: 'invalid_cursor',
    });
  });
});

describe('local-api-reads pagination and identities', () => {
  let db: NodeSqliteDB;
  const run = (sql: string, ...params: unknown[]) => {
    db.prepareOnce(sql).run(...(params as never[]));
  };

  beforeEach(() => {
    db = new NodeSqliteDB(':memory:');
    runSchemaUpgrade(db);
  });

  afterEach(() => {
    db.close();
  });

  it.each(['meshtastic', 'meshcore', 'meshcom', 'reticulum'] as const)(
    'pages %s messages newest-first without duplicates',
    (protocol) => {
      const identityId = protocol === 'meshcom' ? OFFLINE_MESHCOM_IDENTITY_ID : `page-${protocol}`;
      if (protocol === 'meshtastic') {
        for (const [timestamp, payload] of [
          [100, 'one'],
          [200, 'two'],
          [300, 'three'],
        ] as const) {
          run(
            'INSERT INTO messages (identity_id, payload, timestamp) VALUES (?, ?, ?)',
            identityId,
            payload,
            timestamp,
          );
        }
      } else if (protocol === 'meshcore') {
        for (const [timestamp, payload] of [
          [100, 'one'],
          [200, 'two'],
          [300, 'three'],
        ] as const) {
          run(
            'INSERT INTO meshcore_messages (identity_id, payload, timestamp) VALUES (?, ?, ?)',
            identityId,
            payload,
            timestamp,
          );
        }
      } else if (protocol === 'meshcom') {
        for (const [timestamp, text] of [
          [100, 'one'],
          [200, 'two'],
          [300, 'three'],
        ] as const) {
          run(
            'INSERT INTO meshcom_messages (identity_id, text, timestamp) VALUES (?, ?, ?)',
            identityId,
            text,
            timestamp,
          );
        }
      } else {
        for (const [timestamp, payload] of [
          [100, 'one'],
          [200, 'two'],
          [300, 'three'],
        ] as const) {
          run(
            'INSERT INTO reticulum_messages (identity_id, sender_id, payload, timestamp) VALUES (?, ?, ?, ?)',
            identityId,
            'peer',
            payload,
            timestamp,
          );
        }
      }
      const focus = { identityId, protocol };
      const first = readLocalApiMessagesPage(db, focus, { limit: 2, cursor: null });
      expect(first.ok).toBe(true);
      if (!first.ok) return;
      const firstPayloads = first.page.messages.map(
        (r) => (r as { payload?: string; text?: string }).payload ?? (r as { text?: string }).text,
      );
      expect(firstPayloads).toEqual(['three', 'two']);
      expect(first.page.nextCursor).not.toBeNull();

      const second = readLocalApiMessagesPage(db, focus, {
        limit: 2,
        cursor: first.page.nextCursor,
      });
      expect(second.ok).toBe(true);
      if (!second.ok) return;
      const secondPayloads = second.page.messages.map(
        (r) => (r as { payload?: string; text?: string }).payload ?? (r as { text?: string }).text,
      );
      expect(secondPayloads).toEqual(['one']);
      expect(second.page.nextCursor).toBeNull();
    },
  );

  it('rejects malformed or wrong-protocol cursors', () => {
    const meshtastic = { identityId: 'mt-a', protocol: 'meshtastic' as const };
    run(
      'INSERT INTO messages (identity_id, payload, timestamp) VALUES (?, ?, ?)',
      'mt-a',
      'one',
      100,
    );
    run(
      'INSERT INTO messages (identity_id, payload, timestamp) VALUES (?, ?, ?)',
      'mt-a',
      'two',
      200,
    );
    const page = readLocalApiMessagesPage(db, meshtastic, { limit: 1, cursor: null });
    expect(page.ok).toBe(true);
    if (!page.ok) return;
    expect(page.page.nextCursor).not.toBeNull();

    expect(
      readLocalApiMessagesPage(
        db,
        { identityId: 'mc-a', protocol: 'meshcore' },
        {
          limit: 1,
          cursor: page.page.nextCursor,
        },
      ),
    ).toEqual({ ok: false, error: 'invalid_cursor' });
    expect(readLocalApiMessagesPage(db, meshtastic, { limit: 1, cursor: 'not-a-cursor' })).toEqual({
      ok: false,
      error: 'invalid_cursor',
    });
    expect(
      readLocalApiMessagesPage(
        db,
        { identityId: 'mt-b', protocol: 'meshtastic' },
        { limit: 1, cursor: page.page.nextCursor },
      ),
    ).toEqual({ ok: false, error: 'invalid_cursor' });
  });

  it('keeps the MeshCore receipt cutoff fixed across cursor pages', () => {
    const day = 24 * 60 * 60 * 1000;
    vi.useFakeTimers();
    try {
      const start = Date.UTC(2026, 0, 1);
      vi.setSystemTime(start);
      const identityId = 'mc-cutoff';
      const focus = { identityId, protocol: 'meshcore' as const };
      run(
        'INSERT INTO meshcore_messages (identity_id, payload, timestamp, received_at) VALUES (?, ?, ?, ?)',
        identityId,
        'future-receipt',
        start + 2 * day,
        start + day + 1000,
      );
      run(
        'INSERT INTO meshcore_messages (identity_id, payload, timestamp, received_at) VALUES (?, ?, ?, NULL)',
        identityId,
        'older',
        start + day + day / 2,
      );
      const first = readLocalApiMessagesPage(db, focus, { limit: 1, cursor: null });
      expect(first.ok).toBe(true);
      if (!first.ok) return;
      expect(first.page.messages.map((r) => (r as { payload: string }).payload)).toEqual([
        'future-receipt',
      ]);
      expect(first.page.nextCursor).not.toBeNull();

      // Once the future receipt passes the current cutoff it sorts older than the first cursor's
      // timestamp; reusing the first page's cutoff must not surface the same row again.
      vi.setSystemTime(start + day + 5000);
      const second = readLocalApiMessagesPage(db, focus, {
        limit: 1,
        cursor: first.page.nextCursor,
      });
      expect(second.ok).toBe(true);
      if (!second.ok) return;
      expect(second.page.messages.map((r) => (r as { payload: string }).payload)).toEqual([
        'older',
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('drops malformed identity directory entries and deduplicates ids', () => {
    const parsed = parseLocalApiIdentities([
      {
        identityId: 'id-1',
        protocol: 'meshtastic',
        displayName: '  Home  ',
        selfNodeNum: 42,
        focused: true,
        connection: { status: 'connected', mqttStatus: 'disconnected', connectionType: 'BLE' },
      },
      { identityId: 'id-1', protocol: 'meshcore', focused: false },
      { identityId: 'bad', protocol: 'carrier-pigeon' },
      { identityId: 'id-2', protocol: 'meshcore', focused: false, connection: {} },
    ]);
    expect(parsed).toEqual([
      {
        identityId: 'id-1',
        protocol: 'meshtastic',
        displayName: 'Home',
        selfNodeNum: 42,
        focused: true,
        connection: { status: 'connected', mqttStatus: 'disconnected', connectionType: 'BLE' },
      },
    ]);
    expect(parseLocalApiIdentities('not-an-array')).toBeNull();
  });
});
