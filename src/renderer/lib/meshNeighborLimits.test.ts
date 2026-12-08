import { describe, expect, it } from 'vitest';

import { capAndDedupeMeshNeighbors, MAX_MESH_NEIGHBOR_ENTRIES } from './meshNeighborLimits';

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
