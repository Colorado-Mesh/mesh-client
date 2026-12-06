import { describe, expect, it } from 'vitest';

import { largestMemoryGauges } from './memoryGaugeDeltas';

describe('largestMemoryGauges', () => {
  it('orders by size with deltas vs previous', () => {
    expect(largestMemoryGauges({ a: 10, b: 500, c: 40 }, { a: 4, b: 400 }, 2)).toEqual([
      { key: 'b', value: 500, delta: 100 },
      { key: 'c', value: 40, delta: undefined },
    ]);
  });

  it('handles missing latest and no previous', () => {
    expect(largestMemoryGauges(undefined, undefined)).toEqual([]);
    expect(largestMemoryGauges({ a: 1 }, undefined)).toEqual([
      { key: 'a', value: 1, delta: undefined },
    ]);
  });
});
