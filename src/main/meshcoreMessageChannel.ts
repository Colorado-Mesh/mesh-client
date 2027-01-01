import { OFFLINE_MESHCORE_IDENTITY_ID } from '../shared/offlineProtocolIdentityIds';
import type { NodeSqliteDB } from './db-compat';
import { clampMtMcIdentityId, mtMcIdentityMatchSql } from './mtMcIdentityDb';

/** Matches the shared classifier without rewriting legacy rows or colliding with dedup indexes. */
export const MESHCORE_MESSAGE_CHANNEL_SQL = `CASE
  WHEN room_server_id IS NOT NULL OR channel_idx = -2 THEN -2
  WHEN to_node > 0 AND to_node != 4294967295 THEN -1
  ELSE channel_idx END`;

/**
 * Delete one profile's channel messages for this radio.
 * `radioNodeId` <= 0 means the radio is unknown: only historical rows with no
 * `radio_node_id` are removed. A positive id also removes those unscoped rows
 * (they cannot be attributed) and keeps rows stamped for a different radio.
 * `identity_id = ''` matches only the offline id.
 */
export function clearMeshcoreMessagesByChannel(
  db: NodeSqliteDB,
  identityId: string,
  channelIndex: number,
  radioNodeId: number,
) {
  const radioSql =
    radioNodeId > 0
      ? '(radio_node_id IS NULL OR radio_node_id = @radio_node_id)'
      : 'radio_node_id IS NULL';
  const result = db
    .prepareOnce(
      `DELETE FROM meshcore_messages WHERE ${mtMcIdentityMatchSql()} AND ${MESHCORE_MESSAGE_CHANNEL_SQL} = @channel_index AND ${radioSql}`,
    )
    .run({
      identity_id: identityId,
      offline_identity_id: OFFLINE_MESHCORE_IDENTITY_ID,
      channel_index: channelIndex,
      radio_node_id: radioNodeId,
    });
  return { changes: Number(result.changes) };
}

export function validateMeshcoreMessageLocalOrder(localOrder: unknown): void {
  if (localOrder != null && (!Number.isSafeInteger(localOrder) || Number(localOrder) < 0)) {
    throw new Error('db:saveMeshcoreMessage: local_order must be a non-negative safe integer');
  }
}

export interface MeshcoreMessageRowParams {
  identity_id?: string;
  sender_id: number | null;
  sender_name: string | null;
  payload: string;
  /** Exact MeshCore payload sent on air (reply prefix included); null for incoming/legacy rows. */
  meshcore_wire_text?: string | null;
  channel_idx: number;
  timestamp: number;
  local_order: number | null;
  status: string;
  packet_id: number | null;
  emoji: number | null;
  reply_id: number | null;
  to_node: number | null;
  received_via: string | null;
  rx_packet_fingerprint: string | null;
  reply_preview_text: string | null;
  reply_preview_sender: string | null;
  rx_hops: number | null;
  /** MeshCore on-air path hash width (1/2/3); null when unknown or direct. */
  rx_path_hash_bytes?: number | null;
  room_server_id: number | null;
  /** Companion radio that stored this row. Null leaves a historical row unscoped. */
  radio_node_id?: number | null;
  /** Channel identity key (see `src/shared/channelIdentityKey.ts`); null for DMs/rooms or unknown. */
  channel_key?: string | null;
  /** First local receipt in ms (`src/shared/chatReceivedAt.ts`); written on insert only. */
  received_at?: number | null;
}

/** What a later save of the same message changes in its row. */
const MESHCORE_MESSAGE_RESAVE_SQL =
  "identity_id = CASE WHEN identity_id = '' THEN @identity_id ELSE identity_id END, " +
  'sender_name = COALESCE(@sender_name, sender_name), ' +
  'local_order = COALESCE(local_order, @local_order), ' +
  'status = CASE ' +
  "WHEN @status IN ('acked', 'failed') THEN @status " +
  "WHEN status = 'acked' THEN status " +
  'ELSE @status END, ' +
  'packet_id = COALESCE(@packet_id, packet_id), ' +
  'emoji = COALESCE(@emoji, emoji), ' +
  'reply_id = COALESCE(@reply_id, reply_id), ' +
  'to_node = COALESCE(@to_node, to_node), ' +
  'received_via = COALESCE(@received_via, received_via), ' +
  'rx_packet_fingerprint = COALESCE(@rx_packet_fingerprint, rx_packet_fingerprint), ' +
  'reply_preview_text = COALESCE(@reply_preview_text, reply_preview_text), ' +
  'reply_preview_sender = COALESCE(@reply_preview_sender, reply_preview_sender), ' +
  'rx_hops = COALESCE(@rx_hops, rx_hops), ' +
  'rx_path_hash_bytes = COALESCE(@rx_path_hash_bytes, rx_path_hash_bytes), ' +
  'room_server_id = COALESCE(@room_server_id, room_server_id), ' +
  'channel_key = COALESCE(channel_key, @channel_key), ' +
  'meshcore_wire_text = COALESCE(@meshcore_wire_text, meshcore_wire_text), ' +
  'received_at = COALESCE(received_at, @received_at)';

/**
 * A channel message that came over MQTT first gets the radio's time once the radio has it too. Chat
 * keeps one message then, with its first receipt. Save into the row with that receipt, and move the
 * reactions and replies that name it by its time. When the MQTT copy is saved last, the row keeps
 * its time. Undefined when there is no such row.
 */
