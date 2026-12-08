import { describe, expect, it } from 'vitest';

import { rankBySnr } from './rankBySnr';

describe('rankBySnr', () => {
  it('ranks finite readings highest first and drops blanks', () => {
    expect(
      rankBySnr([
        { label: 'Ridge', snr: 1.5 },
        { label: '  ', snr: 20 },
        { label: 'Base', snr: Number.NaN },
        { label: 'Summit', snr: 9 },
        { label: 'Creek', snr: -3 },
      ]),
    ).toEqual([
      { label: 'Summit', snr: 9 },
      { label: 'Ridge', snr: 1.5 },
      { label: 'Creek', snr: -3 },
    ]);
  });

  it('honors the limit', () => {
    const rows = [
      { label: 'A', snr: 1 },
      { label: 'B', snr: 3 },
      { label: 'C', snr: 2 },
    ];
    expect(rankBySnr(rows, 2).map((row) => row.label)).toEqual(['B', 'C']);
  });
});
