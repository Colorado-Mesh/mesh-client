// @vitest-environment node
import { describe, expect, it } from 'vitest';

import {
  OFFLINE_MESHCORE_IDENTITY_ID,
  OFFLINE_MESHTASTIC_IDENTITY_ID,
} from '../shared/offlineProtocolIdentityIds';
import { NodeSqliteDB } from './db-compat';
import { runSchemaUpgrade } from './db-schema-sync';

describe('orphan sending repair identity key', () => {
  it('does not delete another profile’s in-flight Meshtastic or MeshCore send', () => {
    const db = new NodeSqliteDB(':memory:');
    runSchemaUpgrade(db);
    const now = Date.now();
    const travel = 'mp:travel';
    try {
      db.prepareOnce(
        'INSERT INTO messages (identity_id, sender_id, sender_name, payload, channel, timestamp, status) VALUES (?, 7, ?, ?, 0, ?, ?)',
      ).run(travel, 'me', 'ping', now, 'sending');
      db.prepareOnce(
        'INSERT INTO messages (identity_id, sender_id, sender_name, payload, channel, timestamp, status) VALUES (?, 7, ?, ?, 0, ?, ?)',
      ).run(OFFLINE_MESHTASTIC_IDENTITY_ID, 'me', 'ping', now, 'acked');
      db.prepareOnce(
        'INSERT INTO messages (identity_id, sender_id, sender_name, payload, channel, timestamp, status) VALUES (?, 7, ?, ?, 0, ?, ?)',
      ).run(OFFLINE_MESHTASTIC_IDENTITY_ID, 'me', 'same', now, 'sending');
      db.prepareOnce(
        'INSERT INTO messages (identity_id, sender_id, sender_name, payload, channel, timestamp, status) VALUES (?, 7, ?, ?, 0, ?, ?)',
      ).run(OFFLINE_MESHTASTIC_IDENTITY_ID, 'me', 'same', now, 'acked');

      db.prepareOnce(
        'INSERT INTO meshcore_messages (identity_id, sender_id, payload, channel_idx, timestamp, status) VALUES (?, 7, ?, 0, ?, ?)',
      ).run(travel, 'ping', now, 'sending');
      db.prepareOnce(
        'INSERT INTO meshcore_messages (identity_id, sender_id, payload, channel_idx, timestamp, status) VALUES (?, 7, ?, 0, ?, ?)',
      ).run(OFFLINE_MESHCORE_IDENTITY_ID, 'ping', now, 'acked');

      runSchemaUpgrade(db);

      const mt = db
        .prepareOnce(
          "SELECT identity_id, payload, status FROM messages WHERE status = 'sending' ORDER BY id",
        )
        .all() as { identity_id: string; payload: string; status: string }[];
      expect(mt).toEqual([{ identity_id: travel, payload: 'ping', status: 'sending' }]);

      const mc = db
        .prepareOnce(
          "SELECT identity_id, payload, status FROM meshcore_messages WHERE status = 'sending'",
        )
        .all();
      expect(mc).toEqual([{ identity_id: travel, payload: 'ping', status: 'sending' }]);
    } finally {
      db.close();
    }
  });

  it('does not delete Meshtastic sending DMs/broadcasts for distinct recipients with identical payload (MAIN-09)', () => {
    const db = new NodeSqliteDB(':memory:');
    runSchemaUpgrade(db);
    const now = Date.now();
    try {
      const ins = db.prepareOnce(
        'INSERT INTO messages (identity_id, sender_id, sender_name, payload, channel, to_node, timestamp, status) VALUES (?, 7, ?, ?, 0, ?, ?, ?)',
      );
      // Acked DM to peer 100
      ins.run(OFFLINE_MESHTASTIC_IDENTITY_ID, 'me', 'OK', 100, now, 'acked');
      // True orphan duplicate sending DM to peer 100 — MUST be deleted
      ins.run(OFFLINE_MESHTASTIC_IDENTITY_ID, 'me', 'OK', 100, now + 500, 'sending');
      // Legitimate sending DM to a different peer 200 — MUST survive
      ins.run(OFFLINE_MESHTASTIC_IDENTITY_ID, 'me', 'OK', 200, now + 500, 'sending');
      // Legitimate sending broadcast on channel 0 (to_node IS NULL) — MUST survive
      ins.run(OFFLINE_MESHTASTIC_IDENTITY_ID, 'me', 'OK', null, now + 500, 'sending');

      runSchemaUpgrade(db);

      const remainingSending = db
        .prepareOnce("SELECT to_node FROM messages WHERE status = 'sending' ORDER BY id")
        .all() as { to_node: number | null }[];
      expect(remainingSending).toEqual([{ to_node: 200 }, { to_node: null }]);
    } finally {
      db.close();
    }
  });

  it('preserves verified, verified_identity_hash, and verified_at in repairReticulumDestinationHashCasing (MAIN-08)', () => {
    const db = new NodeSqliteDB(':memory:');
    runSchemaUpgrade(db);
    try {
      const upperStandalone = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
      const upperMerged = 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
      const lowerMerged = upperMerged.toLowerCase();

      db.prepareOnce(
        `INSERT INTO reticulum_destinations
           (destination_hash, display_name, last_heard, verified, verified_identity_hash, verified_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(upperStandalone, 'Peer A', 1000, 1, 'idhash-a', 1700000000001);

      // Unverified lowercase row + verified mixed-case duplicate
      db.prepareOnce(
        `INSERT INTO reticulum_destinations
           (destination_hash, display_name, last_heard, verified, verified_identity_hash, verified_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(lowerMerged, 'Peer B', 1000, 0, null, null);
      db.prepareOnce(
        `INSERT INTO reticulum_destinations
           (destination_hash, display_name, last_heard, verified, verified_identity_hash, verified_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(upperMerged, 'Peer B', 2000, 1, 'idhash-b', 1700000000002);

      runSchemaUpgrade(db);

      const rows = db
        .prepareOnce(
          `SELECT destination_hash, verified, verified_identity_hash, verified_at
           FROM reticulum_destinations ORDER BY destination_hash`,
        )
        .all() as {
        destination_hash: string;
        verified: number;
        verified_identity_hash: string | null;
        verified_at: number | null;
      }[];
      expect(rows).toEqual([
        {
          destination_hash: upperStandalone.toLowerCase(),
          verified: 1,
          verified_identity_hash: 'idhash-a',
          verified_at: 1700000000001,
        },
        {
          destination_hash: lowerMerged,
          verified: 1,
          verified_identity_hash: 'idhash-b',
          verified_at: 1700000000002,
        },
      ]);
    } finally {
      db.close();
    }
  });
});
