import { unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';

import { zipEntriesToBuffer } from './zip-async';

describe('zipEntriesToBuffer', () => {
  it('zips an entry at the fflate worker threshold without a DOM Worker', async () => {
    const big = new Uint8Array(160_000);
    big[0] = 1;
    big[159_999] = 2;
    const buf = await zipEntriesToBuffer({ 'big.bin': big }, 1);
    const files = unzipSync(new Uint8Array(buf));
    expect(files['big.bin']?.length).toBe(160_000);
    expect(files['big.bin']?.[0]).toBe(1);
    expect(files['big.bin']?.[159_999]).toBe(2);
  });
});
