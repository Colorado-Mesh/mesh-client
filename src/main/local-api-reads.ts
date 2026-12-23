/**
 * SQLite reads behind the Local API `/nodes` and `/messages` routes, scoped to the identity the
 * renderer reports as focused. Each query copies the WHERE shape of the protocol's own `db:get*`
 * IPC reader, so the API returns what that tab shows. Rows are newest first.
 */
import { maxQueryableChatReceiptMs, SQL_CHAT_RECEIPT_ORDER_MS } from '../shared/chatReceiptDbOrder';
import {
  LOCAL_API_MAX_IDENTITIES,
  type LocalApiFocus,
  type LocalApiIdentityDescriptor,
  type LocalApiMessagesPage,
  type LocalApiMessagesPageResult,
  type LocalApiMessagesQuery,
} from '../shared/hobbyistGapsContracts';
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
  const result = readLocalApiMessagesPage(db, focus, { limit, cursor: null });
  return result.ok ? result.page.messages : [];
}

const IDENTITY_ID_MAX = 128;
const IDENTITY_NAME_MAX = 256;
const CONNECTION_FIELD_MAX = 64;

/** Validate the renderer's identity-directory report; invalid entries are dropped. */
export function parseLocalApiIdentities(raw: unknown): LocalApiIdentityDescriptor[] | null {
  if (!Array.isArray(raw)) return null;
  const out: LocalApiIdentityDescriptor[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (out.length >= LOCAL_API_MAX_IDENTITIES) break;
    if (!entry || typeof entry !== 'object') continue;
    const o = entry as Record<string, unknown>;
    if (typeof o.identityId !== 'string') continue;
    const identityId = o.identityId.trim();
    if (!identityId || identityId.length > IDENTITY_ID_MAX || seen.has(identityId)) continue;
    if (typeof o.protocol !== 'string' || !isMeshProtocol(o.protocol)) continue;
    const displayName =
      typeof o.displayName === 'string' && o.displayName.trim()
        ? o.displayName.trim().slice(0, IDENTITY_NAME_MAX)
        : null;
    const selfNodeNum =
      typeof o.selfNodeNum === 'number' &&
      Number.isInteger(o.selfNodeNum) &&
      o.selfNodeNum >= 0 &&
      o.selfNodeNum <= 0xffffffff
        ? o.selfNodeNum
        : null;
    const conn =
      o.connection && typeof o.connection === 'object'
        ? (o.connection as Record<string, unknown>)
        : null;
    if (!conn) continue;
    const status =
      typeof conn.status === 'string' ? conn.status.slice(0, CONNECTION_FIELD_MAX) : '';
    const mqttStatus =
      typeof conn.mqttStatus === 'string' ? conn.mqttStatus.slice(0, CONNECTION_FIELD_MAX) : '';
    if (!status || !mqttStatus) continue;
    const connectionType =
      typeof conn.connectionType === 'string' && conn.connectionType.trim()
        ? conn.connectionType.trim().slice(0, CONNECTION_FIELD_MAX)
        : null;
    seen.add(identityId);
    out.push({
      identityId,
      protocol: o.protocol,
      displayName,
      selfNodeNum,
      focused: o.focused === true,
      connection: { status, mqttStatus, connectionType },
    });
  }
  return out;
}

interface LocalApiMessageCursor {
  o: number;
  i: number;
  /** MeshCore receipt cutoff captured on the first page; reused for continuations. */
  maxReceipt?: number;
}

/** Encode an opaque cursor for `GET /messages` pagination, bound to protocol + identity. */
export function encodeLocalApiMessageCursor(
  protocol: 'meshtastic' | 'meshcore' | 'meshcom' | 'reticulum',
  identityId: string,
  order: number,
  id: number,
  maxReceipt?: number,
): string {
  return Buffer.from(
    JSON.stringify({
      v: 1,
      p: protocol,
      n: identityId,
      o: order,
      i: id,
      ...(maxReceipt !== undefined ? { m: maxReceipt } : {}),
    }),
    'utf8',
  ).toString('base64url');
}

