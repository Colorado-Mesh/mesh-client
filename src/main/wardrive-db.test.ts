// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { NodeSqliteDB } from './db-compat';
import { CURRENT_SCHEMA_VERSION, runSchemaUpgrade } from './db-schema-sync';
import {
  clearAllWardriveData,
  endOpenWardriveSessions,
  getActiveWardriveSession,
  listWardriveSessions,
  listWardriveSnifferEvents,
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

  it('refuses track points outside the lat/lon range', () => {
    const db = new NodeSqliteDB(':memory:');
    try {
      runSchemaUpgrade(db);
      const s = startWardriveSession(db, 'id-1', 'Range');
      for (const [lat, lon] of [
        [91, 0],
        [-91, 0],
        [0, 181],
        [0, -181],
      ]) {
        expect(
          recordWardrivePoint(db, { sessionId: s.id, point: { recordedAt: 1, lat, lon } }),
        ).toBe(false);
      }
      expect(
        recordWardrivePoint(db, { sessionId: s.id, point: { recordedAt: 2, lat: 90, lon: -180 } }),
      ).toBe(true);
      expect(listWardriveTrackPoints(db, s.id)).toHaveLength(1);
    } finally {
      db.close();
    }
  });

  it('stores an out-of-range packet position as no position', () => {
    const db = new NodeSqliteDB(':memory:');
    try {
      runSchemaUpgrade(db);
      const s = startWardriveSession(db, 'id-1', 'Range');
      expect(
        recordWardrivePacket(db, {
          sessionId: s.id,
          recordedAt: 1,
          protocol: 'meshtastic',
          source: 'rf',
          lat: 200,
          lon: 10,
        }),
      ).toBe(true);
      const [evt] = listWardriveSnifferEvents(db, s.id);
      expect(evt?.lat).toBeNull();
      expect(evt?.lon).toBeNull();
    } finally {
      db.close();
    }
  });

  it('ends sessions left open by an earlier run at their last recorded activity', () => {
    const db = new NodeSqliteDB(':memory:');
    try {
      runSchemaUpgrade(db);
      const s = startWardriveSession(db, 'id-1', 'Left open');
      const startedAt = s.startedAt;
      recordWardrivePoint(db, {
        sessionId: s.id,
        point: { recordedAt: startedAt + 4000, lat: 39.7, lon: -104.9 },
      });
      recordWardrivePacket(db, {
        sessionId: s.id,
        recordedAt: startedAt + 9000,
        protocol: 'meshtastic',
        source: 'rf',
        fromNodeId: 7,
      });
      expect(endOpenWardriveSessions(db)).toBe(1);
      expect(getActiveWardriveSession(db)).toBeNull();
      const [row] = listWardriveSessions(db);
      expect(row?.endedAt).toBe(startedAt + 9000);
      expect(row?.nodeCount).toBe(1);
      expect(endOpenWardriveSessions(db)).toBe(0);
    } finally {
      db.close();
    }
  });

  it('clearAllWardriveData deletes every session, track point and packet', () => {
    const db = new NodeSqliteDB(':memory:');
    try {
      runSchemaUpgrade(db);
      const a = startWardriveSession(db, 'id-1', 'A');
      recordWardrivePoint(db, { sessionId: a.id, point: { recordedAt: 1, lat: 1, lon: 1 } });
      stopWardriveSession(db, a.id);
      const b = startWardriveSession(db, 'id-2', 'B');
      recordWardrivePacket(db, {
        sessionId: b.id,
        recordedAt: 2,
        protocol: 'meshcore',
        source: 'mqtt',
      });
      clearAllWardriveData(db);
      for (const table of [
        'wardrive_sessions',
        'wardrive_track_points',
        'wardrive_sniffer_events',
      ]) {
        expect(db.prepareOnce(`SELECT COUNT(*) AS n FROM ${table}`).get()).toEqual({ n: 0 });
      }
    } finally {
      db.close();
    }
  });
});
