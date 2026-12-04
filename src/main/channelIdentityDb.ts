/**
 * SQLite helpers for channel identity keys (`src/shared/channelIdentityKey.ts`): stamping this
 * radio's unkeyed group-channel rows, and key-aware channel clears.
 *
 * Null-radio history stays unkeyed. Assigning it to the first tracked radio misfiles rows when
 * two radios were used or after a radio swap, and a later keyed clear would delete them.
 *
 * Failure point: each helper runs inside one transaction; a thrown statement rolls back the batch
 * and the caller's IPC handler logs it via finishDbIpcHandler.
 */
import { type ChannelIdentityProtocol, isChannelIdentityKey } from '../shared/channelIdentityKey';
import type { NodeSqliteDB } from './db-compat';
import { MESHCORE_MESSAGE_CHANNEL_SQL } from './meshcoreMessageChannel';
import { mtMcIdentityMatchSql, offlineIdentityIdForMtMcProtocol } from './mtMcIdentityDb';

export interface ChannelKeyBackfillEntry {
  index: number;
  key: string;
}

/** Group-channel rows only (DMs and room posts never carry a channel key). */
const MESHTASTIC_BROADCAST_SQL = '(to_node IS NULL OR to_node = 0 OR to_node = 4294967295)';

function tableSql(protocol: ChannelIdentityProtocol): { table: string; channelSql: string } {
  return protocol === 'meshcore'
    ? { table: 'meshcore_messages', channelSql: MESHCORE_MESSAGE_CHANNEL_SQL }
    : {
        table: 'messages',
        channelSql: `CASE WHEN ${MESHTASTIC_BROADCAST_SQL} THEN channel ELSE -1 END`,
      };
}

/**
 * Stamp unkeyed group-channel rows whose `radio_node_id` is already `radioNodeId` with the key
 * now in that slot. Rows from other radios, and rows with no radio, stay unkeyed.
 */
export function backfillChannelKeys(
  db: NodeSqliteDB,
  protocol: ChannelIdentityProtocol,
  radioNodeId: number,
  entries: readonly ChannelKeyBackfillEntry[],
): { changes: number } {
  const { table, channelSql } = tableSql(protocol);
  const scoped = db.prepareOnce(
    `UPDATE ${table} SET channel_key = ? ` +
      `WHERE channel_key IS NULL AND radio_node_id = ? AND ${channelSql} = ?`,
  );
  let changes = 0;
  db.transaction(() => {
    for (const { index, key } of entries) {
      changes += Number(scoped.run(key, radioNodeId, index).changes);
    }
  })();
  return { changes };
}

/**
 * Meshtastic per-channel clear. DMs are stored with a channel index, so a missing key deletes
 * nothing rather than every row in that slot.
 */
export function clearMeshtasticMessagesByChannel(
  db: NodeSqliteDB,
  identityId: string,
  channelIndex: number,
  radioNodeId: number,
  channelKey: unknown,
): { changes: number } {
  if (!isChannelIdentityKey(channelKey)) return { changes: 0 };
  return clearChannelMessagesByKey(
    db,
    'meshtastic',
    identityId,
    channelIndex,
    radioNodeId,
    channelKey,
  );
}

/**
 * Delete one profile's channel history: every row carrying `channelKey`, plus unkeyed rows in
 * `channelIndex` that belong to this radio (or to no radio). Rows keyed to a different channel,
 * and rows in another profile, are kept. `identity_id = ''` matches only the offline id.
 */
export function clearChannelMessagesByKey(
  db: NodeSqliteDB,
  protocol: ChannelIdentityProtocol,
  identityId: string,
  channelIndex: number,
  radioNodeId: number,
  channelKey: string,
): { changes: number } {
  const { table, channelSql } = tableSql(protocol);
  const result = db
    .prepareOnce(
      `DELETE FROM ${table} WHERE ${mtMcIdentityMatchSql()} AND (` +
        `channel_key = @channel_key OR (channel_key IS NULL AND ${channelSql} = @channel_index ` +
        'AND (radio_node_id IS NULL OR radio_node_id = @radio_node_id)))',
    )
    .run({
      identity_id: identityId,
      offline_identity_id: offlineIdentityIdForMtMcProtocol(protocol),
      channel_key: channelKey,
      channel_index: channelIndex,
      radio_node_id: radioNodeId > 0 ? radioNodeId : -1,
    });
  return { changes: Number(result.changes) };
}
