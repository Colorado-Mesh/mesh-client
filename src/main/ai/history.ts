import type { AiHistoryMessage, AiHistoryQuery } from '../../shared/ai-history';
import { AI_MAX_MESSAGES } from '../../shared/ai-types';
import { isMeshcomAckChatPayload } from '../../shared/meshcomAckPayload';
import { meshcomCallsignToNodeId } from '../../shared/meshcomCallsignNodeId';
import { MESSAGE_TIMESTAMP_MAX_FUTURE_SKEW_SEC } from '../../shared/messageTimestampSkew';
import {
  OFFLINE_MESHCOM_IDENTITY_ID,
  OFFLINE_MESHCORE_IDENTITY_ID,
  OFFLINE_MESHTASTIC_IDENTITY_ID,
} from '../../shared/offlineProtocolIdentityIds';
import { MS_PER_SECOND } from '../../shared/timeConstants';
import type { NodeSqliteDB } from '../db-compat';
import { MESHCORE_MESSAGE_CHANNEL_SQL } from '../meshcoreMessageChannel';

/** MeshCom SQLite always uses the offline persist slot (live `id-*` is ephemeral). */
function meshcomHistoryIdentityId(): string {
  return OFFLINE_MESHCOM_IDENTITY_ID;
}

/** Map `from_call` to the same uint32 used by hydration / PacketRouter ingest. */
function meshcomHistorySenderId(fromCall: string): number | null {
  const call = fromCall.trim();
  if (!call) return null;
  return meshcomCallsignToNodeId(call);
}

function isHistoryNodeIdValue(value: number | undefined): boolean {
  return value === undefined || (Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff);
}

function isHistoryStringValue(value: string | undefined): boolean {
  return (
    value === undefined || (typeof value === 'string' && value.length > 0 && value.length <= 256)
  );
}

function assertHistoryProtocolAndRange(q: AiHistoryQuery): void {
  const protocolOk = ['meshtastic', 'meshcore', 'reticulum', 'meshcom'].includes(q.protocol);
  const surfaceOk = ['channel', 'dm', 'room', 'rrc'].includes(q.surface);
  const rangeOk =
    Number.isFinite(q.sinceMs) &&
    Number.isFinite(q.untilMs) &&
    q.sinceMs >= 0 &&
    q.untilMs >= q.sinceMs &&
    q.untilMs <= 8.64e15;
  if (!protocolOk || !surfaceOk || !rangeOk) throw new Error('Invalid AI history range');
}

function assertHistoryNodeIds(q: AiHistoryQuery): void {
  for (const value of [q.channel, q.peerId, q.roomServerId, q.radioNodeId]) {
    if (!isHistoryNodeIdValue(value)) throw new Error('Invalid AI conversation');
  }
}

function assertHistoryStringFields(q: AiHistoryQuery): void {
  for (const value of [q.identityId, q.peerHash, q.hubHash, q.room, q.channelKey]) {
    if (!isHistoryStringValue(value)) throw new Error('Invalid AI conversation');
  }
}

