/**
 * SQLite reads behind the Local API `/nodes` and `/messages` routes, scoped to the identity the
 * renderer reports as focused. Each query copies the WHERE shape of the protocol's own `db:get*`
 * IPC reader, so the API returns what that tab shows. Rows are newest first.
 */
import { maxQueryableChatReceiptMs, SQL_CHAT_RECEIPT_ORDER_MS } from '../shared/chatReceiptDbOrder';
import type { LocalApiFocus } from '../shared/hobbyistGapsContracts';
import {
  parseMeshBeaconMessageMeta,
  serializeMeshBeaconMessageMeta,
} from '../shared/meshBeaconMessage';
import { isMeshProtocol } from '../shared/meshProtocol';
import {
  OFFLINE_MESHCOM_IDENTITY_ID,
  OFFLINE_MESHCORE_IDENTITY_ID,
  OFFLINE_MESHTASTIC_IDENTITY_ID,
} from '../shared/offlineProtocolIdentityIds';
import type { NodeSqliteDB } from './db-compat';
import { clampMtMcIdentityId, mtMcIdentityMatchSql } from './mtMcIdentityDb';

/**
 * Columns each route returns, listed by hand so a column added later is not exposed until it is
 * reviewed (local-api-reads.test.ts compares these with the live schema). `channel_key` is left
 * out of both message tables: it is a 64-bit digest of the channel name and secret, so a
 * guessable PSK could be confirmed against it offline. No table here stores a raw PSK or a
 * private key.
 */
export const LOCAL_API_COLUMNS = {
  nodes: [
    'node_id',
    'long_name',
    'short_name',
    'hw_model',
    'snr',
    'rssi',
    'battery',
    'last_heard',
    'latitude',
    'longitude',
    'role',
    'hops_away',
    'via_mqtt',
    'voltage',
    'channel_utilization',
    'air_util_tx',
    'altitude',
    'favorited',
    'source',
    'num_packets_rx_bad',
    'num_rx_dupe',
    'num_packets_rx',
    'num_packets_tx',
    'hops',
    'path',
    'public_key',
  ],
  messages: [
    'id',
    'identity_id',
    'sender_id',
    'sender_name',
    'payload',
    'channel',
    'timestamp',
    'packet_id',
    'status',
    'error',
    'emoji',
    'reply_id',
    'to_node',
    'mqtt_status',
    'received_via',
    'reply_preview_text',
    'reply_preview_sender',
    'rx_hops',
    'via_store_forward',
    'radio_node_id',
    'received_at',
    'mesh_beacon',
    'local_outbound',
  ],
  meshcore_contacts: [
    'identity_id',
    'node_id',
    'public_key',
    'adv_name',
    'contact_type',
    'last_advert',
    'adv_lat',
    'adv_lon',
    'last_snr',
    'last_rssi',
    'favorited',
    'nickname',
    'contact_flags',
    'last_rf_transport_scope',
    'last_rf_transport_return',
    'hops_away',
    'on_radio',
    'last_synced_from_radio',
  ],
  meshcore_messages: [
    'id',
    'identity_id',
    'sender_id',
    'sender_name',
    'payload',
    'meshcore_wire_text',
    'channel_idx',
    'timestamp',
    'local_order',
    'status',
    'packet_id',
    'emoji',
    'reply_id',
    'to_node',
    'received_via',
    'rx_packet_fingerprint',
    'reply_preview_text',
    'reply_preview_sender',
    'rx_hops',
    'rx_path_hash_bytes',
    'room_server_id',
    'radio_node_id',
    'received_at',
  ],
  meshcom_contacts: [
    'callsign',
    'identity_id',
    'node_id',
    'lat',
    'lon',
    'batt',
    'hw_id',
    'last_heard',
    'favorited',
  ],
  meshcom_messages: [
    'id',
    'identity_id',
    'msg_id',
    'from_call',
    'to_call_or_group',
    'text',
    'channel_idx',
    'path',
    'rssi',
    'snr',
    'hw_id',
    'received_via',
    'timestamp',
    'status',
    'received_at',
  ],
  reticulum_destinations: [
    'destination_hash',
    'display_name',
    'last_heard',
    'favorited',
    'is_contact',
    'icon_name',
    'icon_color',
    'verified',
    'verified_identity_hash',
    'verified_at',
  ],
  reticulum_messages: [
    'id',
    'identity_id',
    'sender_id',
    'sender_name',
    'payload',
    'timestamp',
    'to_hash',
    'reply_to_hash',
    'message_hash',
    'received_via',
    'delivery_status',
    'delivery_method',
    'delivery_attempts',
    'next_delivery_attempt_at',
    'attachment_path',
    'attachments_json',
    'audio_mode',
    'audio_duration_sec',
    'received_at',
  ],
} as const;

/** `SELECT <columns> FROM <table>` for one Local API table. */
function selectFrom(table: keyof typeof LOCAL_API_COLUMNS): string {
  return `SELECT ${LOCAL_API_COLUMNS[table].join(', ')} FROM ${table}`;
}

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
      return db.prepareOnce(`${selectFrom('nodes')} ORDER BY last_heard DESC`).all();
    case 'meshcore':
      return db
        .prepareOnce(
          `${selectFrom('meshcore_contacts')} WHERE ${mtMcIdentityMatchSql()} ORDER BY last_advert DESC`,
        )
        .all({ identity_id: focus.identityId, offline_identity_id: OFFLINE_MESHCORE_IDENTITY_ID });
    case 'meshcom':
      return db
        .prepareOnce(
          `${selectFrom('meshcom_contacts')} WHERE identity_id = ? ORDER BY last_heard DESC`,
        )
        .all(meshcomPersistIdentityId());
    case 'reticulum':
      return db
        .prepareOnce(`${selectFrom('reticulum_destinations')} ORDER BY last_heard DESC`)
        .all();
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
          `${selectFrom('messages')} WHERE ${mtMcIdentityMatchSql()} ORDER BY COALESCE(received_at, timestamp) DESC, id DESC LIMIT @limit`,
        )
        .all({
          identity_id: focus.identityId,
          offline_identity_id: OFFLINE_MESHTASTIC_IDENTITY_ID,
          limit,
        })
        .map((row) => {
          const raw = (row as { mesh_beacon?: unknown }).mesh_beacon;
          if (raw == null) return row;
          return {
            ...(row as object),
            mesh_beacon: serializeMeshBeaconMessageMeta(parseMeshBeaconMessageMeta(raw)),
          };
        });
    case 'meshcore':
      return db
        .prepareOnce(
          `${selectFrom('meshcore_messages')} WHERE ${mtMcIdentityMatchSql()} ORDER BY ${SQL_CHAT_RECEIPT_ORDER_MS} DESC, id DESC LIMIT @limit`,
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
          `${selectFrom('meshcom_messages')} WHERE identity_id = ? ORDER BY timestamp DESC, id DESC LIMIT ?`,
        )
        .all(meshcomPersistIdentityId(), limit);
    case 'reticulum':
      return db
        .prepareOnce(
          `${selectFrom('reticulum_messages')} WHERE identity_id = ? ORDER BY COALESCE(received_at, timestamp) DESC, id DESC LIMIT ?`,
        )
        .all(focus.identityId, limit);
  }
}
