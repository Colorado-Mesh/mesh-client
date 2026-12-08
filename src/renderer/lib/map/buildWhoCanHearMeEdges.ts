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
  const directed: MeasuredRfLinkEdge[] = [];

  if (input.neighborInfo) {
    for (const [reporterId, record] of input.neighborInfo) {
      for (const n of record.neighbors) {
        if (n.nodeId !== selfId) continue;
        pushPeerHeardSelf(
          directed,
          reporterId,
          selfId,
          n.snr,
          n.lastRxTime,
          input.nodes,
          nowMs,
          maxAgeHours,
        );
      }
    }
  }

  if (input.meshcoreNeighbors) {
    for (const [queriedId, result] of input.meshcoreNeighbors) {
      const fetchedAt = result.fetchedAt ?? nowMs;
      for (const n of result.neighbours) {
        if (n.resolvedNodeId !== selfId) continue;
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
      }
    }
  }

  for (const node of input.nodes.values()) {
    const neighbors = node.neighbors;
    if (!neighbors?.length) continue;
    for (const n of neighbors) {
      if (n.nodeId !== selfId) continue;
      pushPeerHeardSelf(
        directed,
        node.node_id,
        selfId,
        n.snr,
        n.lastRxTime,
        input.nodes,
        nowMs,
        maxAgeHours,
      );
    }
  }

  // 0-hop stations the local radio heard: peer is adjacent; treat as hearability toward self.
  for (const node of input.nodes.values()) {
    if (node.node_id === selfId) continue;
    if (node.hops_away !== 0) continue;
    if (node.heard_via_mqtt_only) continue;
    if (!Number.isFinite(node.snr)) continue;
    if (!nodeHasDisplayablePosition(node)) continue;
    pushPeerHeardSelf(
      directed,
      node.node_id,
      selfId,
      node.snr,
      node.last_heard,
      input.nodes,
      nowMs,
      maxAgeHours,
    );
  }

  const merged = mergeDirectedRfEdges(directed);
  if (merged.length <= maxEdges) return merged;
  return [...merged].sort((a, b) => b.lastRxTime - a.lastRxTime).slice(0, maxEdges);
}
