import { describe, expect, it } from 'vitest';

import { memoryGaugeBars } from './memoryGaugeBars';

describe('memoryGaugeBars', () => {
  it('keeps positive counts in order and drops the rest', () => {
    expect(
      memoryGaugeBars([
        { key: 'node.total', value: 12 },
        { key: 'raw.device', value: 0 },
        { key: ' ', value: 9 },
        { key: 'diag.hopPoints', value: 4 },
        { key: 'bad', value: Number.NaN },
      ]),
    ).toEqual([
      { label: 'node.total', value: 12 },
      { label: 'diag.hopPoints', value: 4 },
    ]);
  });

  it('honors the limit', () => {
    expect(
      memoryGaugeBars(
        [
          { key: 'a', value: 3 },
          { key: 'b', value: 2 },
        ],
        1,
      ),
    ).toEqual([{ label: 'a', value: 3 }]);
  });
});
