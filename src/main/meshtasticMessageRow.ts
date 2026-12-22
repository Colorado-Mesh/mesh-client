import { OFFLINE_MESHTASTIC_IDENTITY_ID } from '../shared/offlineProtocolIdentityIds';
import type { NodeSqliteDB } from './db-compat';
import { clampMtMcIdentityId, mtMcIdentityMatchSql } from './mtMcIdentityDb';

/** One Meshtastic chat row as `db:saveMessage` binds it, after IPC validation. */
export interface MeshtasticMessageRowParams {
  identity_id?: string;
  sender_id: number;
  sender_name: string;
  payload: string;
  channel: number;
  timestamp: number;
  packet_id: number | null;
  status: string;
  error: string | null;
  emoji: number | null;
  reply_id: number | null;
  to_node: number | null;
  mqtt_status: string | null;
  received_via: string | null;
  reply_preview_text: string | null;
  reply_preview_sender: string | null;
  rx_hops: number | null;
  via_store_forward: 0 | 1;
  radio_node_id: number | null;
  channel_key: string | null;
  /**
   * First local receipt in ms (`src/shared/chatReceivedAt.ts`). INSERT OR IGNORE keeps the first
   * save's row, so a later save of the same packet never moves it.
   */
  received_at: number | null;
  /** JSON display metadata for a Mesh Beacon row; never channel PSKs. */
  mesh_beacon: string | null;
  /** 1 when this app originated the outbound message. */
  local_outbound: 0 | 1;
}

export function persistMeshtasticMessage(db: NodeSqliteDB, params: MeshtasticMessageRowParams) {
  const identity_id = clampMtMcIdentityId(params.identity_id) || OFFLINE_MESHTASTIC_IDENTITY_ID;
  const bindParams = {
    ...params,
    identity_id,
    offline_identity_id: OFFLINE_MESHTASTIC_IDENTITY_ID,
  };
  const inserted = db
    .prepareOnce(
      `INSERT OR IGNORE INTO messages (identity_id, sender_id, sender_name, payload, channel, timestamp, packet_id, status, error, emoji, reply_id, to_node, mqtt_status, received_via, reply_preview_text, reply_preview_sender, rx_hops, via_store_forward, radio_node_id, channel_key, received_at, mesh_beacon, local_outbound)
      VALUES (@identity_id, @sender_id, @sender_name, @payload, @channel, @timestamp, @packet_id, @status, @error, @emoji, @reply_id, @to_node, @mqtt_status, @received_via, @reply_preview_text, @reply_preview_sender, @rx_hops, @via_store_forward, @radio_node_id, @channel_key, @received_at, @mesh_beacon, @local_outbound)`,
    )
    .run(bindParams);
  return inserted.changes > 0 || params.packet_id == null || params.received_at == null
    ? inserted
    : db
        .prepareOnce(
          `UPDATE messages SET received_at=@received_at, identity_id = CASE WHEN identity_id = '' THEN @identity_id ELSE identity_id END WHERE ${mtMcIdentityMatchSql()} AND sender_id=@sender_id AND packet_id=@packet_id AND received_at IS NULL`,
        )
        .run(bindParams);
}

/** Scope one profile's Meshtastic message row(s); Home also matches unclaimed legacy `''` rows. */
function identityScopeBinds(identityId: string): {
  identity_id: string;
  offline_identity_id: string;
} {
  return {
    identity_id: clampMtMcIdentityId(identityId) || OFFLINE_MESHTASTIC_IDENTITY_ID,
    offline_identity_id: OFFLINE_MESHTASTIC_IDENTITY_ID,
  };
}

/**
 * Set delivery status for one profile's Meshtastic message(s) with this packet id
 * (IPC `db:updateMessageStatus`). Another profile can hold the same packet id.
 */
