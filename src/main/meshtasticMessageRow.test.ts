// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';

import { NodeSqliteDB } from './db-compat';
import { runSchemaUpgrade } from './db-schema-sync';
import {
  deleteFailedMeshtasticOutboundOn,
  type MeshtasticMessageRowParams,
  persistMeshtasticMessage,
  updateMeshtasticMessageReceivedViaOn,
  updateMeshtasticMessageStatusOn,
} from './meshtasticMessageRow';

describe('persistMeshtasticMessage', () => {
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

  const row: MeshtasticMessageRowParams = {
    identity_id: 'offline-meshtastic',
    sender_id: 0xaaaa,
    sender_name: 'Peer',
    payload: 'replayed',
    channel: 0,
    timestamp: 1_699_992_800_000,
    packet_id: 4242,
    status: 'acked',
    error: null,
    emoji: null,
    reply_id: null,
    to_node: null,
    mqtt_status: null,
    received_via: 'rf',
    reply_preview_text: null,
    reply_preview_sender: null,
    rx_hops: null,
    via_store_forward: 0,
    radio_node_id: null,
    channel_key: null,
    received_at: 1_700_000_120_000,
    mesh_beacon: null,
    local_outbound: 0,
  };

  it('stores the first receipt and keeps it when the same packet is saved again', () => {
    const d = openDb();
    expect(persistMeshtasticMessage(d, row).changes).toBe(1);
    expect(persistMeshtasticMessage(d, { ...row, received_at: 1_700_000_900_000 }).changes).toBe(0);
    expect(d.prepareOnce('SELECT payload, timestamp, received_at FROM messages').all()).toEqual([
      { payload: 'replayed', timestamp: 1_699_992_800_000, received_at: 1_700_000_120_000 },
    ]);
  });

  it('stores Mesh Beacon metadata JSON on the row', () => {
    const d = openDb();
    const meshBeacon = JSON.stringify({
      source: 'port37',
      offerChannelName: 'Ops',
      offerRegion: 1,
      offerPreset: 3,
      offerFrequencySlot: 2,
    });
    expect(persistMeshtasticMessage(d, { ...row, mesh_beacon: meshBeacon }).changes).toBe(1);
    expect(d.prepareOnce('SELECT mesh_beacon FROM messages').all()).toEqual([
      { mesh_beacon: meshBeacon },
    ]);
  });

  it('stores no receipt when the renderer sends none', () => {
    const d = openDb();
    expect(persistMeshtasticMessage(d, { ...row, received_at: null }).changes).toBe(1);
    expect(d.prepareOnce('SELECT received_at FROM messages').all()).toEqual([
      { received_at: null },
    ]);
  });

  it('backfills receipt when a legacy row had none and never overwrites an existing one', () => {
    const d = openDb();
    d.prepareOnce(
      'INSERT INTO messages (sender_id, sender_name, payload, channel, timestamp, packet_id) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(row.sender_id, row.sender_name, row.payload, row.channel, row.timestamp, row.packet_id);
    expect(persistMeshtasticMessage(d, row).changes).toBe(1);
    expect(d.prepareOnce('SELECT received_at FROM messages').all()).toEqual([
      { received_at: row.received_at },
    ]);
    expect(persistMeshtasticMessage(d, { ...row, received_at: 1_800_000_000_000 }).changes).toBe(0);
    expect(d.prepareOnce('SELECT received_at FROM messages').all()).toEqual([
      { received_at: row.received_at },
    ]);
  });

  it('scopes received-via upgrades to the sender when one is provided', () => {
    const d = openDb();
    persistMeshtasticMessage(d, { ...row, sender_id: 0xaaaa, received_via: 'mqtt' });
    persistMeshtasticMessage(d, { ...row, sender_id: 0xbbbb, received_via: 'mqtt' });
    expect(
      updateMeshtasticMessageReceivedViaOn(d, 'offline-meshtastic', 4242, 3, 0xaaaa).changes,
    ).toBe(1);
    const rows = d
      .prepareOnce('SELECT sender_id, received_via, rx_hops FROM messages ORDER BY sender_id')
      .all() as { sender_id: number; received_via: string; rx_hops: number | null }[];
    expect(rows).toEqual([
      { sender_id: 0xaaaa, received_via: 'both', rx_hops: 3 },
      { sender_id: 0xbbbb, received_via: 'mqtt', rx_hops: null },
    ]);
  });

  it('scopes status updates and failed deletes to one mesh-profile identity', () => {
    const d = openDb();
    const home = 'offline-meshtastic';
    const travel = 'mesh-profile-travel-mt';
    persistMeshtasticMessage(d, { ...row, identity_id: home, status: 'sending' });
    persistMeshtasticMessage(d, {
      ...row,
      identity_id: travel,
      status: 'failed',
      received_at: 1_700_000_200_000,
    });
    expect(updateMeshtasticMessageStatusOn(d, travel, 4242, 'acked', null).changes).toBe(1);
    const statuses = d
      .prepareOnce('SELECT identity_id, status FROM messages ORDER BY identity_id')
      .all() as { identity_id: string; status: string }[];
    expect(statuses).toEqual([
      { identity_id: travel, status: 'acked' },
      { identity_id: home, status: 'sending' },
    ]);
    persistMeshtasticMessage(d, {
      ...row,
      identity_id: home,
      packet_id: 99,
      status: 'failed',
      received_at: 1_700_000_300_000,
    });
    persistMeshtasticMessage(d, {
      ...row,
      identity_id: travel,
      packet_id: 99,
      status: 'failed',
      received_at: 1_700_000_400_000,
    });
    expect(deleteFailedMeshtasticOutboundOn(d, travel, 99).changes).toBe(1);
    expect(d.prepareOnce('SELECT identity_id FROM messages WHERE packet_id = 99').all()).toEqual([
      { identity_id: home },
    ]);
  });
});
