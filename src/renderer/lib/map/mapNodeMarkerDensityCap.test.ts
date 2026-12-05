import { describe, expect, it } from 'vitest';

import type { MeshNode } from '../types';
import { applyMapNodeMarkerDensityCap } from './mapNodeMarkerDensityCap';

function node(id: number, lastHeard: number, favorited = false): MeshNode {
  return {
    node_id: id,
    long_name: `N${id}`,
    short_name: `n${id}`,
    hw_model: 'T',
    snr: 0,
    battery: 0,
    last_heard: lastHeard,
    latitude: 0,
    longitude: 0,
    favorited,
  };
}

describe('applyMapNodeMarkerDensityCap', () => {
  it('retains self and favorites then newest last_heard', () => {
    const myNodeNum = 1;
    const nodes = [
      node(1, 1),
      node(2, 100, true),
      node(3, 50),
      node(4, 40),
      node(5, 30),
      node(6, 20),
      node(7, 10),
    ];
    const capped = applyMapNodeMarkerDensityCap(nodes, myNodeNum, 5);
    expect(capped.map((n) => n.node_id).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5]);
  });
});
