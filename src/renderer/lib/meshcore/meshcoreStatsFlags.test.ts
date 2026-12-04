import { describe, expect, it } from 'vitest';

import { meshcoreStatsErrorFlagKeys } from './meshcoreStatsFlags';

describe('meshcoreStatsErrorFlagKeys', () => {
  it('returns no labels for zero, negative or non-finite values', () => {
    expect(meshcoreStatsErrorFlagKeys(0)).toEqual([]);
    expect(meshcoreStatsErrorFlagKeys(-1)).toEqual([]);
    expect(meshcoreStatsErrorFlagKeys(Number.NaN)).toEqual([]);
  });

  it('decodes the dispatcher bits and the v1.19 DIAG1 bit', () => {
    expect(meshcoreStatsErrorFlagKeys(0b111)).toEqual([
      'nodeDetailModal.statsErrorFlags.full',
      'nodeDetailModal.statsErrorFlags.cadTimeout',
      'nodeDetailModal.statsErrorFlags.startRxTimeout',
    ]);
    expect(meshcoreStatsErrorFlagKeys(1 << 8)).toEqual([
      'nodeDetailModal.statsErrorFlags.invalidText',
    ]);
    expect(meshcoreStatsErrorFlagKeys(0b1_0000_0001)).toEqual([
      'nodeDetailModal.statsErrorFlags.full',
      'nodeDetailModal.statsErrorFlags.invalidText',
    ]);
  });

  it('ignores unknown bits', () => {
    expect(meshcoreStatsErrorFlagKeys(1 << 5)).toEqual([]);
  });
});