function resaveMeshcoreRowWithOtherTime(
  db: NodeSqliteDB,
  rowParams: MeshcoreMessageRowParams & { offline_identity_id: string },
) {
  const inChannel = `WHERE ${mtMcIdentityMatchSql()} AND ${MESHCORE_MESSAGE_CHANNEL_SQL} = @channel_idx AND`;
  // The expression of idx_mc_msgs_identity_recv. Rows without a receipt have their time there.
  const receipt = 'COALESCE(received_at, timestamp)';
  const saved = db
    .prepareOnce(
      `SELECT id, timestamp, received_via FROM meshcore_messages ${inChannel} ${receipt} = @received_at ` +
        // Chat also joins equal texts that were sent minutes apart. Those keep their own rows.
        'AND received_at = @received_at AND ABS(timestamp - @timestamp) BETWEEN 1 AND 30000 ' +
        'AND sender_id IS @sender_id AND to_node IS @to_node AND reply_id IS @reply_id AND payload = @payload',
    )
    .get<{ id: number; timestamp: number; received_via: string | null }>(rowParams);
  if (!saved) return undefined;

  const keepsTime = rowParams.received_via === 'mqtt' && saved.received_via !== 'mqtt';
  // OR IGNORE: another row can have that time already, and an error would undo the whole batch.
  const resaved = db
    .prepareOnce(
      `UPDATE OR IGNORE meshcore_messages SET ${MESHCORE_MESSAGE_RESAVE_SQL}, ` +
        'timestamp = @timestamp WHERE id = @id',
    )
    .run({
      ...rowParams,
      id: saved.id,
      ...(keepsTime ? { timestamp: saved.timestamp, received_via: 'both' } : {}),
    });
  if (resaved.changes === 0) return undefined;
  // A message that still has the old time can be the one that they name.
  db.prepareOnce(
    `UPDATE meshcore_messages SET reply_id = @timestamp ${inChannel} ${receipt} >= @received_at ` +
      'AND reply_id = @saved_timestamp AND NOT EXISTS ' +
      `(SELECT 1 FROM meshcore_messages ${inChannel} timestamp = @saved_timestamp)`,
  ).run({ ...rowParams, saved_timestamp: saved.timestamp });
  return resaved;
}

export function persistMeshcoreMessage(db: NodeSqliteDB, params: MeshcoreMessageRowParams) {
  const hashBytes = Number(params.rx_path_hash_bytes);
  const identity_id = clampMtMcIdentityId(params.identity_id) || OFFLINE_MESHCORE_IDENTITY_ID;
  const rowParams = {
    ...params,
    identity_id,
    offline_identity_id: OFFLINE_MESHCORE_IDENTITY_ID,
    channel_key: params.channel_key ?? null,
    received_at: params.received_at ?? null,
    meshcore_wire_text: params.meshcore_wire_text ?? null,
    rx_path_hash_bytes: hashBytes === 1 || hashBytes === 2 || hashBytes === 3 ? hashBytes : null,
  };
  const resaved = resaveMeshcoreRowWithOtherTime(db, rowParams);
  if (resaved) return resaved;
  // idx_mc_msg_dedup is a partial UNIQUE index (sender_id IS NOT NULL); SQLite cannot
  // target it with INSERT ON CONFLICT(columns). Update by natural key, then insert.
  const senderId = rowParams.sender_id;
  const sameObservationSql =
    '(local_order = @local_order OR (local_order IS NULL AND id = @local_order))';
  if (
    (senderId != null && Number.isFinite(senderId) && senderId >= 0) ||
    rowParams.local_order != null
  ) {
    const updated = db
      .prepareOnce(
        'UPDATE meshcore_messages SET ' +
          MESHCORE_MESSAGE_RESAVE_SQL +
          ' ' +
          // A missing recipient may be repaired only on that same DM observation.
          `WHERE ${mtMcIdentityMatchSql()} AND (sender_id = @sender_id OR (@sender_id IS NULL AND sender_id IS NULL AND ${sameObservationSql})) ` +
          `AND (to_node IS @to_node OR (@channel_idx = -1 AND (to_node IS NULL OR to_node = 0) ` +
          `AND @to_node > 0 AND @to_node != 4294967295 AND ${sameObservationSql})) ` +
          `AND timestamp = @timestamp AND ${MESHCORE_MESSAGE_CHANNEL_SQL} = @channel_idx AND payload = @payload`,
      )
      .run(rowParams);
    if (updated.changes > 0) {
      return updated;
    }
  }

  const radioNodeId =
    rowParams.radio_node_id != null && rowParams.radio_node_id > 0 ? rowParams.radio_node_id : null;
  return db
    .prepareOnce(
      'INSERT OR IGNORE INTO meshcore_messages ' +
        '(identity_id, sender_id, sender_name, payload, meshcore_wire_text, channel_idx, timestamp, local_order, status, packet_id, emoji, reply_id, to_node, received_via, rx_packet_fingerprint, reply_preview_text, reply_preview_sender, rx_hops, rx_path_hash_bytes, room_server_id, radio_node_id, channel_key, received_at) ' +
        'VALUES (@identity_id, @sender_id, @sender_name, @payload, @meshcore_wire_text, @channel_idx, @timestamp, @local_order, @status, @packet_id, @emoji, @reply_id, @to_node, @received_via, @rx_packet_fingerprint, @reply_preview_text, @reply_preview_sender, @rx_hops, @rx_path_hash_bytes, @room_server_id, @radio_node_id, @channel_key, @received_at)',
    )
    .run({ ...rowParams, radio_node_id: radioNodeId });
}

/** Persist in caller order (one transaction). */
export function persistMeshcoreMessagesBatch(
  db: NodeSqliteDB,
  rows: MeshcoreMessageRowParams[],
): { changes: number } {
  let changes = 0;
  const run = () => {
    for (const row of rows) {
      changes += Number(persistMeshcoreMessage(db, row).changes);
    }
  };
  if (rows.length === 0) return { changes: 0 };
  const txn = db.transaction(run);
  txn();
  return { changes };
}
