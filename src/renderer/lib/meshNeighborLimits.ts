/**
 * Bound NeighborInfo / mheard lists so MQTT or malicious feeds cannot exhaust the renderer.
 * Firmware NeighborInfo is already small; MQTT JSON is not.
 */

/** Per-reporter neighbor rows retained after ingest / decode. */
export const MAX_MESH_NEIGHBOR_ENTRIES = 256;

/**
 * Max directed edges materialized before merge/slice in Measured RF builders.
 * Bidirectional pairs need room above the final display cap.
 */
export const MAX_MEASURED_RF_EDGE_WORK = 5_000;

export function capAndDedupeMeshNeighbors<T extends { nodeId: number }>(
  neighbors: readonly T[],
  maxCount: number = MAX_MESH_NEIGHBOR_ENTRIES,
): T[] {
  if (neighbors.length === 0 || maxCount <= 0) return [];
  const seen = new Set<number>();
  const out: T[] = [];
  for (const neighbor of neighbors) {
    const id = neighbor.nodeId;
    if (!Number.isFinite(id) || id === 0) continue;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(neighbor);
    if (out.length >= maxCount) break;
  }
  return out;
}
