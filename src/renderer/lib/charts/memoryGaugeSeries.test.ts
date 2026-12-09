import { describe, expect, it } from 'vitest';

import { buildMemoryGaugeSeries } from './memoryGaugeSeries';

describe('buildMemoryGaugeSeries', () => {
  it('returns no series with fewer than two samples', () => {
    expect(buildMemoryGaugeSeries([{ at: 1, gauges: { 'a.n': 1 } }])).toEqual({
      keys: [],
      rows: [],
    });
  });

  it('drops keys that never change', () => {
    const series = buildMemoryGaugeSeries([
      { at: 1, gauges: { stable: 5, moving: 1 } },
      { at: 2, gauges: { stable: 5, moving: 4 } },
    ]);
    expect(series.keys).toEqual(['moving']);
  });

  it('sorts by range, then peak, and caps the number of lines', () => {
    const series = buildMemoryGaugeSeries(
      [
        { at: 1, gauges: { a: 1, b: 10, c: 20 } },
        { at: 2, gauges: { a: 5, b: 14, c: 23 } },
      ],
      2,
    );
    // a and b both move 4; b has the higher peak, so it is first.
    expect(series.keys).toEqual(['b', 'a']);
  });

  it('aligns values by key and leaves gaps as null', () => {
    const series = buildMemoryGaugeSeries([
      { at: 1, gauges: { 'node.total': 3 } },
      { at: 2 },
      { at: 3, gauges: { 'node.total': 8 } },
    ]);
    expect(series.keys).toEqual(['node.total']);
    expect(series.rows).toEqual([
      { at: 1, values: [3] },
      { at: 2, values: [null] },
      { at: 3, values: [8] },
    ]);
  });
});
