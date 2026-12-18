import { describe, expect, it } from 'vitest';

import { normalizeWllamaLoadOptions } from './wllamaLoadOptions';

describe('normalizeWllamaLoadOptions', () => {
  it('returns undefined for absent or empty options', () => {
    expect(normalizeWllamaLoadOptions(undefined)).toBeUndefined();
    expect(normalizeWllamaLoadOptions({})).toBeUndefined();
  });

  it('keeps valid MoE and checkpoint options', () => {
    expect(
      normalizeWllamaLoadOptions({
        moeCpu: true,
        moeCacheMib: 1024.9,
        moeDisk: true,
        nCtxCheckpoints: 4,
        checkpointMinStep: 16,
      }),
    ).toEqual({
      moeCpu: true,
      moeCacheMib: 1024,
      moeDisk: true,
      nCtxCheckpoints: 4,
      checkpointMinStep: 16,
    });
  });

  it('drops moeDisk without a cache size and rejects invalid values', () => {
    expect(normalizeWllamaLoadOptions({ moeDisk: true })).toBeUndefined();
    expect(normalizeWllamaLoadOptions({ moeDisk: true, moeCacheMib: 0 })).toEqual({
      moeCacheMib: 0,
    });
    expect(
      normalizeWllamaLoadOptions({
        moeCacheMib: 4096,
        nCtxCheckpoints: Number.NaN,
        checkpointMinStep: -2,
      }),
    ).toBeUndefined();
  });
});
