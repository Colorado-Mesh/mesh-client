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
});
