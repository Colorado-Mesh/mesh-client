/**
 * Build measured RF neighbor edges for Overview map polylines.
 * Inspiration only from Live Mesh Map World / Meshpoint Topology Links — no upstream code.
 */

import { nodeHasDisplayablePosition } from '@/renderer/lib/coordUtils';
import { MAP_NODE_MARKER_DENSITY_CAP } from '@/renderer/lib/map/mapNodeMarkerDensityCap';
import type { MeshNeighbor, MeshNode, NeighborInfoRecord } from '@/renderer/lib/types';
import { MS_PER_HOUR } from '@/shared/timeConstants';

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
  /** Wall clock for hours filter / MeshCore heardSecondsAgo. */
  nowMs?: number;
  /** Keep edges with lastRxTime within this many hours (null = no filter). */
  maxAgeHours?: number | null;
  maxEdges?: number;
}

function pairKey(a: number, b: number): string {
  return a < b ? `${a}-${b}` : `${b}-${a}`;
}

function hasGps(nodes: ReadonlyMap<number, MeshNode>, id: number): boolean {
  const node = nodes.get(id);
  return node != null && nodeHasDisplayablePosition(node);
}

function withinAge(
  lastRxTime: number,
  nowMs: number,
  maxAgeHours: number | null | undefined,
): boolean {
  if (maxAgeHours == null || !Number.isFinite(maxAgeHours) || maxAgeHours <= 0) return true;
  if (!Number.isFinite(lastRxTime) || lastRxTime <= 0) return false;
  return nowMs - lastRxTime <= maxAgeHours * MS_PER_HOUR;
}

function pushDirected(
  out: MeasuredRfLinkEdge[],
  fromId: number,
  toId: number,
  snr: number,
  lastRxTime: number,
  rssi: number | undefined,
  nodes: ReadonlyMap<number, MeshNode>,
  nowMs: number,
  maxAgeHours: number | null | undefined,
): void {
  if (fromId === toId) return;
  if (!hasGps(nodes, fromId) || !hasGps(nodes, toId)) return;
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
  const directed: MeasuredRfLinkEdge[] = [];

  if (input.neighborInfo) {
    for (const [reporterId, record] of input.neighborInfo) {
      const neighbors = record.neighbors;
      for (const n of neighbors) {
        pushDirected(
          directed,
          reporterId,
          n.nodeId,
          n.snr,
          n.lastRxTime,
          undefined,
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
        const toId = n.resolvedNodeId;
        if (toId == null || !Number.isFinite(toId)) continue;
        const agoSec = n.heardSecondsAgo;
        const lastRxTime =
          agoSec != null && Number.isFinite(agoSec) ? fetchedAt - agoSec * 1000 : fetchedAt;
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
    }
  }

  // MeshCom (and any MQTT) neighbors stored on MeshNode
  for (const node of input.nodes.values()) {
    const neighbors = node.neighbors;
    if (!neighbors?.length) continue;
    for (const n of neighbors) {
      pushDirected(
        directed,
        node.node_id,
        n.nodeId,
        n.snr,
        n.lastRxTime,
        undefined,
        input.nodes,
        nowMs,
        maxAgeHours,
      );
    }
    // Direct 0-hop stations: treat self→node with node.snr when hops_away === 0 and no neighbor list edge yet
    if (
      node.hops_away === 0 &&
      Number.isFinite(node.snr) &&
      nodeHasDisplayablePosition(node) &&
      !neighbors.some((n) => n.nodeId === node.node_id)
    ) {
      // Skip self; only useful when we know a home/self id — callers can add via neighborInfo.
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
