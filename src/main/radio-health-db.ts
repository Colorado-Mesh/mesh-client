import type { LinkTestRun, LinkTestSample, RadioHealthSample } from '../shared/radioHealth';
import {
  LINK_TEST_MAX_RUNS_PER_TARGET,
  RADIO_HEALTH_MAX_SAMPLES_PER_RADIO,
  RADIO_HEALTH_RETENTION_MS,
} from '../shared/radioHealth';
import type { NodeSqliteDB } from './db-compat';

const RADIO_HEALTH_SCHEMA_DDL = `
  CREATE TABLE IF NOT EXISTS radio_health_samples (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    protocol        TEXT    NOT NULL DEFAULT 'meshcore',
    identity_id     TEXT    NOT NULL DEFAULT '',
    radio_id        INTEGER NOT NULL,
    recorded_at     INTEGER NOT NULL,
    rx_air_secs     INTEGER,
    tx_air_secs     INTEGER,
    recv_packets    INTEGER,
    recv_errors     INTEGER,
    noise_floor_dbm REAL
  );
  CREATE TABLE IF NOT EXISTS link_test_runs (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    protocol      TEXT    NOT NULL DEFAULT 'meshcore',
    identity_id   TEXT    NOT NULL DEFAULT '',
    radio_id      INTEGER NOT NULL,
    target_id     INTEGER NOT NULL,
    started_at    INTEGER NOT NULL,
    finished_at   INTEGER NOT NULL,
    interval_ms   INTEGER NOT NULL,
    max_samples   INTEGER NOT NULL,
    status        TEXT    NOT NULL,
    samples_json  TEXT    NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_radio_health_radio_time
    ON radio_health_samples(protocol, identity_id, radio_id, recorded_at);
  CREATE INDEX IF NOT EXISTS idx_radio_health_time ON radio_health_samples(recorded_at);
  CREATE INDEX IF NOT EXISTS idx_link_test_target_time
    ON link_test_runs(protocol, identity_id, target_id, started_at);
`;

/** Tables live with the sibling telemetry IPC module so the measured main bundle stays within budget. */
export function ensureRadioHealthTablesOn(db: NodeSqliteDB): void {
  db.execScript(RADIO_HEALTH_SCHEMA_DDL);
}

const INSERT_SAMPLE_SQL = `INSERT INTO radio_health_samples
  (protocol, identity_id, radio_id, recorded_at, rx_air_secs, tx_air_secs,
   recv_packets, recv_errors, noise_floor_dbm)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`;

export function insertRadioHealthSampleOn(
  db: NodeSqliteDB,
  sample: RadioHealthSample,
  now: number = Date.now(),
): boolean {
  ensureRadioHealthTablesOn(db);
  const result = db
    .prepare(INSERT_SAMPLE_SQL)
    .run(
      sample.protocol,
      sample.identityId,
      sample.radioId,
      sample.recordedAt,
      sample.rxAirSecs,
      sample.txAirSecs,
      sample.recvPackets,
      sample.recvErrors,
      sample.noiseFloorDbm,
    );
  const cutoff = now - RADIO_HEALTH_RETENTION_MS;
  db.prepare('DELETE FROM radio_health_samples WHERE recorded_at < ?').run(cutoff);
  const countRow = db
    .prepare(
      `SELECT COUNT(*) AS count FROM radio_health_samples
       WHERE protocol = ? AND identity_id = ? AND radio_id = ?`,
    )
    .get(sample.protocol, sample.identityId, sample.radioId) as { count?: unknown } | undefined;
  const excess = Number(countRow?.count ?? 0) - RADIO_HEALTH_MAX_SAMPLES_PER_RADIO;
  if (excess > 0) {
    db.prepare(
      `DELETE FROM radio_health_samples
       WHERE id IN (
         SELECT id FROM radio_health_samples
         WHERE protocol = ? AND identity_id = ? AND radio_id = ?
         ORDER BY recorded_at ASC, id ASC
         LIMIT ?
       )`,
    ).run(sample.protocol, sample.identityId, sample.radioId, excess);
  }
  return result.changes > 0;
}

