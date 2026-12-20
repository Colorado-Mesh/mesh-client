import { type MemoryGauges, parseMemoryGaugesJson } from '../shared/memoryGauges';
import { MS_PER_DAY } from '../shared/timeConstants';
import type { NodeSqliteDB } from './db-compat';

export const RENDERER_MEMORY_SAMPLE_MAX_ROWS = 500;
export const RENDERER_MEMORY_SAMPLE_MAX_AGE_MS = 30 * MS_PER_DAY;

export type RendererMemorySampleSource = 'user-agent' | 'renderer-process';

export interface RendererMemorySampleRow {
  captured_at: number;
  bytes: number;
  source: RendererMemorySampleSource;
  app_version: string | null;
  session_id: string | null;
  js_heap_bytes?: number | null;
  total_js_heap_bytes?: number | null;
  dom_nodes?: number | null;
  gauges?: MemoryGauges | null;
}

export interface RendererMemorySampleSummary {
  count: number;
  firstAt: number | null;
  lastAt: number | null;
  minBytes: number | null;
  maxBytes: number | null;
  spanMs: number | null;
}

export function insertRendererMemorySample(
  db: NodeSqliteDB,
  sample: RendererMemorySampleRow,
): void {
  db.prepare(
    `INSERT INTO renderer_memory_samples (
       captured_at, bytes, source, app_version, session_id,
       js_heap_bytes, total_js_heap_bytes, dom_nodes, gauges_json
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    sample.captured_at,
    sample.bytes,
    sample.source,
    sample.app_version,
    sample.session_id,
    sample.js_heap_bytes ?? null,
    sample.total_js_heap_bytes ?? null,
    sample.dom_nodes ?? null,
    sample.gauges ? JSON.stringify(sample.gauges) : null,
  );
  pruneRendererMemorySamples(db, Date.now());
}

export interface RendererMemorySampleDiagnostics {
  js_heap_bytes?: number | null;
  total_js_heap_bytes?: number | null;
  dom_nodes?: number | null;
  gauges?: MemoryGauges | null;
}

/**
 * Attach renderer-only diagnostics (JS heap, DOM, collection gauges) to a main-owned auto sample.
 * Only fills rows that have no diagnostics yet, so a late or repeated call never overwrites data.
 * Returns the number of rows updated.
 */
export function annotateRendererMemorySample(
  db: NodeSqliteDB,
  capturedAt: number,
  diagnostics: RendererMemorySampleDiagnostics,
): number {
  const result = db
    .prepare(
      `UPDATE renderer_memory_samples
         SET js_heap_bytes = ?, total_js_heap_bytes = ?, dom_nodes = ?, gauges_json = ?
       WHERE captured_at = ? AND source = 'renderer-process'
         AND js_heap_bytes IS NULL AND gauges_json IS NULL`,
    )
    .run(
      diagnostics.js_heap_bytes ?? null,
      diagnostics.total_js_heap_bytes ?? null,
      diagnostics.dom_nodes ?? null,
      diagnostics.gauges ? JSON.stringify(diagnostics.gauges) : null,
      capturedAt,
    );
  return Number(result.changes);
}

export function pruneRendererMemorySamples(db: NodeSqliteDB, now: number): void {
  const cutoff = now - RENDERER_MEMORY_SAMPLE_MAX_AGE_MS;
  db.prepare(`DELETE FROM renderer_memory_samples WHERE captured_at < ?`).run(cutoff);
  const countRow = db
    .prepare(`SELECT COUNT(*) AS c FROM renderer_memory_samples`)
    .get<{ c: number }>();
  const count = countRow?.c ?? 0;
  if (count <= RENDERER_MEMORY_SAMPLE_MAX_ROWS) return;
  const excess = count - RENDERER_MEMORY_SAMPLE_MAX_ROWS;
  db.prepare(
    `DELETE FROM renderer_memory_samples WHERE id IN (
       SELECT id FROM renderer_memory_samples ORDER BY captured_at ASC LIMIT ?
     )`,
  ).run(excess);
}

export function summarizeRendererMemorySamples(db: NodeSqliteDB): RendererMemorySampleSummary {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS count,
              MIN(captured_at) AS firstAt,
              MAX(captured_at) AS lastAt,
              MIN(bytes) AS minBytes,
              MAX(bytes) AS maxBytes
       FROM renderer_memory_samples`,
    )
    .get<{
      count: number;
      firstAt: number | null;
      lastAt: number | null;
      minBytes: number | null;
      maxBytes: number | null;
    }>();
  const spanMs =
    row?.firstAt != null && row.lastAt != null ? Math.max(0, row.lastAt - row.firstAt) : null;
  return {
    count: row?.count ?? 0,
    firstAt: row?.firstAt ?? null,
    lastAt: row?.lastAt ?? null,
    minBytes: row?.minBytes ?? null,
    maxBytes: row?.maxBytes ?? null,
    spanMs,
  };
}

export interface RendererMemorySampleListItem {
  capturedAt: number;
  bytes: number;
  source: RendererMemorySampleSource;
  appVersion: string | null;
  sessionId: string | null;
  jsHeapBytes: number | null;
  totalJsHeapBytes: number | null;
  domNodes: number | null;
  gauges: MemoryGauges | null;
}

/** Newest `limit` rows, returned oldest→newest for sparkline / export time series. */
export function listRendererMemorySamples(
  db: NodeSqliteDB,
  options?: { limit?: number },
): RendererMemorySampleListItem[] {
  const rawLimit = options?.limit ?? RENDERER_MEMORY_SAMPLE_MAX_ROWS;
  const limit = Math.min(
    RENDERER_MEMORY_SAMPLE_MAX_ROWS,
    Math.max(1, Number.isFinite(rawLimit) ? Math.trunc(rawLimit) : RENDERER_MEMORY_SAMPLE_MAX_ROWS),
  );
  const rows = db
    .prepare(
      `SELECT captured_at AS capturedAt,
              bytes,
              source,
              app_version AS appVersion,
              session_id AS sessionId,
              js_heap_bytes AS jsHeapBytes,
              total_js_heap_bytes AS totalJsHeapBytes,
              dom_nodes AS domNodes,
              gauges_json AS gaugesJson
       FROM renderer_memory_samples
       ORDER BY captured_at DESC
       LIMIT ?`,
    )
    .all<{
      capturedAt: number;
      bytes: number;
      source: RendererMemorySampleSource;
      appVersion: string | null;
      sessionId: string | null;
      jsHeapBytes: number | null;
      totalJsHeapBytes: number | null;
      domNodes: number | null;
      gaugesJson: string | null;
    }>(limit);
  rows.reverse();
  return rows.map(({ gaugesJson, ...row }) => ({
    ...row,
    gauges: parseMemoryGaugesJson(gaugesJson),
  }));
}

export interface RendererMemorySampleExport extends RendererMemorySampleSummary {
  samples: RendererMemorySampleListItem[];
}

/** Summary plus retention-bounded rows for Support / debug exports. */
export function exportRendererMemorySamples(db: NodeSqliteDB): RendererMemorySampleExport {
  return {
    ...summarizeRendererMemorySamples(db),
    samples: listRendererMemorySamples(db),
  };
}
