/**
 * Synchronous, identity-scoped reads of the canonical Zustand stores.
 *
 * `PacketRouter` / ingest write every decoded packet into `nodeStore` /
 * `messageStore`. Runtime send, dedup, and RPC paths read through these helpers
 * so there is a single ingress destination (no hook-local node/message mirrors).
 *
 * Failure point: none — a missing identity or bucket yields an empty result and
 * callers fall back to their own defaults.
 */
import { useMessageStore } from '../stores/messageStore';
import { useNodeStore } from '../stores/nodeStore';
import { peekPendingNodeRecord, pendingNodeRecordMergeFields } from './ingest/coalescedNodeWrites';
import {
  messageRecordsToChatMessages,
  nodeRecordBucketToMeshNodeMap,
  nodeRecordToMeshNode,
  nodeRecordToMeshNodeCached,
} from './storeRecordAdapters';
import type { ChatMessage, MeshNode } from './types';

const EMPTY_NODES: ReadonlyMap<number, MeshNode> = new Map();
const EMPTY_MESSAGES: readonly ChatMessage[] = [];

/**
 * Full node map for an identity. `nodeRecordBucketToMeshNodeMap` memoizes by bucket WeakMap,
 * so repeated calls on unchanged store state reuse the previous map in O(1).
 */
export function getIdentityNodeMap(identityId: string | null | undefined): Map<number, MeshNode> {
  if (!identityId) return new Map(EMPTY_NODES);
  const byId = useNodeStore.getState().nodes[identityId];
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Runtime guard protects external or callback-mutated state.
  if (!byId) return new Map(EMPTY_NODES);
  return nodeRecordBucketToMeshNodeMap(byId);
}

/**
 * Single node lookup — avoids converting the whole bucket on hot packet paths.
 * Pending coalesced writes are visible before flush (see coalescedNodeWrites).
 */
export function getIdentityNode(
  identityId: string | null | undefined,
  nodeId: number,
): MeshNode | undefined {
  if (!identityId || !nodeId) return undefined;
  const pending = peekPendingNodeRecord(identityId, nodeId);
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Identity bucket may be absent at runtime.
  const record = useNodeStore.getState().nodes[identityId]?.[nodeId];
  if (pending) {
    // Pending is a full snapshot that may omit session-only fields (noiseFloor) written
    // directly via updateTelemetry; merge pending keys onto the live store row.
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- bucket/node may be absent at runtime
    if (record) {
      return nodeRecordToMeshNode({ ...record, ...pendingNodeRecordMergeFields(pending), nodeId });
    }
    return nodeRecordToMeshNodeCached(pending);
  }
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Runtime guard protects external or callback-mutated state.
  return record ? nodeRecordToMeshNodeCached(record) : undefined;
}

/** Chat rows for an identity, in the shape UI and dedup helpers expect. */
export function getIdentityChatMessages(identityId: string | null | undefined): ChatMessage[] {
  if (!identityId) return [...EMPTY_MESSAGES];
  const byId = useMessageStore.getState().messages[identityId];
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Runtime guard protects external or callback-mutated state.
  if (!byId) return [...EMPTY_MESSAGES];
  return messageRecordsToChatMessages(Object.values(byId));
}