/** Oldest-to-newest bounded sample list for one radio since a cutoff. */
export function selectRadioHealthSamplesOn(
  db: NodeSqliteDB,
  protocol: string,
  identityId: string,
  radioId: number,
  sinceMs: number,
  limit: number = RADIO_HEALTH_MAX_SAMPLES_PER_RADIO,
): RadioHealthSample[] {
  ensureRadioHealthTablesOn(db);
  const rows = db
    .prepare(
      `SELECT protocol, identity_id, radio_id, recorded_at, rx_air_secs, tx_air_secs,
              recv_packets, recv_errors, noise_floor_dbm
       FROM (
         SELECT id, protocol, identity_id, radio_id, recorded_at, rx_air_secs, tx_air_secs,
                recv_packets, recv_errors, noise_floor_dbm
         FROM radio_health_samples
         WHERE protocol = ? AND identity_id = ? AND radio_id = ? AND recorded_at >= ?
         ORDER BY recorded_at DESC, id DESC
         LIMIT ?
       )
       ORDER BY recorded_at ASC, id ASC`,
    )
    .all(protocol, identityId, radioId, sinceMs, limit) as Record<string, unknown>[];
  return rows.map((row) => ({
    protocol: row.protocol as RadioHealthSample['protocol'],
    identityId: String(row.identity_id),
    radioId: Number(row.radio_id),
    recordedAt: Number(row.recorded_at),
    rxAirSecs: row.rx_air_secs == null ? null : Number(row.rx_air_secs),
    txAirSecs: row.tx_air_secs == null ? null : Number(row.tx_air_secs),
    recvPackets: row.recv_packets == null ? null : Number(row.recv_packets),
    recvErrors: row.recv_errors == null ? null : Number(row.recv_errors),
    noiseFloorDbm: row.noise_floor_dbm == null ? null : Number(row.noise_floor_dbm),
  }));
}

export function pruneRadioHealthOn(db: NodeSqliteDB, now: number = Date.now()): number {
  ensureRadioHealthTablesOn(db);
  const result = db
    .prepare('DELETE FROM radio_health_samples WHERE recorded_at < ?')
    .run(now - RADIO_HEALTH_RETENTION_MS);
  return Number(result.changes);
}

export function clearRadioHealthOn(db: NodeSqliteDB): number {
  ensureRadioHealthTablesOn(db);
  return Number(db.prepare('DELETE FROM radio_health_samples').run().changes);
}

const INSERT_LINK_TEST_SQL = `INSERT INTO link_test_runs
  (protocol, identity_id, radio_id, target_id, started_at, finished_at, interval_ms,
   max_samples, status, samples_json)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

export function insertLinkTestRunOn(
  db: NodeSqliteDB,
  input: Omit<LinkTestRun, 'id'>,
): number | null {
  ensureRadioHealthTablesOn(db);
  const result = db
    .prepare(INSERT_LINK_TEST_SQL)
    .run(
      input.protocol,
      input.identityId,
      input.radioId,
      input.targetId,
      input.startedAt,
      input.finishedAt,
      input.intervalMs,
      input.maxSamples,
      input.status,
      JSON.stringify(input.samples),
    );
  db.prepare(
    `DELETE FROM link_test_runs
     WHERE protocol = ? AND identity_id = ? AND target_id = ?
       AND id NOT IN (
         SELECT id FROM link_test_runs
         WHERE protocol = ? AND identity_id = ? AND target_id = ?
         ORDER BY started_at DESC, id DESC
         LIMIT ?
       )`,
  ).run(
    input.protocol,
    input.identityId,
    input.targetId,
    input.protocol,
    input.identityId,
    input.targetId,
    LINK_TEST_MAX_RUNS_PER_TARGET,
  );
  const id = Number(result.lastInsertRowid);
  return Number.isFinite(id) && id > 0 ? id : null;
}

export function selectLinkTestRunsOn(
  db: NodeSqliteDB,
  protocol: string,
  identityId: string,
  targetId: number | null,
  limit: number = LINK_TEST_MAX_RUNS_PER_TARGET,
): LinkTestRun[] {
  ensureRadioHealthTablesOn(db);
  const rows = (
    targetId == null
      ? db
          .prepare(
            `SELECT * FROM link_test_runs
             WHERE protocol = ? AND identity_id = ?
             ORDER BY started_at DESC, id DESC LIMIT ?`,
          )
          .all(protocol, identityId, limit)
      : db
          .prepare(
            `SELECT * FROM link_test_runs
             WHERE protocol = ? AND identity_id = ? AND target_id = ?
             ORDER BY started_at DESC, id DESC LIMIT ?`,
          )
          .all(protocol, identityId, targetId, limit)
  ) as Record<string, unknown>[];
  return rows.flatMap((row) => {
    try {
      const samples = JSON.parse(String(row.samples_json)) as LinkTestSample[];
      if (!Array.isArray(samples)) return [];
      return [
        {
          id: Number(row.id),
          protocol: row.protocol as LinkTestRun['protocol'],
          identityId: String(row.identity_id),
          radioId: Number(row.radio_id),
          targetId: Number(row.target_id),
          startedAt: Number(row.started_at),
          finishedAt: Number(row.finished_at),
          intervalMs: Number(row.interval_ms) as LinkTestRun['intervalMs'],
          maxSamples: Number(row.max_samples),
          status: row.status === 'cancelled' ? 'cancelled' : 'completed',
          samples,
        },
      ];
    } catch {
      // catch-no-log-ok malformed persisted JSON row is skipped on read
      return [];
    }
  });
}

export function clearLinkTestRunsOn(db: NodeSqliteDB): number {
  ensureRadioHealthTablesOn(db);
  return Number(db.prepare('DELETE FROM link_test_runs').run().changes);
}
