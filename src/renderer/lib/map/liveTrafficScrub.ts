/**
 * Scrub helpers for 24h Live traffic replay (keeps live window constants unchanged).
 */

import { LIVE_TRAFFIC_MAX_AGE_MS } from '@/renderer/lib/map/liveTrafficModel';
import {
  LIVE_TRAFFIC_OBSERVATION_MAX_AGE_MS,
  type LiveTrafficObservationRow,
} from '@/renderer/lib/map/liveTrafficObservationRing';

/** Live mode still uses the short window; scrub uses asOf tip. */
const LIVE_TRAFFIC_SCRUB_TIP_WINDOW_MS = LIVE_TRAFFIC_MAX_AGE_MS;

export function clampScrubTime(scrubTime: number, nowMs: number): number {
  const min = nowMs - LIVE_TRAFFIC_OBSERVATION_MAX_AGE_MS;
  if (!Number.isFinite(scrubTime)) return nowMs;
  return Math.min(nowMs, Math.max(min, scrubTime));
}

export function observationsAsOf(
  rows: readonly LiveTrafficObservationRow[],
  asOf: number,
  windowMs: number = LIVE_TRAFFIC_SCRUB_TIP_WINDOW_MS,
): LiveTrafficObservationRow[] {
  const from = asOf - windowMs;
  return rows.filter((row) => row.ts > from && row.ts <= asOf);
}

export function isLiveScrubTip(scrubTime: number | null, nowMs: number): boolean {
  return scrubTime == null || Math.abs(scrubTime - nowMs) < 1000;
}
