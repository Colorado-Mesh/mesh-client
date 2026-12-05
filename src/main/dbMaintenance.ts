import { logCaughtDebug } from './caughtErrorPolicy';
import type { NodeSqliteDB } from './db-compat';
import { ensureEnvironmentTelemetryNodeTimeIndexOn } from './environment-telemetry-db';
import { pruneRendererMemorySamples } from './renderer-memory-samples';
import { sanitizeLogMessage } from './sanitize-log-message';

export interface DbMaintenanceResult {
  ok: true;
  durationMs: number;
}

function envTelemetryTableExists(db: NodeSqliteDB): boolean {
  const row = db
    .prepareOnce(
      `SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='node_environment_telemetry' LIMIT 1`,
    )
    .get() as { ok: number } | undefined;
  return row?.ok === 1;
}

/**
 * Conservative idle maintenance: diagnostics prune, planner hints, passive WAL checkpoint.
 * Does not run retention prunes (those stay on startupDbPrune).
 */
export function runDatabaseMaintenance(db: NodeSqliteDB): DbMaintenanceResult {
  const started = performance.now();

  if (envTelemetryTableExists(db)) {
    try {
      ensureEnvironmentTelemetryNodeTimeIndexOn(db);
    } catch (err: unknown) {
      logCaughtDebug('[dbMaintenance] ensureEnvironmentTelemetryNodeTimeIndexOn', err);
    }
  }

  const runTxn = db.transaction(() => {
    pruneRendererMemorySamples(db, Date.now());
    db.execScript('PRAGMA optimize');
  });
  runTxn();

  try {
    db.execScript('PRAGMA wal_checkpoint(PASSIVE)');
  } catch (err: unknown) {
    logCaughtDebug('[dbMaintenance] wal_checkpoint', err);
  }

  const durationMs = Math.max(0, Math.round(performance.now() - started));
  console.debug(`[dbMaintenance] completed in ${sanitizeLogMessage(String(durationMs))}ms`);
  return { ok: true, durationMs };
}
