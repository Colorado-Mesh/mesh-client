// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { NodeSqliteDB } from './db-compat';
import { CURRENT_SCHEMA_VERSION, runSchemaUpgrade } from './db-schema-sync';
import {
  getActiveWardriveSession,
  listWardriveSessions,
  listWardriveTrackPoints,
  recordWardrivePacket,
  recordWardrivePoint,
  startWardriveSession,
  stopWardriveSession,
} from './wardrive-db';

describe('wardrive-db', () => {
  it('creates wardrive tables at schema v57', () => {
    const db = new NodeSqliteDB(':memory:');
    try {
      runSchemaUpgrade(db);
      expect(CURRENT_SCHEMA_VERSION).toBe(57);
      for (const table of [
        'wardrive_sessions',
        'wardrive_track_points',
        'wardrive_sniffer_events',
      ]) {
        expect(
          db
            .prepareOnce(`SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name=?`)
            .get(table),
        ).toEqual({ ok: 1 });
      }
    } finally {
      db.close();
    }
  });

  it('start/stop/list/record round-trip', () => {
    const db = new NodeSqliteDB(':memory:');
    try {
      runSchemaUpgrade(db);
      const started = startWardriveSession(db, 'id-1', 'Test drive');
      expect(started.endedAt).toBeNull();
      expect(getActiveWardriveSession(db)?.id).toBe(started.id);
      recordWardrivePoint(db, {
        sessionId: started.id,
        point: { recordedAt: 1000, lat: 39.7, lon: -104.9 },
      });
      recordWardrivePacket(db, {
        sessionId: started.id,
        recordedAt: 1001,
        protocol: 'meshtastic',
        source: 'rf',
        fromNodeId: 42,
        lat: 39.7,
        lon: -104.9,
      });
      const stopped = stopWardriveSession(db, started.id, 5000);
      expect(stopped?.endedAt).toBe(5000);
      expect(getActiveWardriveSession(db)).toBeNull();
      const listed = listWardriveSessions(db);
      expect(listed[0]?.packetCount).toBe(1);
      expect(listed[0]?.rfCount).toBe(1);
      expect(listWardriveTrackPoints(db, started.id)).toHaveLength(1);
    } finally {
      db.close();
    }
  });
});
