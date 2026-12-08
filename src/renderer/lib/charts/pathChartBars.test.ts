import { describe, expect, it } from 'vitest';

import type { PathRecord } from '../pathHistoryTypes';
import { pathLatencyBars, pathReliabilityBars } from './pathChartBars';

function path(partial: Partial<PathRecord> & Pick<PathRecord, 'pathHash'>): PathRecord {
  return {
    nodeId: 1,
    hopCount: 2,
    pathBytes: [],
    wasFloodDiscovery: false,
    successCount: 0,
    failureCount: 0,
    tripTimeMs: 0,
    routeWeight: 1,
    lastSuccessTs: null,
    createdAt: 0,
    updatedAt: 0,
    ...partial,
  };
}

describe('pathReliabilityBars', () => {
  it('ranks observed success rate and skips paths with no attempts', () => {
    const bars = pathReliabilityBars([
      path({ pathHash: 'aabbcc', hopCount: 1, successCount: 1, failureCount: 3 }),
      path({ pathHash: 'ddeeff', hopCount: 3, successCount: 0, failureCount: 0, tripTimeMs: 40 }),
      path({ pathHash: '112233', hopCount: 2, successCount: 3, failureCount: 1 }),
    ]);
    expect(bars).toEqual([
      { label: '2·112233', value: 75 },
      { label: '1·aabbcc', value: 25 },
    ]);
  });

  it('honors the limit', () => {
    const records = [0, 1, 2].map((i) =>
      path({
        pathHash: `aa000${i}`,
        hopCount: i,
        successCount: i + 1,
        failureCount: 1,
      }),
    );
    expect(pathReliabilityBars(records, 1)).toHaveLength(1);
  });
});

describe('pathLatencyBars', () => {
  it('keeps positive trip times, fastest first', () => {
    expect(
      pathLatencyBars([
        path({ pathHash: 'aa11', hopCount: 1, tripTimeMs: 800 }),
        path({ pathHash: 'bb22', hopCount: 2, tripTimeMs: 0 }),
        path({ pathHash: 'cc33', hopCount: 3, tripTimeMs: 120 }),
      ]),
    ).toEqual([
      { label: '3·cc33', value: 120 },
      { label: '1·aa11', value: 800 },
    ]);
  });
});
