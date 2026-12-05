/**
 * Opt-in trim cost at mesh scale. Never runs in CI — enable with MESH_PERF=1.
 */
import { describe, expect, it } from 'vitest';

import type { NodeRecord } from '../stores/nodeStore';
import { trimNodeStoreWorkingSet } from './nodeRetentionPolicy';

const enabled = process.env.MESH_PERF === '1';

function buildBucket(size: number): Record<number, NodeRecord> {
  const byId: Record<number, NodeRecord> = {};
  const now = Date.now();
  for (let i = 1; i <= size; i++) {
    byId[i] = {
      nodeId: i,
      longName: `N${i}`,
      shortName: `n${i}`,
      lastHeardAt: now - i * 1000,
    };
  }
  return byId;
}

describe.skipIf(!enabled)('nodeRetentionPolicy trim cost', () => {
  it('measures trim of 100k node bucket', () => {
    const bucket = buildBucket(100_000);
    trimNodeStoreWorkingSet(bucket);
    const runs = 5;
    const t0 = performance.now();
    for (let i = 0; i < runs; i++) {
      trimNodeStoreWorkingSet(bucket, { selfNodeId: 1, maxNodes: 100_000 });
    }
    const avgMs = (performance.now() - t0) / runs;
    console.debug(`[nodeRetentionPolicy.bench] n=100000 avgMs=${avgMs.toFixed(2)}`);
    expect(avgMs).toBeGreaterThan(0);
  });
});
