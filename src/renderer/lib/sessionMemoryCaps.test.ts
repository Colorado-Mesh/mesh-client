import { describe, expect, it } from 'vitest';

import {
  appendToRingMap,
  LARGE_MESH_NODE_THRESHOLD,
  MAX_DIAGNOSTICS_TRACKED_NODES,
  MAX_MESH_ENTITY_CAP,
  MAX_RETICULUM_IDENTITY_DESTINATIONS,
  MAX_RMAP_DISCOVERED_ROWS,
  MEGA_MESH_FULL_PEER_REFRESH_MAX_AGE_MS,
  MEGA_MESH_NODE_THRESHOLD,
  setWithMaxSize,
  trimArrayTail,
  trimMapToMaxSize,
  trimMapToMaxSizeKeeping,
} from './sessionMemoryCaps';

describe('sessionMemoryCaps', () => {
  it('aligns product caps and large/mega mesh thresholds', () => {
    expect(MAX_MESH_ENTITY_CAP).toBe(100_000);
    expect(MAX_DIAGNOSTICS_TRACKED_NODES).toBe(MAX_MESH_ENTITY_CAP);
    expect(MAX_RETICULUM_IDENTITY_DESTINATIONS).toBe(MAX_MESH_ENTITY_CAP);
    expect(MAX_RMAP_DISCOVERED_ROWS).toBe(2_000);
    expect(LARGE_MESH_NODE_THRESHOLD).toBe(2000);
    expect(MEGA_MESH_NODE_THRESHOLD).toBe(10_000);
    expect(MEGA_MESH_FULL_PEER_REFRESH_MAX_AGE_MS).toBe(10 * 60_000);
  });

  it('trimArrayTail keeps newest entries', () => {
    expect(trimArrayTail([1, 2, 3, 4, 5], 3)).toEqual([3, 4, 5]);
  });

  it('trimMapToMaxSize evicts oldest keys', () => {
    const map = new Map<number, string>([
      [1, 'a'],
      [2, 'b'],
      [3, 'c'],
    ]);
    expect([...trimMapToMaxSize(map, 2).keys()]).toEqual([2, 3]);
  });

  it('trimMapToMaxSizeKeeping prefers retaining keepIds', () => {
    const map = new Map<number, string>([
      [1, 'a'],
      [2, 'b'],
      [3, 'c'],
      [4, 'd'],
    ]);
    const trimmed = trimMapToMaxSizeKeeping(map, 2, [1, 4]);
    expect([...trimmed.keys()].sort()).toEqual([1, 4]);
  });
});

describe('setWithMaxSize', () => {
  it('evicts the oldest entries in place once over max', () => {
    const map = new Map<number, string>();
    for (let i = 0; i < 5; i += 1) setWithMaxSize(map, i, `v${i}`, 3);
    expect([...map.keys()]).toEqual([2, 3, 4]);
  });

  it('refreshes position when a key is re-set', () => {
    const map = new Map<number, string>();
    setWithMaxSize(map, 1, 'a', 2);
    setWithMaxSize(map, 2, 'b', 2);
    setWithMaxSize(map, 1, 'a2', 2);
    setWithMaxSize(map, 3, 'c', 2);
    expect([...map.entries()]).toEqual([
      [1, 'a2'],
      [3, 'c'],
    ]);
  });
});

describe('appendToRingMap', () => {
  it('caps distinct map keys and evicts oldest keys first', () => {
    let map = new Map<number, string[]>();
    map = appendToRingMap(map, 1, 'a', 5, 2);
    map = appendToRingMap(map, 2, 'b', 5, 2);
    map = appendToRingMap(map, 1, 'a2', 5, 2); // refreshes key 1
    map = appendToRingMap(map, 3, 'c', 5, 2); // evicts key 2
    expect([...map.keys()]).toEqual([1, 3]);
    expect(map.get(1)).toEqual(['a', 'a2']);
  });
});