export function updateMeshtasticMessageStatusOn(
  db: NodeSqliteDB,
  identityId: string,
  packetId: number,
  status: string,
  error: string | null,
  mqttStatus?: string,
): { changes: number } {
  const scope = identityScopeBinds(identityId);
  if (mqttStatus !== undefined) {
    const run = db
      .prepareOnce(
        `UPDATE messages SET status = @status, error = @error, mqtt_status = @mqtt_status WHERE ${mtMcIdentityMatchSql()} AND packet_id = @packet_id`,
      )
      .run({ ...scope, status, error, mqtt_status: mqttStatus, packet_id: packetId });
    return { changes: Number(run.changes) };
  }
  const run = db
    .prepareOnce(
      `UPDATE messages SET status = @status, error = @error WHERE ${mtMcIdentityMatchSql()} AND packet_id = @packet_id`,
    )
    .run({ ...scope, status, error, packet_id: packetId });
  return { changes: Number(run.changes) };
}

/** Upgrade received_via to `both` for one profile (IPC `db:updateMessageReceivedVia`). */
export function updateMeshtasticMessageReceivedViaOn(
  db: NodeSqliteDB,
  identityId: string,
  packetId: number,
  rxHops: number | null,
  senderId?: number,
): { changes: number } {
  const scope = identityScopeBinds(identityId);
  if (senderId != null) {
    const run = db
      .prepareOnce(
        `UPDATE messages SET received_via = 'both', rx_hops = COALESCE(@rx_hops, rx_hops) WHERE ${mtMcIdentityMatchSql()} AND sender_id = @sender_id AND packet_id = @packet_id AND received_via != 'both'`,
      )
      .run({ ...scope, sender_id: senderId >>> 0, rx_hops: rxHops, packet_id: packetId });
    return { changes: Number(run.changes) };
  }
  const run = db
    .prepareOnce(
      `UPDATE messages SET received_via = 'both', rx_hops = COALESCE(@rx_hops, rx_hops) WHERE ${mtMcIdentityMatchSql()} AND packet_id = @packet_id AND received_via != 'both'`,
    )
    .run({ ...scope, rx_hops: rxHops, packet_id: packetId });
  return { changes: Number(run.changes) };
}

/**
 * Replace an optimistic temp packet_id with the real mesh id for one profile
 * (IPC `db:updateMessagePacketId`). Returns whether a row was updated; callers may delete the
 * orphan temp row when the real id already exists (RF echo race).
 */
export function updateMeshtasticMessagePacketIdOn(
  db: NodeSqliteDB,
  identityId: string,
  oldPacketId: number,
  newPacketId: number,
  senderId?: number,
): { changes: number } {
  const scope = identityScopeBinds(identityId);
  if (senderId != null) {
    const run = db
      .prepareOnce(
        `UPDATE messages SET packet_id = @new_packet_id WHERE ${mtMcIdentityMatchSql()} AND packet_id = @old_packet_id AND sender_id = @sender_id`,
      )
      .run({
        ...scope,
        new_packet_id: newPacketId,
        old_packet_id: oldPacketId,
        sender_id: senderId,
      });
    return { changes: Number(run.changes) };
  }
  const run = db
    .prepareOnce(
      `UPDATE messages SET packet_id = @new_packet_id WHERE ${mtMcIdentityMatchSql()} AND packet_id = @old_packet_id`,
    )
    .run({ ...scope, new_packet_id: newPacketId, old_packet_id: oldPacketId });
  return { changes: Number(run.changes) };
}

/** Delete a failed outbound Meshtastic row by packet id within one profile. */
export function deleteFailedMeshtasticOutboundOn(
  db: NodeSqliteDB,
  identityId: string,
  packetId: number,
): { changes: number } {
  const scope = identityScopeBinds(identityId);
  const run = db
    .prepareOnce(
      `DELETE FROM messages WHERE ${mtMcIdentityMatchSql()} AND packet_id = @packet_id AND status = 'failed'`,
    )
    .run({ ...scope, packet_id: packetId });
  return { changes: Number(run.changes) };
}

/** Delete an orphan optimistic temp packet_id row within one profile after a UNIQUE clash. */
export function deleteMeshtasticMessageByPacketIdOn(
  db: NodeSqliteDB,
  identityId: string,
  packetId: number,
): { changes: number } {
  const scope = identityScopeBinds(identityId);
  const run = db
    .prepareOnce(`DELETE FROM messages WHERE ${mtMcIdentityMatchSql()} AND packet_id = @packet_id`)
    .run({ ...scope, packet_id: packetId });
  return { changes: Number(run.changes) };
}
