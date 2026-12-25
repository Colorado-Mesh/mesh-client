import { useMemo, useRef } from 'react';

import { nodeRecordBucketToMeshNodeMap } from '../lib/storeRecordAdapters';
import type { IdentityId, MeshNode } from '../lib/types';
import type { NodeRecord } from '../stores/nodeStore';
import { useNodeStore } from '../stores/nodeStore';

export interface IdentityNodeStoreViews {
  /**
   * Stable ref whose `current` always points at the latest immutable node bucket.
   * Closures capture the ref, not the bucket value, so historical App render
   * contexts cannot pin old node buckets.
   */
  latestBucketRef: { current: Record<number, NodeRecord> | undefined };
  /** Memoized MeshNode map for the latest bucket (cached per bucket by WeakMap). */
  uiNodes: Map<number, MeshNode>;
}

/** Subscribe to one identity's node bucket without exposing the raw bucket to App's render scope. */
export function useIdentityNodeViews(
  identityId: IdentityId | null | undefined,
): IdentityNodeStoreViews {
  const byId = useNodeStore((s) => (identityId ? s.nodes[identityId] : undefined));
  const latestBucketRef = useRef(byId);
  // eslint-disable-next-line react-hooks/refs -- latest-ref pattern: closures capture this stable ref, not the bucket
  latestBucketRef.current = byId;
  const uiNodes = useMemo(() => nodeRecordBucketToMeshNodeMap(byId), [byId]);
  return { latestBucketRef, uiNodes };
}

const EMPTY_FAVORITE_NODE_IDS: ReadonlySet<number> = new Set();

export function favoriteNodeIdsFromBucket(
  nodes: Record<number, NodeRecord> | undefined,
): ReadonlySet<number> {
  if (!nodes) return EMPTY_FAVORITE_NODE_IDS;
  const ids = new Set<number>();
  for (const node of Object.values(nodes)) {
    if (node.favorited === true) ids.add(node.nodeId);
  }
  return ids;
}

/**
 * Derive favorite node ids inside a dedicated hook so App's memoized closures
 * never capture the raw node bucket.
 */
export function useFavoriteNodeIds(identityId: IdentityId | null | undefined): ReadonlySet<number> {
  const byId = useNodeStore((s) => (identityId ? s.nodes[identityId] : undefined));
  return useMemo(() => favoriteNodeIdsFromBucket(byId), [byId]);
}
