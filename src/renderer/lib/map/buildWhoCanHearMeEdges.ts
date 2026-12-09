/**
 * Overview "Who can hear me" edges: peers that list the local radio as a neighbour.
 * Display-only invert of measured RF / MeshCore neighbour pages — no RF TX probe.
 */

import { nodeHasDisplayablePosition } from '@/renderer/lib/coordUtils';
import {
  type BuildMeasuredRfLinkEdgesInput,
  type MeasuredRfLinkEdge,
  mergeDirectedRfEdges,
  normalizeRfRxTimeMs,
} from '@/renderer/lib/map/buildMeasuredRfLinkEdges';
import { MAP_NODE_MARKER_DENSITY_CAP } from '@/renderer/lib/map/mapNodeMarkerDensityCap';
import {
  capAndDedupeMeshNeighbors,
  capNeighborInfoReporterMap,
  MAX_MEASURED_RF_EDGE_WORK,
  MAX_MESH_NEIGHBOR_ENTRIES,
} from '@/renderer/lib/meshNeighborLimits';
import type { MeshNode } from '@/renderer/lib/types';
import { MS_PER_HOUR, MS_PER_SECOND } from '@/shared/timeConstants';

function pairKey(a: number, b: number): string {
  return a < b ? `${a}-${b}` : `${b}-${a}`;
}

function hasGps(nodes: ReadonlyMap<number, MeshNode>, id: number): boolean {
  const node = nodes.get(id);
  return node != null && nodeHasDisplayablePosition(node);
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

function pushPeerHeardSelf(
  out: MeasuredRfLinkEdge[],
  peerId: number,
  selfId: number,
  snr: number,
  lastRxTimeRaw: number,
  nodes: ReadonlyMap<number, MeshNode>,
  nowMs: number,
  maxAgeHours: number | null | undefined,
): void {
  if (peerId === selfId) return;
  if (!hasGps(nodes, peerId) || !hasGps(nodes, selfId)) return;
  const lastRxTime = normalizeRfRxTimeMs(lastRxTimeRaw, nowMs);
  if (!withinAge(lastRxTime, nowMs, maxAgeHours)) return;
  out.push({
    fromId: peerId,
    toId: selfId,
    snr: Number.isFinite(snr) ? snr : 0,
    lastRxTime,
    directed: true,
    pairKey: pairKey(peerId, selfId),
  });
}

export type BuildWhoCanHearMeEdgesInput = BuildMeasuredRfLinkEdgesInput;

/**
 * Edges peer → self where NeighborInfo / MeshCore neighbours / MeshCom mheard list self.
 * Also includes 0-hop peers (local radio heard them directly) as weak peer↔self evidence.
 */
export function buildWhoCanHearMeEdges(input: BuildWhoCanHearMeEdgesInput): MeasuredRfLinkEdge[] {
  const selfId = input.selfNodeId;
  if (selfId == null || selfId <= 0 || !hasGps(input.nodes, selfId)) return [];

  const nowMs = input.nowMs ?? Date.now();
  const maxAgeHours = input.maxAgeHours ?? null;
  const maxEdges = input.maxEdges ?? MAP_NODE_MARKER_DENSITY_CAP;
  const workBudget = input.maxEdgeWork ?? Math.max(MAX_MEASURED_RF_EDGE_WORK, maxEdges * 2);
  const directed: MeasuredRfLinkEdge[] = [];
  let inspected = 0;

  if (input.neighborInfo) {
    for (const [reporterId, record] of capNeighborInfoReporterMap(input.neighborInfo)) {
      if (inspected >= workBudget) break;
      for (const n of capAndDedupeMeshNeighbors(record.neighbors)) {
        if (inspected >= workBudget) break;
        inspected += 1;
        if (n.nodeId !== selfId) continue;
        const rxTimeRaw = n.lastRxTime > 0 ? n.lastRxTime : (record.timestamp ?? 0);
        pushPeerHeardSelf(
          directed,
          reporterId,
          selfId,
          n.snr,
          rxTimeRaw,
          input.nodes,
          nowMs,
          maxAgeHours,
        );
        break;
      }
    }
  }

  if (input.meshcoreNeighbors && inspected < workBudget) {
    for (const [queriedId, result] of input.meshcoreNeighbors) {
      if (inspected >= workBudget) break;
      let scanned = 0;
      for (const n of result.neighbours) {
        scanned += 1;
        if (scanned > MAX_MESH_NEIGHBOR_ENTRIES) break;
        if (inspected >= workBudget) break;
        inspected += 1;
        if (n.resolvedNodeId !== selfId) continue;
        const fetchedAt = result.fetchedAt ?? nowMs;
        const agoSec = n.heardSecondsAgo;
        const lastRxTime =
          agoSec != null && Number.isFinite(agoSec)
            ? fetchedAt - agoSec * MS_PER_SECOND
            : fetchedAt;
        pushPeerHeardSelf(
          directed,
          queriedId,
          selfId,
          n.snr,
          lastRxTime,
          input.nodes,
          nowMs,
          maxAgeHours,
        );
        break;
      }
    }
  }

  if (inspected < workBudget) {
    for (const node of input.nodes.values()) {
      if (inspected >= workBudget) break;
      const neighbors = node.neighbors;
      if (!neighbors?.length) continue;
      for (const n of capAndDedupeMeshNeighbors(neighbors)) {
        if (inspected >= workBudget) break;
        inspected += 1;
        if (n.nodeId !== selfId) continue;
        const rxTimeRaw = n.lastRxTime > 0 ? n.lastRxTime : node.last_heard;
        pushPeerHeardSelf(
          directed,
          node.node_id,
          selfId,
          n.snr,
          rxTimeRaw,
          input.nodes,
          nowMs,
          maxAgeHours,
        );
        break;
      }
    }
  }

  // Do not infer "peer can hear me" from local 0-hop RX — that only proves we heard them.
  // Who-can-hear-me requires peer-reported NeighborInfo / MeshCore / MeshCom evidence above.

  const merged = mergeDirectedRfEdges(directed);
  if (merged.length <= maxEdges) return merged;
  return [...merged].sort((a, b) => b.lastRxTime - a.lastRxTime).slice(0, maxEdges);
}
