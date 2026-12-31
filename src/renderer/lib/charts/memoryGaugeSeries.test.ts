import { describe, expect, it } from 'vitest';

import { buildMemoryGaugeSeries, buildMemoryGaugeTrendRows } from './memoryGaugeSeries';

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

  it('sorts non-core movers by relative range, then peak, and caps lines', () => {
    const series = buildMemoryGaugeSeries(
      [
        { at: 1, gauges: { a: 1, b: 10, c: 20 } },
        { at: 2, gauges: { a: 5, b: 14, c: 23 } },
      ],
      2,
    );
    // a grows 400% of its peak (4/5), b grows 29% (4/14), c is flat.
    expect(series.keys).toEqual(['a', 'b']);
  });

  it('always includes core store gauges even when flat', () => {
    const series = buildMemoryGaugeSeries(
      [
        { at: 1, gauges: { 'node.total': 10, 'msg.total': 5, noisy: 1 } },
        { at: 2, gauges: { 'node.total': 10, 'msg.total': 5, noisy: 1000 } },
      ],
      3,
    );
    expect(series.keys).toEqual(['node.total', 'msg.total', 'noisy']);
  });

  it('reserves room for movers when all core keys are present', () => {
    const base: Record<string, number> = {
      'node.total': 1,
      'msg.total': 1,
      'raw.device': 1,
      'rns.peers': 1,
      'rnsActivity.rows': 1,
      'meshcore.contacts': 1,
      'path.records': 1,
      'ui.msgArrayLive': 1,
      'msg.payloadChars': 100,
    };
    const series = buildMemoryGaugeSeries([
      { at: 1, gauges: base },
      { at: 2, gauges: { ...base, 'msg.payloadChars': 500 } },
    ]);
    expect(series.keys).toContain('msg.payloadChars');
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

describe('buildMemoryGaugeTrendRows', () => {
  it('plots percent change when the baseline is positive', () => {
    const series = buildMemoryGaugeSeries([
      { at: 1, gauges: { a: 10 } },
      { at: 2, gauges: { a: 15 } },
    ]);
    const trend = buildMemoryGaugeTrendRows(series);
    expect(trend.modes).toEqual(['percent']);
    expect(trend.rows.map((row) => row.values)).toEqual([[0], [50]]);
    expect(trend.rows.map((row) => row.rawValues)).toEqual([[10], [15]]);
  });

  it('falls back to absolute values when the baseline is zero', () => {
    const series = buildMemoryGaugeSeries([
      { at: 1, gauges: { a: 0 } },
      { at: 2, gauges: { a: 5 } },
    ]);
    const trend = buildMemoryGaugeTrendRows(series);
    expect(trend.modes).toEqual(['absolute']);
    expect(trend.rows.map((row) => row.values)).toEqual([[0], [5]]);
  });
});
