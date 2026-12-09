/**
 * Build measured RF neighbor edges for Overview map polylines.
 * Inspiration only from Live Mesh Map World / Meshpoint Topology Links — no upstream code.
 */

import { nodeHasDisplayablePosition } from '@/renderer/lib/coordUtils';
import { MAP_NODE_MARKER_DENSITY_CAP } from '@/renderer/lib/map/mapNodeMarkerDensityCap';
import {
  capAndDedupeMeshNeighbors,
  capNeighborInfoReporterMap,
  MAX_MEASURED_RF_EDGE_WORK,
  MAX_MESH_NEIGHBOR_ENTRIES,
} from '@/renderer/lib/meshNeighborLimits';
import type { MeshNeighbor, MeshNode, NeighborInfoRecord } from '@/renderer/lib/types';
import { MS_PER_HOUR, MS_PER_SECOND } from '@/shared/timeConstants';

export interface MeasuredRfLinkEdge {
  fromId: number;
  toId: number;
  snr: number;
  rssi?: number;
  lastRxTime: number;
  /** True when only one direction was reported. */
  directed: boolean;
  /** Undirected key `min-max` for pairing. */
  pairKey: string;
}

export interface MeshCoreNeighborLike {
  resolvedNodeId?: number | null;
  snr: number;
  heardSecondsAgo?: number;
}

export interface MeshCoreNeighborResultLike {
  neighbours: readonly MeshCoreNeighborLike[];
  fetchedAt?: number;
}

export interface BuildMeasuredRfLinkEdgesInput {
  nodes: ReadonlyMap<number, MeshNode>;
  /** Meshtastic NeighborInfo by reporter node id. */
  neighborInfo?: ReadonlyMap<
    number,
    NeighborInfoRecord | { neighbors: MeshNeighbor[]; timestamp?: number }
  >;
  /** MeshCore on-demand neighbor pages by queried node id. */
  meshcoreNeighbors?: ReadonlyMap<number, MeshCoreNeighborResultLike>;
  /** Connected / self node — used for 0-hop SNR edges when NeighborInfo is sparse. */
  selfNodeId?: number | null;
  /** Wall clock for hours filter / MeshCore heardSecondsAgo. */
  nowMs?: number;
  /** Keep edges with lastRxTime within this many hours (null = no filter). */
  maxAgeHours?: number | null;
  maxEdges?: number;
  /** Max neighbor rows inspected (accepted or rejected) before merge (DoS budget). */
  maxEdgeWork?: number;
}

function pairKey(a: number, b: number): string {
  return a < b ? `${a}-${b}` : `${b}-${a}`;
}

function hasGps(nodes: ReadonlyMap<number, MeshNode>, id: number): boolean {
  const node = nodes.get(id);
  return node != null && nodeHasDisplayablePosition(node);
}

/**
 * Meshtastic NeighborInfo `last_rx_time` and many `last_heard` fields are unix seconds;
 * MeshCore fetchedAt / Date.now paths are ms. Normalize to ms for age filters.
 */
export function normalizeRfRxTimeMs(raw: number, nowMs: number = Date.now()): number {
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  // Seconds since epoch are ~1e9; ms are ~1e12. Values below ~3e9 stay seconds through 2065.
  if (raw < 1e11) {
    const asMs = raw * MS_PER_SECOND;
    // Reject absurd future stamps after scaling.
    if (asMs > nowMs + MS_PER_HOUR) return 0;
    return asMs;
  }
  // Reject absurd future millisecond stamps so skewed/spoofed values cannot bypass age filters.
  if (raw > nowMs + MS_PER_HOUR) return 0;
  return raw;
}

function withinAge(
  lastRxTimeMs: number,
  nowMs: number,
  maxAgeHours: number | null | undefined,
): boolean {
  if (maxAgeHours == null || !Number.isFinite(maxAgeHours) || maxAgeHours <= 0) return true;
  if (!Number.isFinite(lastRxTimeMs) || lastRxTimeMs <= 0) return false;
  return nowMs - lastRxTimeMs <= maxAgeHours * MS_PER_HOUR;
}

function pushDirected(
  out: MeasuredRfLinkEdge[],
  fromId: number,
  toId: number,
  snr: number,
  lastRxTimeRaw: number,
  rssi: number | undefined,
  nodes: ReadonlyMap<number, MeshNode>,
  nowMs: number,
  maxAgeHours: number | null | undefined,
): void {
  if (fromId === toId) return;
  if (!hasGps(nodes, fromId) || !hasGps(nodes, toId)) return;
  const lastRxTime = normalizeRfRxTimeMs(lastRxTimeRaw, nowMs);
  if (!withinAge(lastRxTime, nowMs, maxAgeHours)) return;
  out.push({
    fromId,
    toId,
    snr: Number.isFinite(snr) ? snr : 0,
    ...(rssi != null && Number.isFinite(rssi) ? { rssi } : {}),
    lastRxTime,
    directed: true,
    pairKey: pairKey(fromId, toId),
  });
}

/**
 * Collapse A→B and B→A into one edge marked directed=false when both exist.
 * Prefer the fresher lastRxTime and average SNR when both directions exist.
 */
