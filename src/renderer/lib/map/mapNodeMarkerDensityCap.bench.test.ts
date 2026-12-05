/**
 * Opt-in map marker density cap cost. Never runs in CI — enable with MESH_PERF=1.
 */
import { describe, expect, it } from 'vitest';

import type { MeshNode } from '../types';
import {
  applyMapNodeMarkerDensityCap,
  MAP_NODE_MARKER_DENSITY_CAP,
} from './mapNodeMarkerDensityCap';

const enabled = process.env.MESH_PERF === '1';

function buildNodes(count: number): MeshNode[] {
  return Array.from({ length: count }, (_, i) => ({
    node_id: i + 1,
    long_name: `N${i + 1}`,
    short_name: `n${i + 1}`,
    hw_model: 'T',
    snr: 0,
    battery: 0,
    last_heard: count - i,
    latitude: 0,
    longitude: 0,
  }));
}

describe.skipIf(!enabled)('mapNodeMarkerDensityCap cost', () => {
  it('measures density selection at 10k candidates', () => {
    const nodes = buildNodes(10_000);
    const myNodeNum = 1;
    applyMapNodeMarkerDensityCap(nodes, myNodeNum);
    const runs = 10;
    const t0 = performance.now();
    for (let i = 0; i < runs; i++) {
      applyMapNodeMarkerDensityCap(nodes, myNodeNum, MAP_NODE_MARKER_DENSITY_CAP);
    }
    const avgMs = (performance.now() - t0) / runs;
    console.debug(`[mapNodeMarkerDensityCap.bench] n=10000 avgMs=${avgMs.toFixed(2)}`);
    expect(avgMs).toBeGreaterThan(0);
  });
});
