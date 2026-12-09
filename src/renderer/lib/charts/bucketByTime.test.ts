import { describe, expect, it } from 'vitest';

import { MS_PER_MINUTE } from '@/shared/timeConstants';

import { bucketByTime, DEFAULT_MAX_TIME_BUCKETS } from './bucketByTime';

describe('bucketByTime', () => {
  it('returns empty array for empty or non-finite inputs', () => {
    expect(bucketByTime([], 'minute')).toEqual([]);
    expect(
      bucketByTime(
        [{ t: Number.NaN }, { t: Number.POSITIVE_INFINITY }, { t: Number.NEGATIVE_INFINITY }],
        'minute',
      ),
    ).toEqual([]);
  });

  it('fills contiguous empty minute buckets across normal ranges', () => {
    const base = 1_700_000_040_000; // aligned to minute boundary
    const out = bucketByTime(
      [{ t: base + 1_000 }, { t: base + 15_000 }, { t: base + 3 * MS_PER_MINUTE + 500 }],
      'minute',
    );
    expect(out).toHaveLength(4);
    expect(out.map((b) => b.count)).toEqual([2, 0, 0, 1]);
  });

  it('caps bucket allocation when epoch 0 or seconds timestamps are mixed with current ms', () => {
    const now = 1_750_000_000_000;
    const mixed = [{ t: 0 }, { t: 1_750_000_000 }, { t: now - MS_PER_MINUTE }, { t: now }];
    const out = bucketByTime(mixed, 'minute', 60);
    expect(out.length).toBeLessThanOrEqual(60);
    expect(out.at(-1)?.count).toBe(1);
    expect(out.at(-2)?.count).toBe(1);

    const defaultCapped = bucketByTime([{ t: 0 }, { t: now }], 'minute');
    expect(defaultCapped.length).toBeLessThanOrEqual(DEFAULT_MAX_TIME_BUCKETS);
    expect(defaultCapped.at(-1)?.count).toBe(1);
  });
});
