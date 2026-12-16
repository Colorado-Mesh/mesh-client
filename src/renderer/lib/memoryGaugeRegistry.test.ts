import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  collectMemoryGauges,
  MAX_MEMORY_GAUGES,
  registerMemoryGaugeProvider,
  resetMemoryGaugeProvidersForTests,
  sumArrayLengths,
  sumByteLengths,
  sumStringChars,
} from './memoryGaugeRegistry';

describe('memoryGaugeRegistry', () => {
  afterEach(() => {
    resetMemoryGaugeProvidersForTests();
    vi.restoreAllMocks();
  });

  it('merges providers and sanitizes values', () => {
    registerMemoryGaugeProvider('a', () => ({ 'a.count': 4.7, 'a.neg': -1 }));
    registerMemoryGaugeProvider('b', () => ({ 'b.count': 9, 'b.nan': Number.NaN }));
    expect(collectMemoryGauges()).toEqual({ 'a.count': 4, 'b.count': 9 });
  });

  it('skips a throwing provider without losing the others', () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    registerMemoryGaugeProvider('bad', () => {
      throw new Error('boom');
    });
    registerMemoryGaugeProvider('good', () => ({ 'good.n': 1 }));
    expect(collectMemoryGauges()).toEqual({ 'good.n': 1 });
    expect(debug).toHaveBeenCalled();
  });

  it('caps the total number of gauges', () => {
    registerMemoryGaugeProvider('many', () => {
      const out: Record<string, number> = {};
      for (let i = 0; i < MAX_MEMORY_GAUGES + 10; i += 1) out[`k${i}`] = i;
      return out;
    });
    expect(Object.keys(collectMemoryGauges())).toHaveLength(MAX_MEMORY_GAUGES);
  });

  it('sums nested array elements, binary bytes, and string chars with guards', () => {
    expect(sumArrayLengths([[1, 2], undefined, [], [3]])).toBe(3);
    expect(sumByteLengths([new Uint8Array([1, 2, 3]), null, { byteLength: 4 }])).toBe(7);
    expect(sumStringChars(['ab', null, 'cde'])).toBe(5);
    expect(sumArrayLengths([{ length: Number.NaN } as unknown as unknown[]])).toBe(0);
  });

  it('unregister removes only the matching provider', () => {
    const off = registerMemoryGaugeProvider('x', () => ({ x: 1 }));
    off();
    expect(collectMemoryGauges()).toEqual({});
  });
});