export function mergeDirectedRfEdges(edges: readonly MeasuredRfLinkEdge[]): MeasuredRfLinkEdge[] {
  const byPair = new Map<string, MeasuredRfLinkEdge[]>();
  for (const edge of edges) {
    const list = byPair.get(edge.pairKey) ?? [];
    list.push(edge);
    byPair.set(edge.pairKey, list);
  }
  const merged: MeasuredRfLinkEdge[] = [];
  for (const list of byPair.values()) {
    if (list.length === 1) {
      merged.push(list[0]);
      continue;
    }
    const dirs = new Set(list.map((e) => `${e.fromId}->${e.toId}`));
    const bidirectional = dirs.size >= 2;
    const freshest = [...list].sort((a, b) => b.lastRxTime - a.lastRxTime)[0];
    const avgSnr = list.reduce((sum, e) => sum + e.snr, 0) / list.length;
    const rssiVals = list
      .map((e) => e.rssi)
      .filter((v): v is number => v != null && Number.isFinite(v));
    merged.push({
      fromId: freshest.fromId,
      toId: freshest.toId,
      snr: avgSnr,
      ...(rssiVals.length > 0
        ? { rssi: rssiVals.reduce((a, b) => a + b, 0) / rssiVals.length }
        : {}),
      lastRxTime: freshest.lastRxTime,
      directed: !bidirectional,
      pairKey: freshest.pairKey,
    });
  }
  return merged;
}

export function buildMeasuredRfLinkEdges(
  input: BuildMeasuredRfLinkEdgesInput,
): MeasuredRfLinkEdge[] {
  const nowMs = input.nowMs ?? Date.now();
  const maxAgeHours = input.maxAgeHours ?? null;
  const maxEdges = input.maxEdges ?? MAP_NODE_MARKER_DENSITY_CAP;
  const workBudget = input.maxEdgeWork ?? Math.max(MAX_MEASURED_RF_EDGE_WORK, maxEdges * 2);
  const directed: MeasuredRfLinkEdge[] = [];
  let inspected = 0;

  /** Returns false when the inspected-row work budget is exhausted. */
  const pushBounded = (
    fromId: number,
    toId: number,
    snr: number,
    lastRxTimeRaw: number,
    rssi: number | undefined,
  ): boolean => {
    if (inspected >= workBudget) return false;
    inspected += 1;
    pushDirected(directed, fromId, toId, snr, lastRxTimeRaw, rssi, input.nodes, nowMs, maxAgeHours);
    return inspected < workBudget;
  };

  if (input.neighborInfo) {
    for (const [reporterId, record] of capNeighborInfoReporterMap(input.neighborInfo)) {
      const neighbors = capAndDedupeMeshNeighbors(record.neighbors);
      for (const n of neighbors) {
        const rxTimeRaw = n.lastRxTime > 0 ? n.lastRxTime : (record.timestamp ?? 0);
        if (!pushBounded(reporterId, n.nodeId, n.snr, rxTimeRaw, undefined)) break;
      }
      if (inspected >= workBudget) break;
    }
  }

  if (input.meshcoreNeighbors && inspected < workBudget) {
    for (const [queriedId, result] of input.meshcoreNeighbors) {
      const fetchedAt = result.fetchedAt ?? nowMs;
      const seen = new Set<number>();
      let kept = 0;
      for (const n of result.neighbours) {
        if (inspected >= workBudget) break;
        // Charge every raw row (invalid / duplicate included); do not double-count via pushBounded.
        inspected += 1;
        const toId = n.resolvedNodeId;
        if (toId == null || !Number.isFinite(toId) || toId === 0) continue;
        if (seen.has(toId)) continue;
        seen.add(toId);
        kept += 1;
        if (kept > MAX_MESH_NEIGHBOR_ENTRIES) break;
        const agoSec = n.heardSecondsAgo;
        const lastRxTime =
          agoSec != null && Number.isFinite(agoSec)
            ? fetchedAt - agoSec * MS_PER_SECOND
            : fetchedAt;
        pushDirected(
          directed,
          queriedId,
          toId,
          n.snr,
          lastRxTime,
          undefined,
          input.nodes,
          nowMs,
          maxAgeHours,
        );
      }
      if (inspected >= workBudget) break;
    }
  }

  // MeshCom (and any MQTT) neighbors stored on MeshNode
  if (inspected < workBudget) {
    for (const node of input.nodes.values()) {
      const neighbors = node.neighbors;
      if (!neighbors?.length) continue;
      for (const n of capAndDedupeMeshNeighbors(neighbors)) {
        const rxTimeRaw = n.lastRxTime > 0 ? n.lastRxTime : node.last_heard;
        if (!pushBounded(node.node_id, n.nodeId, n.snr, rxTimeRaw, undefined)) break;
      }
      if (inspected >= workBudget) break;
    }
  }

  // Direct 0-hop stations: self → node using the peer's measured SNR when NeighborInfo is empty.
  const selfId = input.selfNodeId;
  if (inspected < workBudget && selfId != null && selfId > 0 && hasGps(input.nodes, selfId)) {
    for (const node of input.nodes.values()) {
      if (inspected >= workBudget) break;
      if (node.node_id === selfId) continue;
      if (node.hops_away !== 0) continue;
      // MQTT-only peers are not local RF adjacency; keep explicit NeighborInfo reports above.
      if (node.heard_via_mqtt_only) continue;
      if (!Number.isFinite(node.snr)) continue;
      if (!nodeHasDisplayablePosition(node)) continue;
      if (!pushBounded(selfId, node.node_id, node.snr, node.last_heard, node.rssi)) break;
    }
  }

  const merged = mergeDirectedRfEdges(directed);
  if (merged.length <= maxEdges) return merged;
  return [...merged].sort((a, b) => b.lastRxTime - a.lastRxTime).slice(0, maxEdges);
}

export function countUnplottedMapNodes(nodes: ReadonlyMap<number, MeshNode>): number {
  let count = 0;
  for (const node of nodes.values()) {
    if (!nodeHasDisplayablePosition(node)) count += 1;
  }
  return count;
}
