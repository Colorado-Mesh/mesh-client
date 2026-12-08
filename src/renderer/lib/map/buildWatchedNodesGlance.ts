/**
 * Overview "MY NODES" glance: watched-set status + session packets since local midnight.
 * Quiet/return notifications remain in useNodeStatusNotifier — this is display-only.
 */

import { getNodeStatus, type NodeStatus } from '@/renderer/lib/nodeStatus';
import type { MeshNode } from '@/renderer/lib/types';

export type WatchedGlanceStatus = 'online' | 'quiet' | 'offline';

export interface WatchedNodesGlanceRow {
  nodeId: number;
  name: string;
  lastHeardMs: number;
  status: WatchedGlanceStatus;
  packetsToday: number;
}

export interface WatchedPacketObservation {
  nodeId: number;
  ts: number;
}

export interface BuildWatchedNodesGlanceInput {
  watchedNodeIds: ReadonlySet<number>;
  nodes: ReadonlyMap<number, MeshNode>;
  /** Session packet/observation rows with origin node + receive time. */
  observations?: readonly WatchedPacketObservation[];
  nowMs?: number;
  staleThresholdMs?: number;
  offlineThresholdMs?: number;
}

function localMidnightMs(nowMs: number): number {
  const d = new Date(nowMs);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function toGlanceStatus(status: NodeStatus): WatchedGlanceStatus {
  if (status === 'online') return 'online';
  if (status === 'stale') return 'quiet';
  return 'offline';
}

function displayName(node: MeshNode | undefined, nodeId: number): string {
  if (!node) return `#${nodeId}`;
  const long = node.long_name.trim();
  if (long) return long;
  const short = node.short_name.trim();
  if (short) return short;
  return `#${nodeId}`;
}

/** Count session observations for a node since local midnight (incomplete after app restart). */
export function countPacketsToday(
  observations: readonly WatchedPacketObservation[],
  nodeId: number,
  nowMs: number,
): number {
  const midnight = localMidnightMs(nowMs);
  let count = 0;
  for (const row of observations) {
    if (row.nodeId !== nodeId) continue;
    if (row.ts < midnight || row.ts > nowMs) continue;
    count += 1;
  }
  return count;
}

export function buildWatchedNodesGlance(
  input: BuildWatchedNodesGlanceInput,
): WatchedNodesGlanceRow[] {
  const nowMs = input.nowMs ?? Date.now();
  const observations = input.observations ?? [];
  const rows: WatchedNodesGlanceRow[] = [];
  for (const nodeId of input.watchedNodeIds) {
    const node = input.nodes.get(nodeId);
    const lastHeardMs = node?.last_heard ?? 0;
    const status = toGlanceStatus(
      getNodeStatus(lastHeardMs, input.staleThresholdMs, input.offlineThresholdMs, nowMs),
    );
    rows.push({
      nodeId,
      name: displayName(node, nodeId),
      lastHeardMs,
      status,
      packetsToday: countPacketsToday(observations, nodeId, nowMs),
    });
  }
  rows.sort((a, b) => {
    if (a.status !== b.status) {
      const order = { online: 0, quiet: 1, offline: 2 } as const;
      return order[a.status] - order[b.status];
    }
    return a.name.localeCompare(b.name);
  });
  return rows;
}
