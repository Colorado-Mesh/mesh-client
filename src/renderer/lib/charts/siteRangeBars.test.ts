import { describe, expect, it } from 'vitest';

import { siteRangeBars } from './siteRangeBars';

describe('siteRangeBars', () => {
  it('ranks positive ranges and drops blanks', () => {
    expect(
      siteRangeBars([
        { name: 'Ridge', rangeKm: 4.24 },
        { name: '  ', rangeKm: 20 },
        { name: 'Base', rangeKm: Number.NaN },
        { name: 'Summit', rangeKm: 12 },
        { name: 'Creek', rangeKm: 0 },
      ]),
    ).toEqual([
      { label: 'Summit', rangeKm: 12 },
      { label: 'Ridge', rangeKm: 4.2 },
    ]);
  });

  it('honors the limit', () => {
    const rows = siteRangeBars(
      [
        { name: 'A', rangeKm: 1 },
        { name: 'B', rangeKm: 3 },
        { name: 'C', rangeKm: 2 },
      ],
      2,
    );
    expect(rows.map((row) => row.label)).toEqual(['B', 'C']);
  });
});
