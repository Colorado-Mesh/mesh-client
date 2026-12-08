import { describe, expect, it } from 'vitest';

import {
  buildHotCorridorEdgeCounts,
  HOT_CORRIDOR_WINDOW_MS,
  hotCorridorPairKey,
} from './buildHotCorridorEdges';

describe('buildHotCorridorEdgeCounts', () => {
  const now = 1_700_000_000_000;

  it('counts segments inside the window', () => {
    const counts = buildHotCorridorEdgeCounts(
      [
        { key: '1-2', observedAt: now - 1000 },
        { key: '1-2', observedAt: now - 2000 },
        { key: '3-4', observedAt: now - HOT_CORRIDOR_WINDOW_MS - 1 },
      ],
      now,
    );
    expect(counts.get('1-2')).toBe(2);
    expect(counts.has('3-4')).toBe(false);
  });

  it('returns empty for empty input', () => {
    expect(buildHotCorridorEdgeCounts([], now).size).toBe(0);
  });
});

describe('hotCorridorPairKey', () => {
  it('is order-independent', () => {
    expect(hotCorridorPairKey(2, 1)).toBe(hotCorridorPairKey(1, 2));
  });
});
