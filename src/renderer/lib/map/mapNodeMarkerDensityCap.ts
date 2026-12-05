import type { MeshNode } from '../types';

export const MAP_NODE_MARKER_DENSITY_CAP = 2500;

/**
 * Cap map markers while keeping self + favorites. Remaining slots fill by newest `last_heard`.
 */
export function applyMapNodeMarkerDensityCap(
  nodes: MeshNode[],
  myNodeNum: number,
  cap: number = MAP_NODE_MARKER_DENSITY_CAP,
): MeshNode[] {
  if (nodes.length <= cap) return nodes;
  const protectedNodes: MeshNode[] = [];
  const rest: MeshNode[] = [];
  for (const n of nodes) {
    if (n.node_id === myNodeNum || n.favorited) protectedNodes.push(n);
    else rest.push(n);
  }
  rest.sort((a, b) => b.last_heard - a.last_heard);
  const capped = [...protectedNodes];
  for (const n of rest) {
    if (capped.length >= cap) break;
    capped.push(n);
  }
  return capped.sort((a, b) => a.node_id - b.node_id);
}
