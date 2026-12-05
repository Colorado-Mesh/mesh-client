/**
 * Lazy hydrate a single node into the identity store after a staged-hydrate miss.
 * Never replaces the bucket — upsert only. SQLite remains the authority.
 */

import { type NodeRecord, upsertNodeRecord, useNodeStore } from '../stores/nodeStore';
import { errLikeToLogString } from './errLikeToLogString';
import { buildMeshtasticNodeMapFromDbRows } from './meshtasticDbCacheHydration';
import { meshNodeToNodeRecord } from './storeRecordAdapters';
import type { IdentityId } from './types';

function readNode(identityId: IdentityId, nodeId: number): NodeRecord | undefined {
  const bucket = useNodeStore.getState().nodes[identityId] as
    Record<number, NodeRecord> | undefined;
  return bucket?.[nodeId];
}

export async function ensureNodeRecordFromDb(
  identityId: IdentityId,
  nodeId: number,
): Promise<NodeRecord | null> {
  const existing = readNode(identityId, nodeId);
  if (existing) return existing;

  const getById = window.electronAPI.db.getNodeById;
  if (typeof getById !== 'function') return null;

  try {
    const row = await getById(nodeId);
    if (!row) return null;
    const map = buildMeshtasticNodeMapFromDbRows([row]);
    const meshNode = map.get(nodeId);
    if (!meshNode) return null;
    const record = meshNodeToNodeRecord(meshNode);
    upsertNodeRecord(identityId, record);
    return readNode(identityId, nodeId) ?? record;
  } catch (e: unknown) {
    console.debug('[ensureNodeRecordFromDb] getNodeById failed ' + errLikeToLogString(e));
    return null;
  }
}
