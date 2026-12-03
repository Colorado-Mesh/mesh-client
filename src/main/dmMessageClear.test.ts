import { describe, expect, it } from 'vitest';

import {
  OFFLINE_MESHCORE_IDENTITY_ID,
  OFFLINE_MESHTASTIC_IDENTITY_ID,
} from '../shared/offlineProtocolIdentityIds';
import { NodeSqliteDB } from './db-compat';
import { runSchemaUpgrade } from './db-schema-sync';
import {
  clearMeshcoreDmMessages,
  clearMeshtasticDmMessages,
  parseClearDmOwnNodeIds,
  parseClearDmPeerNodeId,
} from './dmMessageClear';

function createTestDb() {
  const db = new NodeSqliteDB(':memory:');
  runSchemaUpgrade(db);
  return db;
}

describe('parseClearDmPeerNodeId / parseClearDmOwnNodeIds', () => {
  it('accepts valid unicast uint32 node ids and rejects broadcast, zero, or invalid inputs', () => {
    expect(parseClearDmPeerNodeId(42, 'db:test')).toBe(42);
    expect(() => parseClearDmPeerNodeId(0, 'db:test')).toThrow();
    expect(() => parseClearDmPeerNodeId(-1, 'db:test')).toThrow();
    expect(() => parseClearDmPeerNodeId(0xffffffff, 'db:test')).toThrow();
    expect(() => parseClearDmPeerNodeId('42', 'db:test')).toThrow();
    expect(parseClearDmOwnNodeIds([1, 2, 1, 0, 0xffffffff, 'bad'])).toEqual([1, 2]);
  });
});

describe('clearMeshtasticDmMessages', () => {
  it('deletes only DM rows with the target peer in the target identity and preserves channels, other peers, and other profiles', () => {
    const db = createTestDb();
    try {
      const ins = db.prepare(
        'INSERT INTO messages (identity_id, sender_id, payload, channel, timestamp, to_node) VALUES (?, ?, ?, ?, ?, ?)',
      );
      // Target peer inbound + outbound DMs (including legacy empty identity on Home offline bucket)
      ins.run(OFFLINE_MESHTASTIC_IDENTITY_ID, 200, 'hi from peer', 0, 1000, 100);
      ins.run(OFFLINE_MESHTASTIC_IDENTITY_ID, 100, 'hi to peer', 0, 1001, 200);
      ins.run('', 200, 'legacy offline dm', 0, 1002, 100);
      // Keep: broadcast channel messages from peer
      ins.run(OFFLINE_MESHTASTIC_IDENTITY_ID, 200, 'public broadcast', 0, 1003, 0xffffffff);
      ins.run(OFFLINE_MESHTASTIC_IDENTITY_ID, 200, 'public null to', 0, 1004, null);
      // Keep: DM with another peer
      ins.run(OFFLINE_MESHTASTIC_IDENTITY_ID, 300, 'other peer dm', 0, 1005, 100);
      // Keep: overheard third-party DM involving peer 200 and node 999
      ins.run(OFFLINE_MESHTASTIC_IDENTITY_ID, 200, 'third party dm', 0, 1006, 999);
      // Keep: same peer in a different identity profile
      ins.run('travel-mt', 200, 'travel profile dm', 0, 1007, 100);

      const res = clearMeshtasticDmMessages(db, OFFLINE_MESHTASTIC_IDENTITY_ID, 200, [100]);
      expect(res.changes).toBe(3);

      const remaining = db
        .prepare('SELECT payload FROM messages ORDER BY id ASC')
        .all()
        .map((r) => (r as { payload: string }).payload);
      expect(remaining).toEqual([
        'public broadcast',
        'public null to',
        'other peer dm',
        'third party dm',
        'travel profile dm',
      ]);
    } finally {
      db.close();
    }
  });

  it('still clears DMs for the peer when ownNodeIds is empty (offline fallback)', () => {
    const db = createTestDb();
    try {
      const ins = db.prepare(
        'INSERT INTO messages (identity_id, sender_id, payload, channel, timestamp, to_node) VALUES (?, ?, ?, ?, ?, ?)',
      );
      ins.run('mt-1', 200, 'in', 0, 1000, 100);
      ins.run('mt-1', 100, 'out', 0, 1001, 200);
      ins.run('mt-1', 200, 'channel', 0, 1002, 0xffffffff);

      const res = clearMeshtasticDmMessages(db, 'mt-1', 200, []);
      expect(res.changes).toBe(2);
      const remaining = db.prepare('SELECT payload FROM messages').all() as { payload: string }[];
      expect(remaining.map((r) => r.payload)).toEqual(['channel']);
    } finally {
      db.close();
    }
  });
});

describe('clearMeshcoreDmMessages', () => {
  it('deletes only DM rows with the target peer (including unset-to legacy DMs) and keeps channels and room posts', () => {
    const db = createTestDb();
    try {
      const ins = db.prepare(
        'INSERT INTO meshcore_messages (identity_id, sender_id, payload, channel_idx, timestamp, to_node, room_server_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
      );
      // Target peer DMs: inbound, outbound, and legacy channel_idx = -1 with NULL to_node
      ins.run(OFFLINE_MESHCORE_IDENTITY_ID, 200, 'in dm', -1, 1000, 100, null);
      ins.run(OFFLINE_MESHCORE_IDENTITY_ID, 100, 'out dm', -1, 1001, 200, null);
      ins.run(OFFLINE_MESHCORE_IDENTITY_ID, 200, 'legacy unset to dm', -1, 1002, null, null);
      // Keep: channel post by peer
      ins.run(OFFLINE_MESHCORE_IDENTITY_ID, 200, 'public ch', 0, 1003, null, null);
      // Keep: room-server post by peer (or inside a room whose id happens to be 200)
      ins.run(OFFLINE_MESHCORE_IDENTITY_ID, 200, 'room post', -2, 1004, 100, 555);
      ins.run(OFFLINE_MESHCORE_IDENTITY_ID, 100, 'room id collision', -2, 1005, 200, 200);
      // Keep: DM with another peer
      ins.run(OFFLINE_MESHCORE_IDENTITY_ID, 300, 'other dm', -1, 1006, 100, null);
      // Keep: same peer on a different identity
      ins.run('travel-mc', 200, 'travel dm', -1, 1007, 100, null);

      const res = clearMeshcoreDmMessages(db, OFFLINE_MESHCORE_IDENTITY_ID, 200, [100]);
      expect(res.changes).toBe(3);

      const remaining = db
        .prepare('SELECT payload FROM meshcore_messages ORDER BY id ASC')
        .all()
        .map((r) => (r as { payload: string }).payload);
      expect(remaining).toEqual([
        'public ch',
        'room post',
        'room id collision',
        'other dm',
        'travel dm',
      ]);
    } finally {
      db.close();
    }
  });
});
