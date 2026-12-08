/**
 * Slim 24h observation ring for Live traffic scrub + hearability aggregates.
 * Keeps live display caps (200 / 60s) unchanged — this is a separate buffer.
 */

import { MS_PER_HOUR } from '@/shared/timeConstants';

export const LIVE_TRAFFIC_OBSERVATION_MAX_AGE_MS = 24 * MS_PER_HOUR;
/** Hard cap so a busy/hostile feed cannot grow session buffers without bound. */
export const LIVE_TRAFFIC_OBSERVATION_MAX_COUNT = 20_000;

export interface LiveTrafficObservationRow {
  id: string;
  ts: number;
  nodeId: number;
  rssi?: number;
  snr?: number;
  /** Segment keys for scrub / hot corridors (optional). */
  segmentKeys?: readonly string[];
}

export class LiveTrafficObservationRing {
  private rows: LiveTrafficObservationRow[] = [];
  private readonly maxAgeMs: number;
  private readonly maxCount: number;

  constructor(opts: { maxAgeMs?: number; maxCount?: number } = {}) {
    this.maxAgeMs = opts.maxAgeMs ?? LIVE_TRAFFIC_OBSERVATION_MAX_AGE_MS;
    this.maxCount = opts.maxCount ?? LIVE_TRAFFIC_OBSERVATION_MAX_COUNT;
  }

  get size(): number {
    return this.rows.length;
  }

  /** Newest-last snapshot. */
  snapshot(): readonly LiveTrafficObservationRow[] {
    return this.rows;
  }

  push(row: LiveTrafficObservationRow, nowMs: number = Date.now()): void {
    this.rows.push(row);
    this.prune(nowMs);
  }

  pushMany(rows: readonly LiveTrafficObservationRow[], nowMs: number = Date.now()): void {
    for (const row of rows) this.rows.push(row);
    this.prune(nowMs);
  }

  prune(nowMs: number = Date.now()): void {
    const cutoff = nowMs - this.maxAgeMs;
    let start = 0;
    while (start < this.rows.length && this.rows[start].ts < cutoff) start += 1;
    if (start > 0) this.rows = this.rows.slice(start);
    if (this.rows.length > this.maxCount) {
      this.rows = this.rows.slice(this.rows.length - this.maxCount);
    }
  }

  /** Rows with ts in (asOf - windowMs, asOf]. */
  asOf(asOf: number, windowMs: number): LiveTrafficObservationRow[] {
    const from = asOf - windowMs;
    return this.rows.filter((row) => row.ts > from && row.ts <= asOf);
  }
}
