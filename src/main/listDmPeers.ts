import type { DmPeerRow } from '../shared/electron-api.types';
import { MESHTASTIC_BROADCAST_NODE_NUM } from '../shared/nodeNameUtils';
import type { NodeSqliteDB } from './db-compat';
import {
  clampMtMcIdentityId,
  mtMcIdentityMatchSqlPositional,
  offlineIdentityIdForMtMcProtocol,
} from './mtMcIdentityDb';

export type { DmPeerRow };

const DEFAULT_LIMIT = 2000;
const MAX_LIMIT = 5000;

export function clampDmPeerLimit(limit: unknown): number {
  if (typeof limit !== 'number' || !Number.isFinite(limit)) return DEFAULT_LIMIT;
  return Math.min(Math.max(1, Math.floor(limit)), MAX_LIMIT);
}

/**
 * Distinct Meshtastic DM peers for `ownNodeId` (sender or recipient of a directed message),
 * newest arrival first. `last_message_at` is the latest arrival time, or the stamp for rows saved
 * before arrival times were kept. Broadcast `to_node` and `to_node = 0` are excluded.
 * When `identityId` is provided, scopes rows to that profile (including legacy `''` for Home).
 */
export function listMeshtasticDmPeersFromDb(
  db: NodeSqliteDB,
  ownNodeId: number,
  limit: unknown = DEFAULT_LIMIT,
  identityId?: unknown,
): DmPeerRow[] {
  const own = ownNodeId >>> 0;
  const safeLimit = clampDmPeerLimit(limit);
  const broadcast = MESHTASTIC_BROADCAST_NODE_NUM >>> 0;
  const identity = clampMtMcIdentityId(identityId);
  const identityClause = identity ? `AND ${mtMcIdentityMatchSqlPositional()}` : '';
  const identityBinds: unknown[] = identity
    ? [identity, identity, offlineIdentityIdForMtMcProtocol('meshtastic')]
    : [];
  const rows = db
    .prepare(
      `SELECT peer_id AS node_id, MAX(at) AS last_message_at
       FROM (
         SELECT
           CASE
             WHEN sender_id = ? THEN to_node
             ELSE sender_id
           END AS peer_id,
           COALESCE(received_at, timestamp) AS at
         FROM messages
         WHERE to_node IS NOT NULL
           AND to_node != 0
           AND to_node != ?
           ${identityClause}
           AND (sender_id = ? OR to_node = ?)
       )
       WHERE peer_id IS NOT NULL
         AND peer_id != 0
         AND peer_id != ?
         AND peer_id != ?
       GROUP BY peer_id
       ORDER BY last_message_at DESC
       LIMIT ?`,
    )
    .all<{
      node_id: number;
      last_message_at: number;
    }>(own, broadcast, ...identityBinds, own, own, own, broadcast, safeLimit);
  return rows.map((r) => ({
    node_id: r.node_id >>> 0,
    last_message_at: r.last_message_at || 0,
  }));
}

/**
 * Distinct MeshCore DM peers (`channel_idx = -1`) for `ownNodeId`, newest arrival first (as for
 * Meshtastic above). Room-server posts (`channel_idx = -2`) are not included.
 * When `identityId` is provided, scopes rows (including `to_node IS NULL` inbound DMs) to that
 * profile (and legacy `''` for Home).
 */
export function listMeshcoreDmPeersFromDb(
  db: NodeSqliteDB,
  ownNodeId: number,
  limit: unknown = DEFAULT_LIMIT,
  identityId?: unknown,
): DmPeerRow[] {
  const own = ownNodeId >>> 0;
  const safeLimit = clampDmPeerLimit(limit);
  const identity = clampMtMcIdentityId(identityId);
  const identityClause = identity ? `AND ${mtMcIdentityMatchSqlPositional()}` : '';
  const identityBinds: unknown[] = identity
    ? [identity, identity, offlineIdentityIdForMtMcProtocol('meshcore')]
    : [];
  const rows = db
    .prepare(
      `SELECT peer_id AS node_id, MAX(at) AS last_message_at
       FROM (
         SELECT
           CASE
             WHEN sender_id = ? AND to_node IS NOT NULL AND to_node != ? THEN to_node
             WHEN to_node = ? AND sender_id IS NOT NULL AND sender_id != ? THEN sender_id
             WHEN to_node IS NULL AND sender_id IS NOT NULL AND sender_id != ? THEN sender_id
             ELSE NULL
           END AS peer_id,
           COALESCE(received_at, timestamp) AS at
         FROM meshcore_messages
         WHERE channel_idx = -1
           ${identityClause}
           AND (sender_id = ? OR to_node = ? OR (to_node IS NULL AND sender_id IS NOT NULL))
       )
       WHERE peer_id IS NOT NULL
         AND peer_id != ?
       GROUP BY peer_id
       ORDER BY last_message_at DESC
       LIMIT ?`,
    )
    .all<{
      node_id: number;
      last_message_at: number;
    }>(own, own, own, own, own, ...identityBinds, own, own, own, safeLimit);
  return rows.map((r) => ({
    node_id: r.node_id >>> 0,
    last_message_at: r.last_message_at || 0,
  }));
}
