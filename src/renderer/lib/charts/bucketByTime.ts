import { MS_PER_SECOND } from '@/shared/timeConstants';

export type TimeBucketUnit = 'minute' | 'hour' | 'day';

export interface TimedPoint {
  t: number;
}

export interface TimeBucket<T extends TimedPoint = TimedPoint> {
  /** Bucket start epoch ms. */
  t: number;
  count: number;
  items: T[];
}

const UNIT_MS: Record<TimeBucketUnit, number> = {
  minute: 60 * MS_PER_SECOND,
  hour: 60 * 60 * MS_PER_SECOND,
  day: 24 * 60 * 60 * MS_PER_SECOND,
};

/** Floor an epoch to the start of its minute/hour/day bucket. */
function floorToBucket(epochMs: number, unit: TimeBucketUnit): number {
  const size = UNIT_MS[unit];
  return Math.floor(epochMs / size) * size;
}

export const DEFAULT_MAX_TIME_BUCKETS = 10_000;

/**
 * Group timed points into ordered buckets. Empty buckets between the first and last
 * sample are filled with count 0 so rate charts draw continuous axes.
 * Non-finite timestamps are ignored and output is capped to the most recent `maxBuckets`
 * buckets so outlier timestamps (e.g. epoch 0 mixed with current ms) cannot OOM.
 */
export function bucketByTime<T extends TimedPoint>(
  points: readonly T[],
  unit: TimeBucketUnit,
  maxBuckets: number = DEFAULT_MAX_TIME_BUCKETS,
): TimeBucket<T>[] {
  if (points.length === 0) return [];
  const cap =
    Number.isFinite(maxBuckets) && maxBuckets >= 1
      ? Math.floor(maxBuckets)
      : DEFAULT_MAX_TIME_BUCKETS;
  const size = UNIT_MS[unit];
  const map = new Map<number, T[]>();
  let min = Infinity;
  let max = -Infinity;
  for (const p of points) {
    if (!Number.isFinite(p.t)) continue;
    const key = floorToBucket(p.t, unit);
    if (!Number.isFinite(key)) continue;
    if (key < min) min = key;
    if (key > max) max = key;
    const list = map.get(key);
    if (list) list.push(p);
    else map.set(key, [p]);
  }
  if (map.size === 0 || !Number.isFinite(min) || !Number.isFinite(max)) return [];
  const clampedMin = Math.max(min, max - (cap - 1) * size);
  const out: TimeBucket<T>[] = [];
  for (let t = clampedMin; t <= max && out.length < cap; t += size) {
    const items = map.get(t) ?? [];
    out.push({ t, count: items.length, items });
  }
  return out;
}
