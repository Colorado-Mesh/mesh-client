import { describe, expect, it } from 'vitest';

import {
  capAndDedupeMeshNeighbors,
  capNeighborInfoReporterMap,
  capNeighborInfoReporters,
  MAX_MESH_NEIGHBOR_ENTRIES,
  MAX_MESH_NEIGHBOR_REPORTERS,
} from './meshNeighborLimits';

describe('capAndDedupeMeshNeighbors', () => {
  it('dedupes by nodeId and preserves first occurrence', () => {
    expect(
      capAndDedupeMeshNeighbors([
        { nodeId: 1, snr: 1 },
        { nodeId: 2, snr: 2 },
        { nodeId: 1, snr: 9 },
      ]),
    ).toEqual([
      { nodeId: 1, snr: 1 },
      { nodeId: 2, snr: 2 },
    ]);
  });

  it('caps to the max entry budget', () => {
    const neighbors = Array.from({ length: MAX_MESH_NEIGHBOR_ENTRIES + 40 }, (_, i) => ({
      nodeId: i + 1,
      snr: 0,
    }));
    expect(capAndDedupeMeshNeighbors(neighbors)).toHaveLength(MAX_MESH_NEIGHBOR_ENTRIES);
  });
});

describe('capNeighborInfoReporters', () => {
  it('returns the same object when under the reporter cap', () => {
    const byReporter = {
      1: { timestamp: 10, neighbors: [] as { nodeId: number }[] },
      2: { timestamp: 20, neighbors: [] as { nodeId: number }[] },
    };
    expect(capNeighborInfoReporters(byReporter)).toBe(byReporter);
  });

  it('keeps the freshest reporters when over the cap', () => {
    const byReporter: Record<number, { timestamp: number }> = {};
    for (let i = 1; i <= MAX_MESH_NEIGHBOR_REPORTERS + 40; i += 1) {
      byReporter[i] = { timestamp: i };
    }
    const capped = capNeighborInfoReporters(byReporter);
    const ids = Object.keys(capped)
      .map(Number)
      .sort((a, b) => a - b);
    expect(ids).toHaveLength(MAX_MESH_NEIGHBOR_REPORTERS);
    expect(ids[0]).toBe(41);
    expect(ids[ids.length - 1]).toBe(MAX_MESH_NEIGHBOR_REPORTERS + 40);
  });
});

describe('capNeighborInfoReporterMap', () => {
  it('keeps the freshest Map entries when over the cap', () => {
    const byReporter = new Map<number, { timestamp: number }>();
    for (let i = 1; i <= MAX_MESH_NEIGHBOR_REPORTERS + 5; i += 1) {
      byReporter.set(i, { timestamp: i });
    }
    const capped = capNeighborInfoReporterMap(byReporter);
    expect(capped.size).toBe(MAX_MESH_NEIGHBOR_REPORTERS);
    expect(capped.has(1)).toBe(false);
    expect(capped.has(MAX_MESH_NEIGHBOR_REPORTERS + 5)).toBe(true);
  });
});
