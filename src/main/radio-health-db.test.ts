// @vitest-environment node
import { describe, expect, it } from 'vitest';

import {
  RADIO_HEALTH_MAX_SAMPLES_PER_RADIO,
  RADIO_HEALTH_RETENTION_MS,
  type RadioHealthSample,
  sanitizeRadioHealthSample,
} from '../shared/radioHealth';
import { NodeSqliteDB } from './db-compat';
import {
  clearLinkTestRunsOn,
  clearRadioHealthOn,
  ensureRadioHealthTablesOn,
  insertLinkTestRunOn,
  insertRadioHealthSampleOn,
  pruneRadioHealthOn,
  selectLinkTestRunsOn,
  selectRadioHealthSamplesOn,
} from './radio-health-db';

function sample(recordedAt: number, overrides: Partial<RadioHealthSample> = {}): RadioHealthSample {
  return {
    protocol: 'meshcore',
    identityId: 'identity-1',
    radioId: 9,
    recordedAt,
    rxAirSecs: 10,
    txAirSecs: 5,
    recvPackets: 100,
    recvErrors: 2,
    noiseFloorDbm: -110,
    ...overrides,
  };
}

describe('radio-health-db', () => {
  it('creates the health and link-test tables', () => {
    const db = new NodeSqliteDB(':memory:');
    try {
      ensureRadioHealthTablesOn(db);
      for (const table of ['radio_health_samples', 'link_test_runs']) {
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

  it('stores and reads samples oldest-to-newest, isolated by radio and identity', () => {
    const db = new NodeSqliteDB(':memory:');
    try {
      ensureRadioHealthTablesOn(db);
      insertRadioHealthSampleOn(db, sample(2000, { noiseFloorDbm: -108 }), 3000);
      insertRadioHealthSampleOn(db, sample(1000), 3000);
      insertRadioHealthSampleOn(db, sample(3000, { radioId: 10 }), 3000);
      const rows = selectRadioHealthSamplesOn(db, 'meshcore', 'identity-1', 9, 0);
      expect(rows.map((row) => row.recordedAt)).toEqual([1000, 2000]);
      expect(rows[1]?.noiseFloorDbm).toBe(-108);
      expect(selectRadioHealthSamplesOn(db, 'meshcore', 'identity-2', 9, 0)).toEqual([]);
    } finally {
      db.close();
    }
  });

  it('prunes retention and caps samples per radio', () => {
    const db = new NodeSqliteDB(':memory:');
    try {
      ensureRadioHealthTablesOn(db);
      const now = 10 * RADIO_HEALTH_RETENTION_MS;
      insertRadioHealthSampleOn(db, sample(now - RADIO_HEALTH_RETENTION_MS - 1), now);
      for (let i = 0; i < RADIO_HEALTH_MAX_SAMPLES_PER_RADIO + 3; i += 1) {
        insertRadioHealthSampleOn(db, sample(now - 100_000 + i), now);
      }
      expect(pruneRadioHealthOn(db, now)).toBe(0);
      const rows = selectRadioHealthSamplesOn(db, 'meshcore', 'identity-1', 9, 0);
      expect(rows).toHaveLength(RADIO_HEALTH_MAX_SAMPLES_PER_RADIO);
      expect(rows[0]?.recordedAt).toBe(now - 100_000 + 3);
      expect(clearRadioHealthOn(db)).toBe(RADIO_HEALTH_MAX_SAMPLES_PER_RADIO);
      expect(selectRadioHealthSamplesOn(db, 'meshcore', 'identity-1', 9, 0)).toEqual([]);
    } finally {
      db.close();
    }
  });

  it('round-trips a bounded Link Test run and isolates by target', () => {
    const db = new NodeSqliteDB(':memory:');
    try {
      ensureRadioHealthTablesOn(db);
      const id = insertLinkTestRunOn(db, {
        protocol: 'meshcore',
        identityId: 'identity-1',
        radioId: 9,
        targetId: 42,
        startedAt: 1000,
        finishedAt: 4000,
        intervalMs: 60_000,
        maxSamples: 5,
        status: 'completed',
        samples: [{ at: 1500, ok: true, rttMs: null, forwardSnr: 6.5, returnSnr: 2.25 }],
      });
      expect(id).toBeGreaterThan(0);
      const runs = selectLinkTestRunsOn(db, 'meshcore', 'identity-1', 42);
      expect(runs).toHaveLength(1);
      expect(runs[0]?.samples[0]?.forwardSnr).toBe(6.5);
      expect(selectLinkTestRunsOn(db, 'meshcore', 'identity-1', 43)).toEqual([]);
      expect(clearLinkTestRunsOn(db)).toBe(1);
    } finally {
      db.close();
    }
  });
});

describe('sanitizeRadioHealthSample', () => {
  it('rejects malformed and negative counter input', () => {
    expect(sanitizeRadioHealthSample(null)).toBeNull();
    expect(sanitizeRadioHealthSample({ ...sample(1000), recvErrors: -1 })).not.toBeNull();
    expect(sanitizeRadioHealthSample({ ...sample(1000), recvErrors: -1 })?.recvErrors).toBeNull();
    expect(sanitizeRadioHealthSample({ ...sample(1000), rxAirSecs: -1, txAirSecs: -1 })).toBeNull();
    expect(sanitizeRadioHealthSample({ ...sample(1000), protocol: 'unknown' })).toBeNull();
    expect(sanitizeRadioHealthSample({ ...sample(1000), radioId: 0 })).toBeNull();
  });
});
