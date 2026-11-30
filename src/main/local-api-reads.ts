/**
 * SQLite reads behind the Local API `/nodes` and `/messages` routes, scoped to the identity the
 * renderer reports as focused. Each query copies the WHERE shape of the protocol's own `db:get*`
 * IPC reader, so the API returns what that tab shows. Rows are newest first.
 */
import { maxQueryableChatReceiptMs, SQL_CHAT_RECEIPT_ORDER_MS } from '../shared/chatReceiptDbOrder';
import type { LocalApiFocus } from '../shared/hobbyistGapsContracts';
import { isMeshProtocol } from '../shared/meshProtocol';
import {
  OFFLINE_MESHCOM_IDENTITY_ID,
  OFFLINE_MESHCORE_IDENTITY_ID,
  OFFLINE_MESHTASTIC_IDENTITY_ID,
} from '../shared/offlineProtocolIdentityIds';
import type { NodeSqliteDB } from './db-compat';
import { clampMtMcIdentityId, mtMcIdentityMatchSql } from './mtMcIdentityDb';

/** Validate a renderer focus report; anything malformed clears the focus. */
export function parseLocalApiFocus(raw: unknown): LocalApiFocus | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.protocol !== 'string' || !isMeshProtocol(o.protocol)) return null;
  const identityId = clampMtMcIdentityId(o.identityId);
  if (!identityId) return null;
  return { identityId, protocol: o.protocol };
}

/**
 * MeshCom rows are always stored under the offline slot, whatever the session identity is
 * (see `meshcomPersistIdentityId` in the renderer).
 */
function meshcomPersistIdentityId(): string {
  return OFFLINE_MESHCOM_IDENTITY_ID;
}

/**
 * Nodes or contacts for the focused identity. The Meshtastic `nodes` and Reticulum
 * `reticulum_destinations` tables have no identity column, so those two return every row
 * (all Meshtastic identities, or all Reticulum identities).
 */
export function readLocalApiNodes(db: NodeSqliteDB, focus: LocalApiFocus | null): unknown[] {
  if (!focus) return [];
  switch (focus.protocol) {
    case 'meshtastic':
      return db.prepareOnce('SELECT * FROM nodes ORDER BY last_heard DESC').all();
    case 'meshcore':
      return db
        .prepareOnce(
          `SELECT * FROM meshcore_contacts WHERE ${mtMcIdentityMatchSql()} ORDER BY last_advert DESC`,
        )
        .all({ identity_id: focus.identityId, offline_identity_id: OFFLINE_MESHCORE_IDENTITY_ID });
    case 'meshcom':
      return db
        .prepareOnce(
          'SELECT * FROM meshcom_contacts WHERE identity_id = ? ORDER BY last_heard DESC',
        )
        .all(meshcomPersistIdentityId());
    case 'reticulum':
      return db.prepareOnce('SELECT * FROM reticulum_destinations ORDER BY last_heard DESC').all();
  }
}

/** Chat rows for the focused identity, newest first, at most `limit`. */
export function readLocalApiMessages(
  db: NodeSqliteDB,
  focus: LocalApiFocus | null,
  limit: number,
): unknown[] {
  if (!focus) return [];
  switch (focus.protocol) {
    case 'meshtastic':
      return db
        .prepareOnce(
          `SELECT * FROM messages WHERE ${mtMcIdentityMatchSql()} ORDER BY COALESCE(received_at, timestamp) DESC, id DESC LIMIT @limit`,
        )
        .all({
          identity_id: focus.identityId,
          offline_identity_id: OFFLINE_MESHTASTIC_IDENTITY_ID,
          limit,
        });
    case 'meshcore':
      return db
        .prepareOnce(
          `SELECT * FROM meshcore_messages WHERE ${mtMcIdentityMatchSql()} ORDER BY ${SQL_CHAT_RECEIPT_ORDER_MS} DESC, id DESC LIMIT @limit`,
        )
        .all({
          identity_id: focus.identityId,
          offline_identity_id: OFFLINE_MESHCORE_IDENTITY_ID,
          max_receipt: maxQueryableChatReceiptMs(),
          limit,
        });
    case 'meshcom':
      return db
        .prepareOnce(
          'SELECT * FROM meshcom_messages WHERE identity_id = ? ORDER BY timestamp DESC, id DESC LIMIT ?',
        )
        .all(meshcomPersistIdentityId(), limit);
    case 'reticulum':
      return db
        .prepareOnce(
          'SELECT * FROM reticulum_messages WHERE identity_id = ? ORDER BY COALESCE(received_at, timestamp) DESC, id DESC LIMIT ?',
        )
        .all(focus.identityId, limit);
  }
}
