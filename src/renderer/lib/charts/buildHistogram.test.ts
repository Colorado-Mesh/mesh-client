import { describe, expect, it } from 'vitest';

import { bucketByTime } from './bucketByTime';
import {
  BATTERY_HISTOGRAM_BUCKETS,
  buildHistogram,
  HOP_HISTOGRAM_BUCKETS,
  SNR_HISTOGRAM_BUCKETS,
} from './buildHistogram';
import { downsample } from './downsample';
import { pushCappedSample, RingBuffer } from './ringBuffer';

describe('buildHistogram', () => {
  it('buckets SNR values into the first matching range', () => {
    const bars = buildHistogram([-12, -7, -2, 3, 8, 12, 3], SNR_HISTOGRAM_BUCKETS);
    expect(bars.map((b) => b.count)).toEqual([1, 1, 1, 2, 1, 1]);
  });

  it('counts hop 5+ together', () => {
    const bars = buildHistogram([0, 1, 5, 9], HOP_HISTOGRAM_BUCKETS);
    expect(bars.find((b) => b.label === '5+')?.count).toBe(2);
  });

  it('covers the battery scale', () => {
    const bars = buildHistogram([0, 25, 50, 75, 100], BATTERY_HISTOGRAM_BUCKETS);
    expect(bars.every((b) => b.count === 1)).toBe(true);
  });
});

describe('bucketByTime', () => {
  it('fills empty minute buckets between first and last', () => {
    const points = [
      { t: 60_000, id: 'a' },
      { t: 180_000, id: 'b' },
    ];
    const buckets = bucketByTime(points, 'minute');
    expect(buckets).toHaveLength(3);
    expect(buckets.map((b) => b.count)).toEqual([1, 0, 1]);
  });

  it('returns empty for no points', () => {
    expect(bucketByTime([], 'hour')).toEqual([]);
  });
});

describe('RingBuffer / pushCappedSample', () => {
  it('drops the oldest when over capacity', () => {
    const ring = new RingBuffer<number>(3);
    expect(ring.capacity).toBe(3);
    expect(ring.size).toBe(0);
    ring.push(1, 1);
    ring.push(2, 2);
    ring.push(3, 3);
    ring.push(4, 4);
    expect(ring.size).toBe(3);
    expect(ring.toArray().map((s) => s.value)).toEqual([2, 3, 4]);
    ring.clear();
    expect(ring.size).toBe(0);
    expect(ring.toArray()).toEqual([]);
  });

  it('pushCappedSample keeps a capped plain array', () => {
    let samples = pushCappedSample([], 1, 2, 10);
    samples = pushCappedSample(samples, 2, 2, 20);
    samples = pushCappedSample(samples, 3, 2, 30);
    expect(samples.map((s) => s.value)).toEqual([2, 3]);
  });
});

describe('downsample', () => {
  it('returns a copy when under the cap', () => {
    const pts = [1, 2, 3];
    expect(downsample(pts, 10)).toEqual([1, 2, 3]);
    expect(downsample(pts, 10)).not.toBe(pts);
  });

  it('keeps first and last when reducing', () => {
    const pts = Array.from({ length: 100 }, (_, i) => i);
    const out = downsample(pts, 5);
    expect(out).toHaveLength(5);
    expect(out[0]).toBe(0);
    expect(out[out.length - 1]).toBe(99);
  });
});
