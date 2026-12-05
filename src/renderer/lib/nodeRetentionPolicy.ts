import { MS_PER_DAY } from '@/shared/timeConstants';

import type { NodeRecord } from '../stores/nodeStore';
import { lastHeardToUnixSeconds, normalizeLastHeardMs } from './nodeStatus';
import { MAX_MESH_ENTITY_CAP } from './sessionMemoryCaps';

export type NodeRetentionClass = 'protected' | 'recent' | 'evictable';

/** Nodes heard within this window (after normalize) count as `recent` for working-set trim. */
export const DEFAULT_RECENT_NODE_LAST_HEARD_MS = 7 * MS_PER_DAY;

export interface NodeRetentionContext {
  selfNodeId?: number | null;
  selectedNodeId?: number | null;
  maxNodes?: number;
  recentLastHeardMs?: number;
  nowMs?: number;
}

export function isProtectedNodeRecord(
  record: NodeRecord,
  ctx: Pick<NodeRetentionContext, 'selfNodeId' | 'selectedNodeId'>,
): boolean {
  const nodeId = record.nodeId >>> 0;
  if (ctx.selfNodeId != null && nodeId === ctx.selfNodeId >>> 0) return true;
  if (ctx.selectedNodeId != null && nodeId === ctx.selectedNodeId >>> 0) return true;
  if (record.favorited) return true;
  return false;
}

export function classifyNodeRetention(
  record: NodeRecord,
  ctx: NodeRetentionContext,
): NodeRetentionClass {
  if (isProtectedNodeRecord(record, ctx)) return 'protected';
  const nowMs = ctx.nowMs ?? Date.now();
  const recentMs = ctx.recentLastHeardMs ?? DEFAULT_RECENT_NODE_LAST_HEARD_MS;
  const lastHeardMs = normalizeLastHeardMs(record.lastHeardAt ?? 0);
  if (lastHeardMs > 0 && nowMs - lastHeardMs <= recentMs) return 'recent';
  return 'evictable';
}

function compareNodeRecordsForRetentionTrim(a: NodeRecord, b: NodeRecord): number {
  const aSec = lastHeardToUnixSeconds(a.lastHeardAt ?? 0);
  const bSec = lastHeardToUnixSeconds(b.lastHeardAt ?? 0);
  if (aSec !== bSec) return aSec - bSec;
  return (a.nodeId >>> 0) - (b.nodeId >>> 0);
}

/**
 * Trim an identity node bucket to `maxNodes` without touching SQLite.
 * Drops `evictable` rows first, then oldest `recent` rows; `protected` rows are always kept.
 */
export function trimNodeStoreWorkingSet(
  byId: Record<number, NodeRecord>,
  ctx: NodeRetentionContext = {},
): Record<number, NodeRecord> {
  const maxNodes = ctx.maxNodes ?? MAX_MESH_ENTITY_CAP;
  const values = Object.values(byId);
  if (values.length <= maxNodes) return byId;

  const trimCtx: NodeRetentionContext = { ...ctx, maxNodes };
  const protectedRows: NodeRecord[] = [];
  const recentRows: NodeRecord[] = [];
  const evictableRows: NodeRecord[] = [];
  for (const record of values) {
    const kind = classifyNodeRetention(record, trimCtx);
    if (kind === 'protected') protectedRows.push(record);
    else if (kind === 'recent') recentRows.push(record);
    else evictableRows.push(record);
  }

  if (protectedRows.length >= maxNodes) {
    const next: Record<number, NodeRecord> = {};
    for (const record of protectedRows) next[record.nodeId] = record;
    return next;
  }

  const budget = maxNodes - protectedRows.length;
  const keptRecent = recentRows
    .sort((a, b) => compareNodeRecordsForRetentionTrim(b, a))
    .slice(0, budget);
  const recentSlotsLeft = Math.max(0, budget - keptRecent.length);
  const keptEvictable =
    recentSlotsLeft > 0
      ? evictableRows
          .sort((a, b) => compareNodeRecordsForRetentionTrim(b, a))
          .slice(0, recentSlotsLeft)
      : [];

  const next: Record<number, NodeRecord> = {};
  for (const record of [...protectedRows, ...keptRecent, ...keptEvictable]) {
    next[record.nodeId] = record;
  }
  return next;
}