function assertHistoryOwnNodeIds(q: AiHistoryQuery): void {
  if (q.ownNodeIds === undefined) return;
  const valid =
    Array.isArray(q.ownNodeIds) &&
    q.ownNodeIds.length <= 32 &&
    q.ownNodeIds.every((n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff);
  if (!valid) throw new Error('Invalid AI identities');
}

function assertHistoryLimit(q: AiHistoryQuery): void {
  if (q.limit === undefined) return;
  if (!Number.isSafeInteger(q.limit) || q.limit < 1 || q.limit > AI_MAX_MESSAGES) {
    throw new Error('Invalid AI history limit');
  }
}

function assertHistoryCursor(q: AiHistoryQuery): void {
  if (q.beforeAt === undefined && q.beforeId === undefined) return;
  const valid =
    typeof q.beforeAt === 'number' &&
    Number.isFinite(q.beforeAt) &&
    q.beforeAt >= 0 &&
    typeof q.beforeId === 'number' &&
    Number.isSafeInteger(q.beforeId) &&
    q.beforeId >= 0;
  if (!valid) throw new Error('Invalid AI history cursor');
}

function assertHistoryOrder(q: AiHistoryQuery): void {
  if (q.byArrival !== undefined && typeof q.byArrival !== 'boolean') {
    throw new Error('Invalid AI history order');
  }
}

export function validateHistoryQuery(value: unknown): AiHistoryQuery {
  if (!value || typeof value !== 'object') throw new Error('Invalid AI history query');
  const q = value as AiHistoryQuery;
  assertHistoryProtocolAndRange(q);
  assertHistoryNodeIds(q);
  assertHistoryStringFields(q);
  assertHistoryOwnNodeIds(q);
  assertHistoryLimit(q);
  assertHistoryCursor(q);
  assertHistoryOrder(q);
  return q;
}

interface AiHistoryQueryParts {
  table: string;
  where: string[];
  args: (string | number)[];
  body: string;
  sender: string;
  timestamp: string;
}

function buildAiRrcRoomQuery(q: AiHistoryQuery, parts: AiHistoryQueryParts): void {
  if (!q.hubHash || !q.room || !/^[a-f0-9]{32}$/i.test(q.hubHash))
    throw new Error('Invalid AI room');
  parts.table = 'rrc_messages';
  // Reaction lines (rrc-extensions.md K_REACT_TO) are emoji, not conversation.
  parts.where.push('hub_hash = ?', 'room = ?', "kind IN ('msg', 'action')", 'react_to IS NULL');
  parts.args.push(q.hubHash.toLowerCase(), q.room.trim().toLowerCase().replace(/^#+/, ''));
  parts.body = 'body';
  parts.sender = "COALESCE(nickname, sender_hash, '')";
}

function buildAiRrcDmQuery(q: AiHistoryQuery, parts: AiHistoryQueryParts): void {
  if (!q.identityId || !q.peerHash || !/^[a-f0-9]{32}$/i.test(q.peerHash)) {
    throw new Error('Invalid AI DM');
  }
  parts.table = 'reticulum_messages';
  parts.where.push('identity_id = ?', '(sender_id = ? OR to_hash = ?)');
  parts.args.push(q.identityId, q.peerHash.toLowerCase(), q.peerHash.toLowerCase());
}

function applyAiHistoryRoomQuery(q: AiHistoryQuery, parts: AiHistoryQueryParts): void {
  if (q.roomServerId === undefined) throw new Error('Invalid AI room');
  parts.where.push(
    '(room_server_id = ? OR (room_server_id IS NULL AND (sender_id = ? OR to_node = ?)))',
  );
  parts.args.push(q.roomServerId, q.roomServerId, q.roomServerId);
}

function applyAiHistoryDmQuery(
  q: AiHistoryQuery,
  parts: AiHistoryQueryParts,
  meshcore: boolean,
): void {
  if (q.peerId === undefined || !q.ownNodeIds?.length) throw new Error('Invalid AI DM');
  const marks = q.ownNodeIds.map(() => '?').join(',');
  parts.where.push(
    `((sender_id = ? AND (to_node IN (${marks})${meshcore ? ' OR (channel_idx = -1 AND (to_node IS NULL OR to_node = 0))' : ''})) OR (to_node = ? AND sender_id IN (${marks})))`,
  );
  parts.args.push(q.peerId, ...q.ownNodeIds, q.peerId, ...q.ownNodeIds);
  if (meshcore) parts.where.push('room_server_id IS NULL');
}

function applyAiHistoryChannelQuery(
  q: AiHistoryQuery,
  parts: AiHistoryQueryParts,
  meshcore: boolean,
): void {
  if (q.channel === undefined) throw new Error('Invalid AI channel');
  const channelSql = meshcore ? MESHCORE_MESSAGE_CHANNEL_SQL : 'channel';
  parts.where.push('(to_node IS NULL OR to_node = 0 OR to_node = 4294967295)');
  if (q.channelKey) {
    parts.where.push(
      `(channel_key = ? OR (channel_key IS NULL AND ${channelSql} = ? AND (radio_node_id IS NULL OR radio_node_id = ?)))`,
    );
    parts.args.push(q.channelKey, q.channel, q.radioNodeId ?? -1);
  } else {
    parts.where.push(
      `${channelSql} = ? AND channel_key IS NULL AND (radio_node_id IS NULL OR radio_node_id = ?)`,
    );
    parts.args.push(q.channel, q.radioNodeId ?? -1);
  }
  if (meshcore) parts.where.push('room_server_id IS NULL');
}

function applyAiHistoryLoraQuery(q: AiHistoryQuery, parts: AiHistoryQueryParts, now: number): void {
  const meshcore = q.protocol === 'meshcore';
  if (!q.identityId) throw new Error('Invalid AI conversation');
  parts.table = meshcore ? 'meshcore_messages' : 'messages';
  if (meshcore) {
    parts.sender = "COALESCE(sender_name, 'Unknown')";
    parts.timestamp = 'CASE WHEN timestamp <= 0 OR timestamp > ? THEN ? ELSE timestamp END';
    parts.args.push(now + MESSAGE_TIMESTAMP_MAX_FUTURE_SKEW_SEC * MS_PER_SECOND, now);
  }
  if (q.surface === 'room' && meshcore) {
    applyAiHistoryRoomQuery(q, parts);
  } else if (q.surface === 'dm') {
    applyAiHistoryDmQuery(q, parts, meshcore);
  } else if (q.surface === 'channel') {
    applyAiHistoryChannelQuery(q, parts, meshcore);
  } else {
    throw new Error('Invalid AI conversation');
  }
  parts.where.push('(emoji IS NULL OR emoji = 0)');
  parts.where.push("(identity_id=? OR(identity_id='' AND ?=?))");
  parts.args.push(
    q.identityId,
    q.identityId,
    meshcore ? OFFLINE_MESHCORE_IDENTITY_ID : OFFLINE_MESHTASTIC_IDENTITY_ID,
  );
  if (q.surface !== 'channel' && q.radioNodeId !== undefined) {
    parts.where.push('(radio_node_id IS NULL OR radio_node_id = ?)');
    parts.args.push(q.radioNodeId);
  }
}

/** Resolve MeshCom callsigns for node ids from the contacts table (wire address is callsign). */
function meshcomCallsignsForNodeIds(
  db: NodeSqliteDB,
  identityId: string,
  nodeIds: readonly number[],
): string[] {
  if (nodeIds.length === 0) return [];
  const marks = nodeIds.map(() => '?').join(',');
  const rows = db
    .prepareOnce(
      `SELECT DISTINCT UPPER(TRIM(callsign)) AS callsign FROM meshcom_contacts
       WHERE (identity_id = ? OR identity_id = '*') AND node_id IN (${marks})`,
    )
    .all<{ callsign: string }>(identityId, ...nodeIds);
  return rows.map((row) => row.callsign).filter((call) => call.length > 0 && call !== '*');
}

function applyAiHistoryMeshcomQuery(
  db: NodeSqliteDB,
  q: AiHistoryQuery,
  parts: AiHistoryQueryParts,
): void {
  if (!q.identityId) throw new Error('Invalid AI conversation');
  const persistId = meshcomHistoryIdentityId();
  parts.table = 'meshcom_messages';
  parts.body = 'text';
  // Full callsign — same wire address hydration / PacketRouter ingest use for BLE+RF copies.
  parts.sender = "COALESCE(from_call, '')";
  parts.where.push("(identity_id = ? OR identity_id = '*')");
  parts.args.push(persistId);
  if (q.surface === 'channel') {
    if (q.channel === undefined) throw new Error('Invalid AI channel');
    parts.where.push('channel_idx = ?');
    parts.args.push(q.channel);
    return;
  }
  if (q.surface !== 'dm') throw new Error('Invalid AI conversation');
  // Prefer an explicit peer callsign (`peerHash` reused as the MeshCom wire address);
  // fall back to contacts lookup by `peerId` under the persist identity.
  const peerCalls = new Set<string>();
  if (q.peerHash && q.peerHash.length <= 256) {
    const call = q.peerHash.trim().toUpperCase();
    if (call && call !== '*') peerCalls.add(call);
  }
  if (q.peerId !== undefined) {
    for (const call of meshcomCallsignsForNodeIds(db, persistId, [q.peerId])) {
      peerCalls.add(call);
    }
  }
  if (peerCalls.size === 0) throw new Error('Invalid AI DM');
  const marks = [...peerCalls].map(() => '?').join(',');
  parts.where.push(
    `channel_idx = -1 AND (
       UPPER(TRIM(COALESCE(from_call, ''))) IN (${marks})
       OR UPPER(TRIM(COALESCE(to_call_or_group, ''))) IN (${marks})
     )`,
  );
  parts.args.push(...peerCalls, ...peerCalls);
}

export function querySummaryHistory(
  db: NodeSqliteDB,
  q: AiHistoryQuery,
  now = Date.now(),
): AiHistoryMessage[] {
  const parts: AiHistoryQueryParts = {
    table: '',
    where: [],
    args: [],
    body: 'payload',
    sender: "COALESCE(sender_name, CAST(sender_id AS TEXT), '')",
    timestamp: 'timestamp',
  };
  if (q.protocol === 'reticulum' && q.surface === 'rrc') {
    buildAiRrcRoomQuery(q, parts);
  } else if (q.protocol === 'reticulum' && q.surface === 'dm') {
    buildAiRrcDmQuery(q, parts);
  } else if (q.protocol === 'meshtastic' || q.protocol === 'meshcore') {
    applyAiHistoryLoraQuery(q, parts, now);
  } else if (q.protocol === 'meshcom') {
    applyAiHistoryMeshcomQuery(db, q, parts);
  } else {
    throw new Error('Invalid AI conversation');
  }
  const { table, where, args, body, sender, timestamp } = parts;
  // Normalize MeshCore clock skew before both the range predicate and ordering, without
  // changing the insertion-order semantics of existing unbounded chat history APIs.
  // MeshCom senderId is derived after fetch from from_call (same mapping as hydration).
  const senderIdSql =
    q.protocol === 'meshtastic' || q.protocol === 'meshcore' ? ', sender_id AS senderId' : '';
  // "Since last read" bounds and pages by arrival, the clock its read mark comes from; rows saved
  // before receipt times were kept fall back to their (normalized) stamp, as in the chat list.
  const key = q.byArrival ? 'COALESCE(received_at, at)' : 'at';
  const page = q.limit ?? AI_MAX_MESSAGES;
  const runPage = (beforeAt: number | undefined, beforeId: number | undefined, limit: number) => {
    const cursor =
      beforeAt !== undefined && beforeId !== undefined
        ? ` AND (${key} < ? OR (${key} = ? AND id < ?))`
        : '';
    const sql = `SELECT at${q.byArrival ? `, ${key} AS "order"` : ''}, sender, body, id${senderIdSql ? ', senderId' : ''} FROM (SELECT ${timestamp} AS at, received_at, ${sender} AS sender, ${body} AS body, id${senderIdSql} FROM ${table} ${where.length ? 'WHERE ' + where.join(' AND ') : ''}) WHERE ${key} >= ? AND ${key} <= ?${cursor} ORDER BY ${key} DESC, id DESC LIMIT ?`;
    const bound =
      beforeAt !== undefined && beforeId !== undefined
        ? [...args, q.sinceMs, q.untilMs, beforeAt, beforeAt, beforeId, limit]
        : [...args, q.sinceMs, q.untilMs, limit];
    return db
      .prepareOnce(sql)
      .all<AiHistoryMessage>(...bound)
      .reverse();
  };

  if (q.protocol !== 'meshcom') {
    return runPage(q.beforeAt, q.beforeId, page + 1);
  }

  // Exclude ACK/REJ before the collection limit (weather filter stays on the renderer side).
  // Oversample DESC pages until we have page+1 chat rows or the table is exhausted.
  const newestFirst: AiHistoryMessage[] = [];
  let beforeAt = q.beforeAt;
  let beforeId = q.beforeId;
  for (;;) {
    if (newestFirst.length >= page + 1) break;
    const batch = runPage(beforeAt, beforeId, page + 1);
    if (batch.length === 0) break;
    // batch is oldest→newest; walk newest-first for the collection cap.
    for (let i = batch.length - 1; i >= 0; i--) {
      const row = batch[i];
      if (!row) continue;
      if (isMeshcomAckChatPayload(row.body)) continue;
      newestFirst.push({
        ...row,
        senderId: meshcomHistorySenderId(row.sender),
      });
      if (newestFirst.length >= page + 1) break;
    }
    const oldest = batch[0];
    if (!oldest?.id || batch.length < page + 1) break;
    beforeAt = q.byArrival ? (oldest.order ?? oldest.at) : oldest.at;
    beforeId = oldest.id;
  }
  return [...newestFirst].reverse();
}