function decodeLocalApiMessageCursor(
  raw: string,
  protocol: 'meshtastic' | 'meshcore' | 'meshcom' | 'reticulum',
  identityId: string,
): LocalApiMessageCursor | null {
  if (!raw || raw.length > 1024) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as unknown;
  } catch {
    // catch-no-log-ok malformed cursor is a client error
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const o = parsed as Record<string, unknown>;
  if (o.v !== 1 || o.p !== protocol || o.n !== identityId) return null;
  if (typeof o.o !== 'number' || !Number.isFinite(o.o)) return null;
  if (typeof o.i !== 'number' || !Number.isInteger(o.i)) return null;
  if (protocol === 'meshcore') {
    if (typeof o.m !== 'number' || !Number.isFinite(o.m)) return null;
    return { o: o.o, i: o.i, maxReceipt: o.m };
  }
  return { o: o.o, i: o.i };
}

type MessageCursorRow = Record<string, unknown> & { __cursor_order?: unknown };

function stripCursorRow(row: MessageCursorRow): Record<string, unknown> {
  const copy: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (key !== '__cursor_order') copy[key] = value;
  }
  return copy;
}

function mapMeshtasticMessageRows(rows: MessageCursorRow[]): unknown[] {
  return rows.map((row) => {
    const clean = stripCursorRow(row);
    const raw = clean.mesh_beacon;
    if (raw == null) return clean;
    return {
      ...clean,
      mesh_beacon: serializeMeshBeaconMessageMeta(parseMeshBeaconMessageMeta(raw)),
    };
  });
}

type MessageProtocol = LocalApiFocus['protocol'];

