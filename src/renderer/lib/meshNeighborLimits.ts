/**
 * Bound NeighborInfo / mheard lists so MQTT or malicious feeds cannot exhaust the renderer.
 * Firmware NeighborInfo is already small; MQTT JSON is not.
 */

/** Per-reporter neighbor rows retained after ingest / decode. */
export const MAX_MESH_NEIGHBOR_ENTRIES = 256;

/**
 * Max NeighborInfo reporters retained per identity / MQTT map.
 * Rotating attacker-chosen `from` IDs must not accumulate unbounded maps.
 */
export const MAX_MESH_NEIGHBOR_REPORTERS = 512;

/**
 * Max neighbor rows inspected (accepted or rejected) before merge/slice in Measured RF builders.
 * Bidirectional pairs need room above the final display cap; rejected GPS/age rows still count.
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

/**
 * Keep the freshest reporter records by `timestamp` (missing/invalid → 0), capped at `maxReporters`.
 * Stable for already-under-cap inputs (returns the same object when given a Record that fits).
 */
export function capNeighborInfoReporters<T extends { timestamp?: number }>(
  byReporter: Record<number, T>,
  maxReporters: number = MAX_MESH_NEIGHBOR_REPORTERS,
): Record<number, T> {
  if (maxReporters <= 0) return {};
  const keys = Object.keys(byReporter);
  if (keys.length <= maxReporters) return byReporter;
  const ranked = keys
    .map((key) => {
      const nodeId = Number(key);
      const record = byReporter[nodeId];
      const ts = record.timestamp;
      return {
        nodeId,
        record,
        timestamp: ts != null && Number.isFinite(ts) ? ts : 0,
      };
    })
    .sort((a, b) => b.timestamp - a.timestamp || b.nodeId - a.nodeId);
  const out: Record<number, T> = {};
  for (let i = 0; i < Math.min(maxReporters, ranked.length); i += 1) {
    const row = ranked[i];
    out[row.nodeId] = row.record;
  }
  return out;
}

/** Cap a Map of NeighborInfo-like records by freshness (mutates nothing; returns a new Map). */
export function capNeighborInfoReporterMap<T extends { timestamp?: number }>(
  byReporter: ReadonlyMap<number, T>,
  maxReporters: number = MAX_MESH_NEIGHBOR_REPORTERS,
): Map<number, T> {
  if (maxReporters <= 0) return new Map();
  if (byReporter.size <= maxReporters) return new Map(byReporter);
  const ranked = [...byReporter.entries()]
    .map(([nodeId, record]) => ({
      nodeId,
      record,
      timestamp:
        record.timestamp != null && Number.isFinite(record.timestamp) ? record.timestamp : 0,
    }))
    .sort((a, b) => b.timestamp - a.timestamp || b.nodeId - a.nodeId);
  const out = new Map<number, T>();
  for (let i = 0; i < Math.min(maxReporters, ranked.length); i += 1) {
    const row = ranked[i];
    out.set(row.nodeId, row.record);
  }
  return out;
}
