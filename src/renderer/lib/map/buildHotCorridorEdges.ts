/**
 * Busy-path / hot-corridor keys from recent live-traffic segments.
 */

import { MS_PER_MINUTE } from '@/shared/timeConstants';

export const HOT_CORRIDOR_WINDOW_MS = 10 * MS_PER_MINUTE;

export interface HotCorridorSegmentInput {
  /** Stable undirected or directed segment key (e.g. liveTrafficSegmentKey). */
  key: string;
  observedAt: number;
}

/**
 * Returns segment keys observed within the last {@link HOT_CORRIDOR_WINDOW_MS}.
 * Count is the number of observations in-window (for stroke thickening).
 */
export function buildHotCorridorEdgeCounts(
  segments: readonly HotCorridorSegmentInput[],
  nowMs: number = Date.now(),
  windowMs: number = HOT_CORRIDOR_WINDOW_MS,
): Map<string, number> {
  const counts = new Map<string, number>();
  const cutoff = nowMs - windowMs;
  for (const segment of segments) {
    if (!Number.isFinite(segment.observedAt) || segment.observedAt < cutoff) continue;
    if (!segment.key) continue;
    counts.set(segment.key, (counts.get(segment.key) ?? 0) + 1);
  }
  return counts;
}

/** Undirected pair key matching measured RF `pairKey`. */
export function hotCorridorPairKey(a: number, b: number): string {
  return a < b ? `${a}-${b}` : `${b}-${a}`;
}
