/**
 * SQLite helpers for clearing a single peer's direct-message history on Meshtastic and MeshCore.
 *
 * Scoped to one persisted identity bucket (`identity_id`) and strictly restricted to DM rows so
 * group channels and MeshCore room-server posts are never deleted.
 */
import type { NodeSqliteDB } from './db-compat';
import { MESHCORE_MESSAGE_CHANNEL_SQL } from './meshcoreMessageChannel';
import { mtMcIdentityMatchSqlPositional, offlineIdentityIdForMtMcProtocol } from './mtMcIdentityDb';

const MESHTASTIC_BROADCAST_NODE = 0xffffffff;
const MAX_OWN_NODE_IDS = 16;

function isValidDmNodeId(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value > 0 &&
    value < MESHTASTIC_BROADCAST_NODE
  );
}

/** Validate the peer node id for a per-DM clear IPC call. */
export function parseClearDmPeerNodeId(raw: unknown, channel: string): number {
  if (!isValidDmNodeId(raw)) {
    throw new Error(`${channel}: peerNodeId must be a valid unicast node id`);
  }
  return raw;
}

/** Normalize optional own node ids (deduped, capped) used to narrow DM matching. */
export function parseClearDmOwnNodeIds(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<number>();
  for (const item of raw) {
    if (!isValidDmNodeId(item)) continue;
    seen.add(item);
    if (seen.size >= MAX_OWN_NODE_IDS) break;
  }
  return [...seen];
}

/**
 * Delete saved Meshtastic direct messages with `peerNodeId` in one identity bucket.
 * Broadcast rows (`to_node` null, 0, or 0xffffffff) are never touched.
 */
export function clearMeshtasticDmMessages(
  db: NodeSqliteDB,
  identityId: string,
  peerNodeId: number,
  ownNodeIds: readonly number[],
): { changes: number } {
  const offlineId = offlineIdentityIdForMtMcProtocol('meshtastic');
  const identitySql = mtMcIdentityMatchSqlPositional();
  const dmGuard = 'to_node IS NOT NULL AND to_node > 0 AND to_node != 4294967295';
  const own = ownNodeIds.filter((id) => id !== peerNodeId);

  if (own.length > 0) {
    const marks = own.map(() => '?').join(', ');
    const result = db
      .prepareOnce(
        `DELETE FROM messages WHERE ${identitySql} AND ${dmGuard} ` +
          `AND ((sender_id = ? AND to_node IN (${marks})) OR (to_node = ? AND sender_id IN (${marks})))`,
      )
      .run(identityId, identityId, offlineId, peerNodeId, ...own, peerNodeId, ...own);
    return { changes: Number(result.changes) };
  }

  const result = db
    .prepareOnce(
      `DELETE FROM messages WHERE ${identitySql} AND ${dmGuard} AND (sender_id = ? OR to_node = ?)`,
    )
    .run(identityId, identityId, offlineId, peerNodeId, peerNodeId);
  return { changes: Number(result.changes) };
}

/**
 * Delete saved MeshCore direct messages with `peerNodeId` in one identity bucket.
 * Group-channel rows (`channel_idx >= 0` with broadcast/unset `to_node`) and room-server posts
 * (`room_server_id IS NOT NULL` or `channel_idx = -2`) are never touched.
 */
export function clearMeshcoreDmMessages(
  db: NodeSqliteDB,
  identityId: string,
  peerNodeId: number,
  ownNodeIds: readonly number[],
): { changes: number } {
  const offlineId = offlineIdentityIdForMtMcProtocol('meshcore');
  const identitySql = mtMcIdentityMatchSqlPositional();
  const dmGuard = `room_server_id IS NULL AND (${MESHCORE_MESSAGE_CHANNEL_SQL} = -1 OR channel_idx = -1)`;
  const own = ownNodeIds.filter((id) => id !== peerNodeId);

  if (own.length > 0) {
    const marks = own.map(() => '?').join(', ');
    const result = db
      .prepareOnce(
        `DELETE FROM meshcore_messages WHERE ${identitySql} AND ${dmGuard} ` +
          `AND ((sender_id = ? AND (to_node IN (${marks}) OR (channel_idx = -1 AND (to_node IS NULL OR to_node = 0)))) ` +
          `OR (to_node = ? AND sender_id IN (${marks})))`,
      )
      .run(identityId, identityId, offlineId, peerNodeId, ...own, peerNodeId, ...own);
    return { changes: Number(result.changes) };
  }

  const result = db
    .prepareOnce(
      `DELETE FROM meshcore_messages WHERE ${identitySql} AND ${dmGuard} AND (sender_id = ? OR to_node = ?)`,
    )
    .run(identityId, identityId, offlineId, peerNodeId, peerNodeId);
  return { changes: Number(result.changes) };
}
