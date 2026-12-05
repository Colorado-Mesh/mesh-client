/**
 * Opt-in scale bench for node-list prepare/sort cost.
 * Never runs in CI — enable with MESH_PERF=1.
 *
 *   MESH_PERF=1 pnpm exec vitest run --project renderer-logic \
 *     src/renderer/lib/nodeListPrepare.bench.test.ts --coverage.enabled=false
 */
import { describe, expect, it } from 'vitest';

import type { MeshNode } from './types';

const enabled = process.env.MESH_PERF === '1';

function buildNodes(size: number): MeshNode[] {
  const nodes: MeshNode[] = [];
  for (let i = 0; i < size; i++) {
    nodes.push({
      node_id: i + 1,
      long_name: `Node ${i}`,
      short_name: `N${i % 1000}`,
      last_heard: 1_700_000_000 - i,
      hops_away: i % 7,
    } as MeshNode);
  }
  return nodes;
}

function prepareSorted(nodes: MeshNode[]): MeshNode[] {
  return [...nodes].sort((a, b) => {
    if (b.last_heard !== a.last_heard) return b.last_heard - a.last_heard;
    return a.node_id - b.node_id;
  });
}

describe.skipIf(!enabled)('node list prepare/sort cost', () => {
  it.each([1_000, 2_000, 10_000, 50_000, 100_000])('measures sort at %i rows', (size) => {
    const nodes = buildNodes(size);
    prepareSorted(nodes);
    const runs = size >= 50_000 ? 3 : 10;
    const t0 = performance.now();
    for (let i = 0; i < runs; i++) {
      prepareSorted(nodes);
    }
    const avgMs = (performance.now() - t0) / runs;
    console.debug(`[scale.bench] name=nodeListPrepare n=${size} avgMs=${avgMs.toFixed(2)}`);
    expect(avgMs).toBeGreaterThanOrEqual(0);
  });
});