function readMessagePage(
  db: NodeSqliteDB,
  focus: LocalApiFocus,
  query: LocalApiMessagesQuery,
  cursor: LocalApiMessageCursor | null,
): { rows: MessageCursorRow[]; nextCursor: string | null } {
  const protocol: MessageProtocol = focus.protocol;
  const limit = query.limit;
  const maxReceipt =
    protocol === 'meshcore' ? (cursor?.maxReceipt ?? maxQueryableChatReceiptMs()) : undefined;
  const orderExpr = (() => {
    switch (protocol) {
      case 'meshtastic':
      case 'reticulum':
        return 'COALESCE(received_at, timestamp)';
      case 'meshcore':
        return SQL_CHAT_RECEIPT_ORDER_MS;
      case 'meshcom':
        return 'timestamp';
    }
  })();
  const hasCursor = cursor != null;
  const cursorClause = hasCursor
    ? ` AND ((${orderExpr} < @cursor_order) OR (${orderExpr} = @cursor_order AND id < @cursor_id))`
    : '';
  const limitClause = ' LIMIT @limit';

  switch (focus.protocol) {
    case 'meshtastic': {
      const rows = db
        .prepareOnce(
          `SELECT ${LOCAL_API_COLUMNS.messages.join(', ')}, ${orderExpr} AS __cursor_order FROM messages WHERE ${mtMcIdentityMatchSql()}${cursorClause} ORDER BY ${orderExpr} DESC, id DESC${limitClause}`,
        )
        .all({
          identity_id: focus.identityId,
          offline_identity_id: OFFLINE_MESHTASTIC_IDENTITY_ID,
          limit,
          ...(cursor ? { cursor_order: cursor.o, cursor_id: cursor.i } : {}),
        }) as MessageCursorRow[];
      const last = rows[rows.length - 1];
      return {
        rows,
        nextCursor:
          rows.length === limit && last
            ? encodeLocalApiMessageCursor(
                protocol,
                focus.identityId,
                Number(last.__cursor_order),
                Number(last.id),
                maxReceipt,
              )
            : null,
      };
    }
    case 'meshcore': {
      const rows = db
        .prepareOnce(
          `SELECT ${LOCAL_API_COLUMNS.meshcore_messages.join(', ')}, ${orderExpr} AS __cursor_order FROM meshcore_messages WHERE ${mtMcIdentityMatchSql()}${cursorClause} ORDER BY ${orderExpr} DESC, id DESC${limitClause}`,
        )
        .all({
          identity_id: focus.identityId,
          offline_identity_id: OFFLINE_MESHCORE_IDENTITY_ID,
          max_receipt: maxReceipt,
          limit,
          ...(cursor ? { cursor_order: cursor.o, cursor_id: cursor.i } : {}),
        }) as MessageCursorRow[];
      const last = rows[rows.length - 1];
      return {
        rows,
        nextCursor:
          rows.length === limit && last
            ? encodeLocalApiMessageCursor(
                protocol,
                focus.identityId,
                Number(last.__cursor_order),
                Number(last.id),
                maxReceipt,
              )
            : null,
      };
    }
    case 'meshcom': {
      const rows = db
        .prepareOnce(
          `SELECT ${LOCAL_API_COLUMNS.meshcom_messages.join(', ')}, timestamp AS __cursor_order FROM meshcom_messages WHERE identity_id = ?${hasCursor ? ' AND ((timestamp < ?) OR (timestamp = ? AND id < ?))' : ''} ORDER BY timestamp DESC, id DESC LIMIT ?`,
        )
        .all(
          ...(hasCursor
            ? [meshcomPersistIdentityId(), cursor.o, cursor.o, cursor.i, limit]
            : [meshcomPersistIdentityId(), limit]),
        ) as MessageCursorRow[];
      const last = rows[rows.length - 1];
      return {
        rows,
        nextCursor:
          rows.length === limit && last
            ? encodeLocalApiMessageCursor(
                protocol,
                focus.identityId,
                Number(last.__cursor_order),
                Number(last.id),
                maxReceipt,
              )
            : null,
      };
    }
    case 'reticulum': {
      const rows = db
        .prepareOnce(
          `SELECT ${LOCAL_API_COLUMNS.reticulum_messages.join(', ')}, ${orderExpr} AS __cursor_order FROM reticulum_messages WHERE identity_id = ?${hasCursor ? ` AND ((${orderExpr} < ?) OR (${orderExpr} = ? AND id < ?))` : ''} ORDER BY ${orderExpr} DESC, id DESC LIMIT ?`,
        )
        .all(
          ...(hasCursor
            ? [focus.identityId, cursor.o, cursor.o, cursor.i, limit]
            : [focus.identityId, limit]),
        ) as MessageCursorRow[];
      const last = rows[rows.length - 1];
      return {
        rows,
        nextCursor:
          rows.length === limit && last
            ? encodeLocalApiMessageCursor(
                protocol,
                focus.identityId,
                Number(last.__cursor_order),
                Number(last.id),
                maxReceipt,
              )
            : null,
      };
    }
  }
}

/** Chat rows for one identity page, newest first, with an opaque next-page cursor. */
export function readLocalApiMessagesPage(
  db: NodeSqliteDB,
  focus: LocalApiFocus | null,
  query: LocalApiMessagesQuery,
): LocalApiMessagesPageResult {
  if (!focus) {
    if (query.cursor != null) return { ok: false, error: 'invalid_cursor' };
    return { ok: true, page: { messages: [], nextCursor: null } };
  }
  let cursor: LocalApiMessageCursor | null = null;
  if (query.cursor != null) {
    cursor = decodeLocalApiMessageCursor(query.cursor, focus.protocol, focus.identityId);
    if (!cursor) return { ok: false, error: 'invalid_cursor' };
  }
  const { rows, nextCursor } = readMessagePage(db, focus, query, cursor);
  const messages =
    focus.protocol === 'meshtastic' ? mapMeshtasticMessageRows(rows) : rows.map(stripCursorRow);
  return { ok: true, page: { messages, nextCursor } satisfies LocalApiMessagesPage };
}
