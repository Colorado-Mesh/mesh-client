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

/**
 * Group timed points into ordered buckets. Empty buckets between the first and last
 * sample are filled with count 0 so rate charts draw continuous axes.
 */
export function bucketByTime<T extends TimedPoint>(
  points: readonly T[],
  unit: TimeBucketUnit,
): TimeBucket<T>[] {
  if (points.length === 0) return [];
  const size = UNIT_MS[unit];
  const map = new Map<number, T[]>();
  let min = Infinity;
  let max = -Infinity;
  for (const p of points) {
    const key = floorToBucket(p.t, unit);
    if (key < min) min = key;
    if (key > max) max = key;
    const list = map.get(key);
    if (list) list.push(p);
    else map.set(key, [p]);
  }
  const out: TimeBucket<T>[] = [];
  for (let t = min; t <= max; t += size) {
    const items = map.get(t) ?? [];
    out.push({ t, count: items.length, items });
  }
  return out;
}
