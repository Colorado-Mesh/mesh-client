/**
 * Scrub helpers for 24h Live traffic replay (keeps live window constants unchanged).
 */

import {
  LIVE_TRAFFIC_MAX_AGE_MS,
  type LiveTrafficEvent,
} from '@/renderer/lib/map/liveTrafficModel';
import {
  LIVE_TRAFFIC_OBSERVATION_MAX_AGE_MS,
  LIVE_TRAFFIC_OBSERVATION_MAX_COUNT,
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

/**
 * Merge new live events into the session Replay buffer with age + count bounds.
 * Prevents a high-rate rotating-ID regional feed from exhausting renderer memory.
 */
export function mergeLiveTrafficEventHistory(
  prev: readonly LiveTrafficEvent[],
  incoming: readonly LiveTrafficEvent[],
  nowMs: number,
  opts?: { maxAgeMs?: number; maxCount?: number },
): LiveTrafficEvent[] {
  const maxAgeMs = opts?.maxAgeMs ?? LIVE_TRAFFIC_OBSERVATION_MAX_AGE_MS;
  const maxCount = opts?.maxCount ?? LIVE_TRAFFIC_OBSERVATION_MAX_COUNT;
  const seen = new Set(prev.map((event) => event.id));
  const fresh: LiveTrafficEvent[] = [];
  for (const event of incoming) {
    if (seen.has(event.id)) continue;
    seen.add(event.id);
    fresh.push(event);
  }
  if (fresh.length === 0) {
    if (prev.length === 0) return prev as LiveTrafficEvent[];
    const oldestTs = prev.at(0)?.ts;
    if (oldestTs !== undefined && oldestTs >= nowMs - maxAgeMs && prev.length <= maxCount) {
      return prev as LiveTrafficEvent[];
    }
    return boundLiveTrafficEventHistory(prev, nowMs, maxAgeMs, maxCount);
  }
  return boundLiveTrafficEventHistory([...prev, ...fresh], nowMs, maxAgeMs, maxCount);
}

export function boundLiveTrafficEventHistory(
  events: readonly LiveTrafficEvent[],
  nowMs: number,
  maxAgeMs: number = LIVE_TRAFFIC_OBSERVATION_MAX_AGE_MS,
  maxCount: number = LIVE_TRAFFIC_OBSERVATION_MAX_COUNT,
): LiveTrafficEvent[] {
  const cutoff = nowMs - maxAgeMs;
  const kept = events
    .filter((event) => event.ts >= cutoff)
    .slice()
    .sort((a, b) => a.ts - b.ts);
  if (kept.length <= maxCount) return kept;
  return kept.slice(kept.length - maxCount);
}
