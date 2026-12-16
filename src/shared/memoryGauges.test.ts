import { describe, expect, it } from 'vitest';

import {
  MAX_MEMORY_GAUGE_ENTRIES,
  MAX_MEMORY_GAUGE_KEY_LENGTH,
  parseMemoryGaugesJson,
  sanitizeMemoryGauges,
} from './memoryGauges';

describe('sanitizeMemoryGauges', () => {
  it('keeps finite non-negative numbers as integers and drops everything else', () => {
    expect(
      sanitizeMemoryGauges({
        ok: 12.9,
        zero: 0,
        negative: -1,
        nan: Number.NaN,
        inf: Number.POSITIVE_INFINITY,
        str: '5',
        nested: { a: 1 },
      }),
    ).toEqual({ ok: 12, zero: 0 });
  });

  it('rejects non-objects, arrays, and empty results', () => {
    expect(sanitizeMemoryGauges(null)).toBeNull();
    expect(sanitizeMemoryGauges('x')).toBeNull();
    expect(sanitizeMemoryGauges([1, 2])).toBeNull();
    expect(sanitizeMemoryGauges({ bad: -5 })).toBeNull();
  });

  it('preserves all currently registered gauge entries (including beyond 64)', () => {
    const gauges: Record<string, number> = {};
    for (let i = 0; i < 72; i += 1) gauges[`g${i}`] = i;
    expect(MAX_MEMORY_GAUGE_ENTRIES).toBeGreaterThanOrEqual(72);
    expect(Object.keys(sanitizeMemoryGauges(gauges) ?? {})).toHaveLength(72);
  });

  it('bounds entry count and key length', () => {
    const many: Record<string, number> = {};
    for (let i = 0; i < MAX_MEMORY_GAUGE_ENTRIES + 20; i += 1) many[`k${i}`] = i;
    expect(Object.keys(sanitizeMemoryGauges(many) ?? {})).toHaveLength(MAX_MEMORY_GAUGE_ENTRIES);
    expect(sanitizeMemoryGauges({ ['x'.repeat(MAX_MEMORY_GAUGE_KEY_LENGTH + 1)]: 1 })).toBeNull();
  });
});

describe('parseMemoryGaugesJson', () => {
  it('parses valid JSON and tolerates null/malformed input', () => {
    expect(parseMemoryGaugesJson('{"a":3}')).toEqual({ a: 3 });
    expect(parseMemoryGaugesJson(null)).toBeNull();
    expect(parseMemoryGaugesJson('')).toBeNull();
    expect(parseMemoryGaugesJson('{oops')).toBeNull();
  });
});
