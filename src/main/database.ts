import { app } from 'electron';
import fs from 'fs';
import path from 'path';

import { maxQueryableChatReceiptMs, SQL_CHAT_RECEIPT_ORDER_MS } from '../shared/chatReceiptDbOrder';
import { normalizeLastHeardToUnixSec } from '../shared/lastHeardUnits';
import {
  parseMeshBeaconMessageMeta,
  serializeMeshBeaconMessageMeta,
} from '../shared/meshBeaconMessage';
import { meshcoreContactsAgeCutoffSec } from '../shared/meshcoreContactAgeCutoff';
import {
  MESHCORE_CONTACT_TYPE_ROOM,
  MESHCORE_ROOM_MESSAGE_CHANNEL,
} from '../shared/meshcoreContactHwLabels';
import { MESHCORE_LAST_ADVERT_MIN_PLAUSIBLE_SEC } from '../shared/meshcoreLastAdvertPlausible';
import {
  MESHCORE_PATH_HISTORY_GLOBAL_ROW_LIMIT,
  MESHCORE_PATH_HISTORY_PER_NODE_ROW_LIMIT,
} from '../shared/meshcorePathHistoryLimits';
import type { MeshProtocol } from '../shared/meshProtocol';
import {
  OFFLINE_MESHCORE_IDENTITY_ID,
  OFFLINE_MESHTASTIC_IDENTITY_ID,
} from '../shared/offlineProtocolIdentityIds';
import { escapeSqlLikePattern } from '../shared/sqlLikeEscape';
import { MS_PER_DAY } from '../shared/timeConstants';
import { NodeSqliteDB } from './db-compat';
import {
  CANONICAL_CREATE_ALL_DDL,
  CURRENT_SCHEMA_VERSION,
  DatabaseSchemaTooNewError,
  isDatabaseSchemaTooNewError,
  runSchemaUpgrade,
} from './db-schema-sync';
import { confirmDatabaseSchemaUpgrade } from './fatal-startup-dialog';
import {
  saveNodeRowViaSibling,
  saveNodesBatchViaSibling,
  toNodeUpsertParamsViaSibling,
} from './loadNodeUpsert';
import { sanitizeLogMessage } from './log-service';
import { MESHCORE_MESSAGE_CHANNEL_SQL } from './meshcoreMessageChannel';
import { buildFtsMatchQuery, isMessageFtsReady } from './messageFts';
import { clampMtMcIdentityId, mtMcIdentityMatchSqlPositional } from './mtMcIdentityDb';
import type { NodeUpsertParams } from './nodeUpsert';

/** Cap for a single `nodes.path` JSON blob on `db:saveNode(s)`. */
export const DB_SAVE_NODE_PATH_MAX_BYTES = 16 * 1024;
/** Hard cap for one `db:saveNodes` transaction (3×1000 + RF headroom). */
export const MAX_SAVE_NODES_BATCH = 8000;

export type { NodeUpsertParams };

/** Re-export for callers/tests that track the on-disk `user_version`. */
export { CURRENT_SCHEMA_VERSION, DatabaseSchemaTooNewError, isDatabaseSchemaTooNewError };

/** Thrown when the user declines an irreversible schema upgrade at startup. */
export class DatabaseSchemaUpgradeDeclinedError extends Error {
  readonly code = 'DB_SCHEMA_UPGRADE_DECLINED' as const;
  readonly fromVersion: number;
  readonly toVersion: number;

  constructor(fromVersion: number, toVersion: number) {
    super(
      `[db] Schema upgrade from v${fromVersion} to v${toVersion} declined; database left unchanged`,
    );
    this.name = 'DatabaseSchemaUpgradeDeclinedError';
    this.fromVersion = fromVersion;
    this.toVersion = toVersion;
  }
}

export function isDatabaseSchemaUpgradeDeclinedError(
  err: unknown,
): err is DatabaseSchemaUpgradeDeclinedError {
  return err instanceof DatabaseSchemaUpgradeDeclinedError;
}

/** Thrown when mergeDatabase rejects the source path before opening SQLite. */
export class MergeSourceInvalidError extends Error {
  readonly code = 'MERGE_SOURCE_INVALID' as const;

  constructor(message: string) {
    super(message);
    this.name = 'MergeSourceInvalidError';
  }
}

function isMergeSourceInvalidError(err: unknown): err is MergeSourceInvalidError {
  return err instanceof MergeSourceInvalidError;
}

let db: NodeSqliteDB | null = null;
let dbClosed = false;
/** True when this launch found no schema in the database file (a fresh install). */
let databaseCreatedThisLaunch = false;

/** Whether `initDatabase` found an empty database (no schema yet) on this launch. */
export function wasDatabaseCreatedThisLaunch(): boolean {
  return databaseCreatedThisLaunch;
}

export const DATABASE_CLOSED_MESSAGE = '[db] Database is closed';

export function getDatabasePath(): string {
  return path.join(app.getPath('userData'), 'mesh-client.db');
}

export function isDatabaseClosed(): boolean {
  return dbClosed;
}

export function initDatabase(): void {
  if (dbClosed) {
    throw new Error(DATABASE_CLOSED_MESSAGE);
  }
  if (db) return;
  const dbPath = getDatabasePath();

  const dbDir = path.dirname(dbPath);
  try {
    fs.accessSync(dbDir, fs.constants.W_OK);
  } catch {
    throw new Error(
      `Database directory is not writable: ${dbDir}\n` +
        `Check folder permissions for your OS user account.`,
    );
  }

  let candidate: NodeSqliteDB | null = null;
  try {
    candidate = new NodeSqliteDB(dbPath);

    // Confirm irreversible upgrades before any writable DB configuration (chmod / WAL / sync).
    const userVersion = candidate.pragma('user_version', { simple: true }) as number;
    const createdThisLaunch = userVersion === 0;
    if (userVersion > 0 && userVersion < CURRENT_SCHEMA_VERSION) {
      if (!confirmDatabaseSchemaUpgrade(userVersion, CURRENT_SCHEMA_VERSION)) {
        throw new DatabaseSchemaUpgradeDeclinedError(userVersion, CURRENT_SCHEMA_VERSION);
      }
    }

    // Restrict DB file to owner-only access (no-op on Windows)
    try {
      fs.chmodSync(dbPath, 0o600);
    } catch (e) {
      console.debug(
        '[db] chmod failed (non-fatal, expected on Windows):',
        e instanceof Error ? e.message : e,
      ); // log-injection-ok OS-level error from fs.chmodSync, not user input
    }
    candidate.pragma('journal_mode = WAL');
    candidate.pragma('synchronous = NORMAL');
    candidate.pragma('busy_timeout = 5000');
    candidate.pragma('foreign_keys = ON');
    // Larger mmap helps cold hydrate reads; keep modest for constrained hosts.
    candidate.pragma('mmap_size = 268435456');

    const active = candidate;
    const setup = active.transaction(() => {
      const cur = active.pragma('user_version', { simple: true }) as number;
      if (cur === 0) {
        createBaseTablesOn(active);
        active.pragma(`user_version = ${CURRENT_SCHEMA_VERSION}`);
      }
      runSchemaUpgrade(active);
    });
    setup();
    // Repair rows accumulated under older global-margin behavior before any hydrating read.
    // A cleanup failure must not prevent the window from opening; retry on next launch/upsert.
    try {
      pruneMeshcorePathHistoryGlobalOn(active);
    } catch (error) {
      console.warn(
        'mcL1669 [db] path trim failed:',
        sanitizeLogMessage(error instanceof Error ? error.message : String(error)),
      );
    }

    db = candidate;
    databaseCreatedThisLaunch = createdThisLaunch;
    candidate = null;

    const version = db.pragma('user_version', { simple: true });
    console.debug(
      `[db] Database initialized at ${sanitizeLogMessage(dbPath)} (user_version = ${version})`,
    );
  } catch (error) {
    if (candidate) {
      try {
        candidate.close();
      } catch (closeErr) {
        console.debug(
          '[db] close after init failure failed (non-fatal):',
          sanitizeLogMessage(closeErr instanceof Error ? closeErr.message : String(closeErr)),
        );
      }
    }
    db = null;
    databaseCreatedThisLaunch = false;
    if (isDatabaseSchemaUpgradeDeclinedError(error)) {
      console.debug(
        '[db] Schema upgrade declined; database left unchanged:',
        sanitizeLogMessage(error.message),
      );
      throw error;
    }
    console.error(
      'mcL0012 [db] Database init failed:',
      sanitizeLogMessage(error instanceof Error ? error.message : String(error)),
    );
    throw error;
  }
}

export function getDatabase(): NodeSqliteDB {
  if (dbClosed) {
    throw new Error(DATABASE_CLOSED_MESSAGE);
  }
  if (!db) initDatabase();
  if (!db) throw new Error('[db] Database failed to initialize');
  return db;
}

/** Returns null after {@link closeDatabase} instead of throwing (shutdown IPC no-op). */
export function getDatabaseIfOpen(): NodeSqliteDB | null {
  if (dbClosed) return null;
  if (!db) initDatabase();
  return db;
}

export type PositionPruneExemptNodeIds =
  ReadonlySet<string | number> | readonly (string | number)[];

/** Upper bound on exempt ids accepted per prune call (IPC payload guard). */
export const MAX_POSITION_PRUNE_EXEMPT_IDS = 10_000;

/**
 * Normalize exempt node ids to uint32 `position_history.node_id` values.
 * Accepts numbers, decimal strings, `!hex` (Meshtastic) and `0x` hex; drops anything else.
 */
export function normalizePositionPruneExemptNodeIds(
  exempt: PositionPruneExemptNodeIds | null | undefined,
): number[] {
  if (!exempt) return [];
  const out = new Set<number>();
  for (const raw of exempt) {
    if (out.size >= MAX_POSITION_PRUNE_EXEMPT_IDS) break;
    let n: number | null = null;
    if (typeof raw === 'number') {
      n = Number.isInteger(raw) && raw > 0 && raw <= 0xffffffff ? raw : null;
    } else if (typeof raw === 'string') {
      const s = raw.trim().toLowerCase();
      const hex = /^(?:!|0x)([0-9a-f]{1,8})$/.exec(s);
      if (hex?.[1]) n = parseInt(hex[1], 16);
      else if (/^\d{1,10}$/.test(s)) n = Number(s);
      if (n != null && (n <= 0 || n > 0xffffffff)) n = null;
    }
    if (n != null) out.add(n);
  }
  return [...out];
}

/** Validate an untrusted IPC exempt-ids argument; non-arrays become `undefined`. */
export function sanitizeExemptNodeIdsArg(value: unknown): (string | number)[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value
    .slice(0, MAX_POSITION_PRUNE_EXEMPT_IDS)
    .filter((v): v is string | number => typeof v === 'string' || typeof v === 'number');
}

export function prunePositionHistoryOn(
  d: NodeSqliteDB,
  days: number,
  exemptNodeIds?: PositionPruneExemptNodeIds | null,
): number {
  const cutoff = Date.now() - days * MS_PER_DAY;
  const exempt = normalizePositionPruneExemptNodeIds(exemptNodeIds);
  if (exempt.length === 0) {
    return Number(
      d.prepareOnce('DELETE FROM position_history WHERE recorded_at < ?').run(cutoff).changes,
    );
  }
  const result = d
    .prepareOnce(
      `DELETE FROM position_history
       WHERE recorded_at < ?
         AND node_id NOT IN (SELECT value FROM json_each(?))`,
    )
    .run(cutoff, JSON.stringify(exempt));
  return Number(result.changes);
}

export function prunePositionHistory(
  days: number,
  exemptNodeIds?: PositionPruneExemptNodeIds | null,
): number {
  return prunePositionHistoryOn(getDatabase(), days, exemptNodeIds);
}

/** Keep only the newest `maxPerNode` rows per node_id (matches in-memory cap). */
export function prunePositionHistoryPerNodeOn(
  d: NodeSqliteDB,
  maxPerNode: number,
  exemptNodeIds?: PositionPruneExemptNodeIds | null,
): number {
  if (maxPerNode < 1) return 0;
  const exempt = normalizePositionPruneExemptNodeIds(exemptNodeIds);
  const keepNewest = `id NOT IN (
         SELECT id FROM (
           SELECT id,
             ROW_NUMBER() OVER (PARTITION BY node_id ORDER BY recorded_at DESC, id DESC) AS rn
           FROM position_history
         )
         WHERE rn <= ?
       )`;
  if (exempt.length === 0) {
    return Number(
      d.prepareOnce(`DELETE FROM position_history WHERE ${keepNewest}`).run(maxPerNode).changes,
    );
  }
  const result = d
    .prepareOnce(
      `DELETE FROM position_history
       WHERE ${keepNewest}
         AND node_id NOT IN (SELECT value FROM json_each(?))`,
    )
    .run(maxPerNode, JSON.stringify(exempt));
  return Number(result.changes);
}

export function prunePositionHistoryPerNode(
  maxPerNode: number,
  exemptNodeIds?: PositionPruneExemptNodeIds | null,
): number {
  return prunePositionHistoryPerNodeOn(getDatabase(), maxPerNode, exemptNodeIds);
}

/**
 * Delete room BBS rows for the given room-server node ids (FTS triggers keep search in sync).
 * With `identityId`, only that mesh profile's rows go; without it, every profile's rows go
 * (the automatic prunes, whose candidates already hold no stored posts in any profile).
 */
export function deleteMeshcoreMessagesForRoomServerIds(
  d: NodeSqliteDB,
  roomServerIds: readonly number[],
  legacyDmShaped = false,
  identityId?: string,
): number {
  if (roomServerIds.length === 0) return 0;
  const scope = identityId ? `${mtMcIdentityMatchSqlPositional()} AND ` : '';
  const scopeBinds = identityId ? meshcoreIdentityBinds(identityId) : [];
  let deleted = 0;
  const stmt = d.prepareOnce(`DELETE FROM meshcore_messages WHERE ${scope}room_server_id = ?`);
  for (const id of roomServerIds) {
    deleted += Number(stmt.run(...scopeBinds, id).changes);
  }
  if (legacyDmShaped) {
    const legacy = d.prepareOnce(
      `DELETE FROM meshcore_messages WHERE ${scope}room_server_id IS NULL AND (sender_id = ? OR to_node = ?)`,
    );
    for (const id of roomServerIds) {
      deleted += Number(legacy.run(...scopeBinds, id, id).changes);
    }
  }
  return deleted;
}

function meshcoreSweepIdentityId(raw: string): string {
  return clampMtMcIdentityId(raw) || OFFLINE_MESHCORE_IDENTITY_ID;
}

/** One profile's room posts whose own room contact row is gone. `identity_id = ''` is the offline bucket. */
export function deleteOrphanMeshcoreRoomMessagesOn(d: NodeSqliteDB, identityId: string): number {
  const id = meshcoreSweepIdentityId(identityId);
  const binds = meshcoreIdentityBinds(id);
  const result = d
    .prepareOnce(
      `DELETE FROM meshcore_messages WHERE ${mtMcIdentityMatchSqlPositional('meshcore_messages.identity_id')} ` +
        'AND room_server_id IS NOT NULL AND NOT EXISTS (' +
        'SELECT 1 FROM meshcore_contacts WHERE contact_type = ? AND node_id = meshcore_messages.room_server_id AND ' +
        `${mtMcIdentityMatchSqlPositional('meshcore_contacts.identity_id')})`,
    )
    .run(...binds, MESHCORE_CONTACT_TYPE_ROOM, ...binds);
  return Number(result.changes);
}

/** One profile's room posts whose own room contact row is gone. */
export function deleteOrphanMeshcoreRoomMessages(identityId: string): number {
  return deleteOrphanMeshcoreRoomMessagesOn(getDatabase(), identityId);
}

/**
 * Delete one MeshCore contact and its room BBS rows atomically (FTS stays in sync via triggers).
 * Returns SQLite `changes` for the contact row delete.
 */
export function deleteMeshcoreContactOn(
  d: NodeSqliteDB,
  identityId: string,
  nodeId: number,
): { changes: number } {
  return d.transaction(() => {
    const scope = meshcoreContactScope(identityId);
    const row = d
      .prepareOnce(`SELECT contact_type FROM meshcore_contacts WHERE ${scope.sql} AND node_id = ?`)
      .get<{ contact_type: number }>(...scope.binds, nodeId);
    deleteMeshcoreMessagesForRoomServerIds(
      d,
      [nodeId],
      row?.contact_type === MESHCORE_CONTACT_TYPE_ROOM,
      identityId,
    );
    const result = d
      .prepareOnce(`DELETE FROM meshcore_contacts WHERE ${scope.sql} AND node_id = ?`)
      .run(...scope.binds, nodeId);
    deleteOrphanMeshcoreRoomMessagesOn(d, identityId);
    return { changes: Number(result.changes) };
  })();
}

function selectRoomContactIdsMatching(d: NodeSqliteDB, sql: string, params: unknown[]): number[] {
  const rows = d.prepareOnce(sql).all<{ node_id: number }>(...params);
  return rows.map((r) => r.node_id);
}

/**
 * Cascade room BBS deletes around a contact-delete callback, then sweep orphans.
 * Pass `identityId` when the contacts being deleted belong to one mesh profile.
 */
function distinctMeshcoreContactIdentityIds(
  d: NodeSqliteDB,
  whereSql: string,
  params: readonly unknown[],
): string[] {
  const rows = d
    .prepareOnce(`SELECT DISTINCT identity_id FROM meshcore_contacts WHERE ${whereSql}`)
    .all<{ identity_id: string }>(...params);
  return rows.map((row) => row.identity_id);
}

function deleteMeshcoreContactsWithRoomMessageCascade(
  d: NodeSqliteDB,
  roomIds: readonly number[],
  deleteContacts: () => number,
  identityId?: string,
  changedIdentityIds?: readonly string[],
): number {
  return d.transaction(() => {
    deleteMeshcoreMessagesForRoomServerIds(d, roomIds, true, identityId);
    const deleted = deleteContacts();
    const sweeps = changedIdentityIds ?? (identityId ? [identityId] : []);
    for (const id of new Set(sweeps.map(meshcoreSweepIdentityId))) {
      deleteOrphanMeshcoreRoomMessagesOn(d, id);
    }
    return deleted;
  })();
}

/**
 * True for a contact with no stored room posts. The automatic prunes below skip contacts that
 * hold posts, as they skip favorites: pruning a Room contact deletes its whole post history, and
 * a room that has not advertised lately (or whose clock is wrong) still has posts worth keeping.
 * An explicit contact delete (`deleteMeshcoreContactOn`) still removes the posts.
 *
 * Older builds stored some room traffic the DM way (`room_server_id` NULL, the room as
 * `sender_id` or `to_node`). Hydration shows those rows as room posts only while the Room contact
 * exists (`repairMeshcoreMisfiledRoomDmMessages`), so a Room contact holding them is kept too.
 * The second clause runs its subquery for Room contacts only.
 */
const NO_STORED_ROOM_POSTS_SQL =
  '(NOT EXISTS (SELECT 1 FROM meshcore_messages WHERE meshcore_messages.room_server_id = meshcore_contacts.node_id)' +
  ` AND (meshcore_contacts.contact_type IS NOT ${MESHCORE_CONTACT_TYPE_ROOM}` +
  ' OR NOT EXISTS (SELECT 1 FROM meshcore_messages WHERE meshcore_messages.room_server_id IS NULL' +
  ' AND (meshcore_messages.sender_id = meshcore_contacts.node_id OR meshcore_messages.to_node = meshcore_contacts.node_id))))';

/**
 * Bulk-clear one mesh profile's non-favorited Room contacts and their BBS message rows
 * (IPC `db:clearMeshcoreRooms`).
 */
export function clearMeshcoreRoomsOn(d: NodeSqliteDB, identityId: string): { changes: number } {
  const scope = mtMcIdentityMatchSqlPositional();
  const binds = meshcoreIdentityBinds(identityId);
  const roomIds = selectRoomContactIdsMatching(
    d,
    `SELECT node_id FROM meshcore_contacts WHERE ${scope} AND contact_type = ? AND COALESCE(favorited, 0) = 0`,
    [...binds, MESHCORE_CONTACT_TYPE_ROOM],
  );
  const changes = deleteMeshcoreContactsWithRoomMessageCascade(
    d,
    roomIds,
    () =>
      Number(
        d
          .prepareOnce(
            `DELETE FROM meshcore_contacts WHERE ${scope} AND contact_type = ? AND COALESCE(favorited, 0) = 0`,
          )
          .run(...binds, MESHCORE_CONTACT_TYPE_ROOM).changes,
      ),
    identityId,
  );
  return { changes };
}

export function deleteMeshcoreContactsNeverAdvertisedOn(d: NodeSqliteDB): number {
  const where = `last_advert IS NULL AND (favorited IS NULL OR favorited = 0) AND ${NO_STORED_ROOM_POSTS_SQL}`;
  const changed = distinctMeshcoreContactIdentityIds(d, where, []);
  const roomIds = selectRoomContactIdsMatching(
    d,
    `SELECT node_id FROM meshcore_contacts WHERE contact_type = ? AND ${where}`,
    [MESHCORE_CONTACT_TYPE_ROOM],
  );
  return deleteMeshcoreContactsWithRoomMessageCascade(
    d,
    roomIds,
    () => Number(d.prepareOnce(`DELETE FROM meshcore_contacts WHERE ${where}`).run().changes),
    undefined,
    changed,
  );
}

export function deleteMeshcoreContactsNeverAdvertised(): number {
  return deleteMeshcoreContactsNeverAdvertisedOn(getDatabase());
}

export { meshcoreContactsAgeCutoffSec } from '../shared/meshcoreContactAgeCutoff';

export function deleteMeshcoreContactsByAgeOn(d: NodeSqliteDB, days: number): number {
  const cutoffSec = meshcoreContactsAgeCutoffSec(days);
  if (cutoffSec === null) return 0;
  const where = `last_advert IS NOT NULL AND last_advert >= ? AND last_advert < ? AND (favorited IS NULL OR favorited = 0) AND ${NO_STORED_ROOM_POSTS_SQL}`;
  const ageBinds = [MESHCORE_LAST_ADVERT_MIN_PLAUSIBLE_SEC, cutoffSec];
  const changed = distinctMeshcoreContactIdentityIds(d, where, ageBinds);
  const roomIds = selectRoomContactIdsMatching(
    d,
    `SELECT node_id FROM meshcore_contacts WHERE contact_type = ? AND ${where}`,
    [MESHCORE_CONTACT_TYPE_ROOM, ...ageBinds],
  );
  return deleteMeshcoreContactsWithRoomMessageCascade(
    d,
    roomIds,
    () =>
      Number(
        d.prepareOnce(`DELETE FROM meshcore_contacts WHERE ${where}`).run(...ageBinds).changes,
      ),
    undefined,
    changed,
  );
}

export function deleteMeshcoreContactsByAge(days: number): number {
  return deleteMeshcoreContactsByAgeOn(getDatabase(), days);
}

export function pruneMeshcoreContactsByCount(maxCount: number): number {
  return pruneMeshcoreContactsByCountOn(getDatabase(), maxCount);
}

/**
 * Keep at most `maxCount` contacts **per `identity_id`**. Excess oldest non-favorited rows
 * without stored room posts are deleted so active-profile MQTT cannot prune another profile's
 * address book.
 */
export function pruneMeshcoreContactsByCountOn(d: NodeSqliteDB, maxCount: number): number {
  if (maxCount < 0) return 0;
  const doomed = d
    .prepareOnce(
      `WITH per_id AS (
         SELECT identity_id, COUNT(*) AS total FROM meshcore_contacts GROUP BY identity_id
       ),
       ranked_deletable AS (
         SELECT identity_id, node_id, contact_type,
           ROW_NUMBER() OVER (
             PARTITION BY identity_id
             ORDER BY CASE WHEN last_advert IS NULL OR last_advert < ? THEN 1 ELSE 0 END,
                      COALESCE(last_advert, 0) ASC
           ) AS rn
         FROM meshcore_contacts
         WHERE (favorited IS NULL OR favorited = 0) AND ${NO_STORED_ROOM_POSTS_SQL}
       )
       SELECT r.identity_id, r.node_id, r.contact_type
       FROM ranked_deletable r
       JOIN per_id p ON p.identity_id = r.identity_id
       WHERE p.total > ? AND r.rn <= (p.total - ?)`,
    )
    .all<{
      identity_id: string;
      node_id: number;
      contact_type: number;
    }>(MESHCORE_LAST_ADVERT_MIN_PLAUSIBLE_SEC, maxCount, maxCount);
  if (doomed.length === 0) return 0;
  const roomIds = doomed
    .filter((r) => r.contact_type === MESHCORE_CONTACT_TYPE_ROOM)
    .map((r) => r.node_id);
  const changed = doomed.map((r) => r.identity_id);
  return deleteMeshcoreContactsWithRoomMessageCascade(
    d,
    roomIds,
    () => {
      let deleted = 0;
      const delStmt = d.prepareOnce(
        'DELETE FROM meshcore_contacts WHERE identity_id = ? AND node_id = ?',
      );
      for (const row of doomed) {
        deleted += Number(delStmt.run(row.identity_id, row.node_id).changes);
      }
      return deleted;
    },
    undefined,
    changed,
  );
}

/**
 * A room post is a row the Rooms view loads (`MESHCORE_MESSAGE_CHANNEL_SQL` is the room channel).
 * `IS` is null-safe: a row with NULL `channel_idx` and no room id is a chat row, never skipped.
 */
const MESHCORE_ROOM_POST_SQL = `(${MESHCORE_MESSAGE_CHANNEL_SQL}) IS ${MESHCORE_ROOM_MESSAGE_CHANNEL}`;
const MESHCORE_CHAT_MESSAGE_SQL = `(${MESHCORE_MESSAGE_CHANNEL_SQL}) IS NOT ${MESHCORE_ROOM_MESSAGE_CHANNEL}`;

/**
 * Meshtastic message retention — keep the newest `cap` rows **per `identity_id`** so one
 * mesh-profile partition cannot evict another's history when global traffic is high.
 */
export function pruneMessagesByCountOn(d: NodeSqliteDB, cap: number): number {
  return Number(
    d
      .prepareOnce(
        `DELETE FROM messages WHERE id IN (
           SELECT id FROM (
             SELECT id,
                    ROW_NUMBER() OVER (
                      PARTITION BY identity_id
                      ORDER BY ${SQL_CHAT_RECEIPT_ORDER_MS} DESC, id DESC
                    ) AS rn
             FROM messages
           ) WHERE rn > @cap
         )`,
      )
      .run({ max_receipt: maxQueryableChatReceiptMs(), cap }).changes,
  );
}

/**
 * MeshCore message retention. Room posts and all other messages each keep their newest `cap`
 * rows **per `identity_id`**, so busy channel or DM traffic cannot push room history out, room
 * history stays bounded, and inactive mesh profiles are not pruned by the active identity's
 * traffic. Posts older builds stored as DMs stay with the chat rows: hydration loads them only
 * through the chat window. Protocol-specific: MeshCore Rooms only (RRC has its own retention).
 */
export function pruneMeshcoreMessagesByCountOn(
  d: NodeSqliteDB,
  cap: number,
): { chat: number; room: number } {
  const prunePool = (poolSql: string): number =>
    Number(
      d
        .prepareOnce(
          `DELETE FROM meshcore_messages WHERE ${poolSql} AND id IN (` +
            `SELECT id FROM (` +
            `SELECT id, ROW_NUMBER() OVER (` +
            `PARTITION BY identity_id ORDER BY ${SQL_CHAT_RECEIPT_ORDER_MS} DESC, id DESC` +
            `) AS rn FROM meshcore_messages WHERE ${poolSql}` +
            `) WHERE rn > @cap)`,
        )
        .run({ max_receipt: maxQueryableChatReceiptMs(), cap }).changes,
    );
  return d.transaction(() => ({
    chat: prunePool(MESHCORE_CHAT_MESSAGE_SQL),
    room: prunePool(MESHCORE_ROOM_POST_SQL),
  }))();
}

export interface MeshcoreContactUpsertParams {
  identity_id?: string;
  node_id: number;
  public_key: string;
  adv_name: string | null;
  contact_type: number;
  last_advert: number | null;
  adv_lat: number | null;
  adv_lon: number | null;
  last_snr: number | null;
  last_rssi: number | null;
  nickname: string | null;
  contact_flags: number;
  hops_away: number | null;
  on_radio: number | null;
  last_synced_from_radio: string | null;
}

const MESHCORE_CONTACT_UPSERT_SQL =
  'INSERT INTO meshcore_contacts ' +
  '(identity_id, node_id, public_key, adv_name, contact_type, last_advert, adv_lat, adv_lon, last_snr, last_rssi, favorited, nickname, contact_flags, hops_away, on_radio, last_synced_from_radio) ' +
  'VALUES (@identity_id, @node_id, @public_key, @adv_name, @contact_type, @last_advert, @adv_lat, @adv_lon, @last_snr, @last_rssi, 0, @nickname, @contact_flags, @hops_away, @on_radio, @last_synced_from_radio) ' +
  'ON CONFLICT(identity_id, node_id) DO UPDATE SET ' +
  // Never let a synthetic MCHT… placeholder (prefix 4d434854) clobber a real 32-byte pubkey
  // or its metadata. Inline the marker so source-extract tests can join string literals.
  "public_key = CASE WHEN excluded.public_key IS NOT NULL AND excluded.public_key != '' AND LENGTH(excluded.public_key) = 64 " +
  "AND NOT (lower(substr(excluded.public_key, 1, 8)) = '4d434854' " +
  "AND LENGTH(IFNULL(meshcore_contacts.public_key, '')) = 64 " +
  "AND lower(substr(meshcore_contacts.public_key, 1, 8)) != '4d434854') " +
  'THEN excluded.public_key ELSE meshcore_contacts.public_key END, ' +
  "adv_name = CASE WHEN lower(substr(IFNULL(excluded.public_key, ''), 1, 8)) = '4d434854' " +
  "AND LENGTH(IFNULL(meshcore_contacts.public_key, '')) = 64 " +
  "AND lower(substr(meshcore_contacts.public_key, 1, 8)) != '4d434854' " +
  "THEN meshcore_contacts.adv_name ELSE COALESCE(NULLIF(excluded.adv_name, ''), meshcore_contacts.adv_name) END, " +
  "contact_type = CASE WHEN lower(substr(IFNULL(excluded.public_key, ''), 1, 8)) = '4d434854' " +
  'THEN meshcore_contacts.contact_type ELSE COALESCE(excluded.contact_type, meshcore_contacts.contact_type) END, ' +
  'last_advert = CASE WHEN excluded.last_advert IS NOT NULL AND excluded.last_advert > 0 AND excluded.last_advert > COALESCE(meshcore_contacts.last_advert, 0) AND NOT (' +
  "lower(substr(IFNULL(excluded.public_key, ''), 1, 8)) = '4d434854' " +
  "AND LENGTH(IFNULL(meshcore_contacts.public_key, '')) = 64 " +
  "AND lower(substr(meshcore_contacts.public_key, 1, 8)) != '4d434854') " +
  'THEN excluded.last_advert ELSE meshcore_contacts.last_advert END, ' +
  'adv_lat = CASE WHEN excluded.adv_lat IS NOT NULL AND excluded.adv_lat != 0 AND NOT (' +
  "lower(substr(IFNULL(excluded.public_key, ''), 1, 8)) = '4d434854' " +
  "AND LENGTH(IFNULL(meshcore_contacts.public_key, '')) = 64 " +
  "AND lower(substr(meshcore_contacts.public_key, 1, 8)) != '4d434854') " +
  'THEN excluded.adv_lat ELSE meshcore_contacts.adv_lat END, ' +
  'adv_lon = CASE WHEN excluded.adv_lon IS NOT NULL AND excluded.adv_lon != 0 AND NOT (' +
  "lower(substr(IFNULL(excluded.public_key, ''), 1, 8)) = '4d434854' " +
  "AND LENGTH(IFNULL(meshcore_contacts.public_key, '')) = 64 " +
  "AND lower(substr(meshcore_contacts.public_key, 1, 8)) != '4d434854') " +
  'THEN excluded.adv_lon ELSE meshcore_contacts.adv_lon END, ' +
  "last_snr = CASE WHEN lower(substr(IFNULL(excluded.public_key, ''), 1, 8)) = '4d434854' " +
  "AND LENGTH(IFNULL(meshcore_contacts.public_key, '')) = 64 " +
  "AND lower(substr(meshcore_contacts.public_key, 1, 8)) != '4d434854' " +
  'THEN meshcore_contacts.last_snr ELSE COALESCE(excluded.last_snr, meshcore_contacts.last_snr) END, ' +
  "last_rssi = CASE WHEN lower(substr(IFNULL(excluded.public_key, ''), 1, 8)) = '4d434854' " +
  "AND LENGTH(IFNULL(meshcore_contacts.public_key, '')) = 64 " +
  "AND lower(substr(meshcore_contacts.public_key, 1, 8)) != '4d434854' " +
  'THEN meshcore_contacts.last_rssi ELSE COALESCE(excluded.last_rssi, meshcore_contacts.last_rssi) END, ' +
  'favorited = meshcore_contacts.favorited, ' +
  'nickname = COALESCE(excluded.nickname, meshcore_contacts.nickname), ' +
  "contact_flags = CASE WHEN lower(substr(IFNULL(excluded.public_key, ''), 1, 8)) = '4d434854' " +
  'THEN meshcore_contacts.contact_flags ELSE COALESCE(excluded.contact_flags, meshcore_contacts.contact_flags) END, ' +
  'hops_away = CASE WHEN excluded.hops_away IS NOT NULL AND (meshcore_contacts.hops_away IS NULL OR excluded.hops_away < meshcore_contacts.hops_away) THEN excluded.hops_away ELSE meshcore_contacts.hops_away END, ' +
  "on_radio = CASE WHEN lower(substr(IFNULL(excluded.public_key, ''), 1, 8)) = '4d434854' " +
  'THEN meshcore_contacts.on_radio ELSE COALESCE(excluded.on_radio, meshcore_contacts.on_radio) END, ' +
  "last_synced_from_radio = CASE WHEN lower(substr(IFNULL(excluded.public_key, ''), 1, 8)) = '4d434854' " +
  'THEN meshcore_contacts.last_synced_from_radio ELSE excluded.last_synced_from_radio END';

/**
 * Persist many MeshCore contacts in one SQLite transaction (radio sync hot path).
 * `identityId` is the mesh-profile bucket the batch belongs to: rows without their own
 * `identity_id` are saved under it, and the radio snapshot reset touches only it.
 */
export function saveMeshcoreContactsBatch(
  contacts: MeshcoreContactUpsertParams[],
  radioSnapshotBefore?: string,
  identityId?: string,
): number {
  return saveMeshcoreContactsBatchOn(getDatabase(), contacts, radioSnapshotBefore, identityId);
}

export function saveMeshcoreContactsBatchOn(
  d: NodeSqliteDB,
  contacts: MeshcoreContactUpsertParams[],
  radioSnapshotBefore?: string,
  identityId?: string,
): number {
  if (contacts.length === 0 && !radioSnapshotBefore) return 0;
  const stmt = d.prepareOnce(MESHCORE_CONTACT_UPSERT_SQL);
  const batchIdentity =
    clampMtMcIdentityId(identityId) ||
    clampMtMcIdentityId(contacts[0]?.identity_id) ||
    OFFLINE_MESHCORE_IDENTITY_ID;
  const identityForSnapshot = batchIdentity;
  const identityMatch = mtMcIdentityMatchSqlPositional();
  const run = d.transaction(() => {
    if (radioSnapshotBefore) {
      // Keep contact updates received after the snapshot began; rollback flags with upserts.
      d.prepareOnce(
        `UPDATE meshcore_contacts SET on_radio=0 WHERE ${identityMatch} AND ifnull(last_synced_from_radio,'')<?`,
      ).run(
        identityForSnapshot,
        identityForSnapshot,
        OFFLINE_MESHCORE_IDENTITY_ID,
        radioSnapshotBefore,
      );
    }
    for (const c of contacts) {
      stmt.run({
        ...c,
        identity_id: clampMtMcIdentityId(c.identity_id) || batchIdentity,
      });
    }
  });
  run();
  return contacts.length;
}

/** Positional binds for {@link mtMcIdentityMatchSqlPositional} on a MeshCore table. */
function meshcoreIdentityBinds(identityId: string): [string, string, string] {
  return [identityId, identityId, OFFLINE_MESHCORE_IDENTITY_ID];
}

/** Set a contact's favorite flag in one mesh profile (IPC `db:updateMeshcoreContactFavorited`). */
export function updateMeshcoreContactFavoritedOn(
  d: NodeSqliteDB,
  identityId: string,
  nodeId: number,
  favorited: boolean,
  publicKeyHex?: string | null,
): { changes: number } {
  const run = d
    .prepareOnce(
      `UPDATE meshcore_contacts SET favorited = ? WHERE ${mtMcIdentityMatchSqlPositional()} AND node_id = ?`,
    )
    .run(favorited ? 1 : 0, ...meshcoreIdentityBinds(identityId), nodeId);
  if (run.changes > 0) return { changes: Number(run.changes) };
  const hex = publicKeyHex?.replace(/\s/g, '') ?? '';
  if (!hex) {
    throw new Error(
      'db:updateMeshcoreContactFavorited: contact not in database; public_key required to create row',
    );
  }
  d.prepareOnce(
    `INSERT INTO meshcore_contacts (identity_id, node_id, public_key, favorited)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(identity_id, node_id) DO UPDATE SET favorited = excluded.favorited`,
  ).run(identityId, nodeId, hex, favorited ? 1 : 0);
  return { changes: 1 };
}

/** Delete one profile's non-favorited Repeater contacts (IPC `db:clearMeshcoreRepeaters`). */
export function clearMeshcoreRepeatersOn(d: NodeSqliteDB, identityId: string): { changes: number } {
  return {
    changes: Number(
      d
        .prepareOnce(
          `DELETE FROM meshcore_contacts WHERE ${mtMcIdentityMatchSqlPositional()} AND contact_type = 2 AND COALESCE(favorited, 0) = 0`,
        )
        .run(...meshcoreIdentityBinds(identityId)).changes,
    ),
  };
}

/** Mark one profile's contacts as not on the radio (IPC `db:markAllMeshcoreContactsOffRadio`). */
export function markAllMeshcoreContactsOffRadioOn(
  d: NodeSqliteDB,
  identityId: string,
): { changes: number } {
  return {
    changes: Number(
      d
        .prepareOnce(
          `UPDATE meshcore_contacts SET on_radio = 0 WHERE ${mtMcIdentityMatchSqlPositional()}`,
        )
        .run(...meshcoreIdentityBinds(identityId)).changes,
    ),
  };
}

/**
 * Clear All Local Data: delete every mesh profile's chat history for one protocol in one
 * transaction (IPC `db:clearAllProfilesChatHistory`). Meshtastic → `messages`; MeshCore →
 * messages+contacts; MeshCom → messages+contacts; Reticulum → LXMF + RRC messages and
 * destinations. The per-profile clears are `db:clearMessages` and friends.
 *
 * Reticulum callers must also clear the sidecar LXMF contact list (same delete as
 * `clearAllContacts`) and advance the inbound catch-up watermark before/around this wipe
 * so Start cannot restore cleared mail — see AppPanel clearAllLocalData.
 */
export function clearAllProfilesChatHistoryOn(
  d: NodeSqliteDB,
  protocol: MeshProtocol,
): { changes: number } {
  return d.transaction(() => {
    if (protocol === 'meshtastic') {
      return { changes: Number(d.prepareOnce('DELETE FROM messages').run().changes) };
    }
    if (protocol === 'meshcore') {
      const messages = Number(d.prepareOnce('DELETE FROM meshcore_messages').run().changes);
      const contacts = Number(d.prepareOnce('DELETE FROM meshcore_contacts').run().changes);
      return { changes: messages + contacts };
    }
    if (protocol === 'meshcom') {
      const messages = Number(d.prepareOnce('DELETE FROM meshcom_messages').run().changes);
      const contacts = Number(d.prepareOnce('DELETE FROM meshcom_contacts').run().changes);
      return { changes: messages + contacts };
    }
    const messages = Number(d.prepareOnce('DELETE FROM reticulum_messages').run().changes);
    const rrc = Number(d.prepareOnce('DELETE FROM rrc_messages').run().changes);
    const destinations = Number(d.prepareOnce('DELETE FROM reticulum_destinations').run().changes);
    return { changes: messages + rrc + destinations };
  })();
}

/**
 * `WHERE` prefix and binds that keep a MeshCore contact write inside one mesh profile (Home also
 * matches rows saved before identities existed).
 */
function meshcoreContactScope(identityId: string): { sql: string; binds: string[] } {
  return { sql: mtMcIdentityMatchSqlPositional(), binds: meshcoreIdentityBinds(identityId) };
}

/** Last RF transport codes of one profile's contact (IPC `db:updateMeshcoreContactRfTransport`). */
export function updateMeshcoreContactRfTransportOn(
  d: NodeSqliteDB,
  identityId: string,
  nodeId: number,
  transportScope: number | null,
  transportReturn: number | null,
): { changes: number } {
  const scope = meshcoreContactScope(identityId);
  const run = d
    .prepareOnce(
      `UPDATE meshcore_contacts SET last_rf_transport_scope = ?, last_rf_transport_return = ? WHERE ${scope.sql} AND node_id = ?`,
    )
    .run(transportScope, transportReturn, ...scope.binds, nodeId);
  return { changes: Number(run.changes) };
}

/** Set one profile's nickname for a contact (IPC `db:updateMeshcoreContactNickname`). */
export function updateMeshcoreContactNicknameOn(
  d: NodeSqliteDB,
  identityId: string,
  nodeId: number,
  nickname: string | null,
): { changes: number } {
  const scope = meshcoreContactScope(identityId);
  const run = d
    .prepareOnce(`UPDATE meshcore_contacts SET nickname = ? WHERE ${scope.sql} AND node_id = ?`)
    .run(nickname, ...scope.binds, nodeId);
  return { changes: Number(run.changes) };
}

/**
 * Advert time, position and (when `advName` is not undefined) name of one profile's contact
 * (IPC `db:updateMeshcoreContactAdvert`). `lastAdvert` and the coordinates are already sanitized.
 */
export function updateMeshcoreContactAdvertOn(
  d: NodeSqliteDB,
  identityId: string,
  nodeId: number,
  lastAdvert: number | null,
  advLat: number | null,
  advLon: number | null,
  advName?: string | null,
): { changes: number } {
  const scope = meshcoreContactScope(identityId);
  // Monotonic: a rebooted repeater with a reset RTC must not drag last_advert backwards.
  const lastAdvertSql =
    'last_advert = CASE WHEN ? IS NOT NULL AND ? > COALESCE(last_advert, 0) THEN ? ELSE last_advert END';
  const nameSql = advName !== undefined ? ', adv_name = ?' : '';
  const nameBinds = advName !== undefined ? [advName] : [];
  const run = d
    .prepareOnce(
      `UPDATE meshcore_contacts SET ${lastAdvertSql}, adv_lat = ?, adv_lon = ?${nameSql} WHERE ${scope.sql} AND node_id = ?`,
    )
    .run(lastAdvert, lastAdvert, lastAdvert, advLat, advLon, ...nameBinds, ...scope.binds, nodeId);
  return { changes: Number(run.changes) };
}

/** Forget one profile's advert time (and position) for a contact (IPC `db:forgetMeshcoreContactAdvert`). */
export function forgetMeshcoreContactAdvertOn(
  d: NodeSqliteDB,
  identityId: string,
  nodeId: number,
  clearPosition: boolean,
): { changes: number } {
  const scope = meshcoreContactScope(identityId);
  const set = clearPosition
    ? 'last_advert = NULL, adv_lat = NULL, adv_lon = NULL'
    : 'last_advert = NULL';
  const run = d
    .prepareOnce(`UPDATE meshcore_contacts SET ${set} WHERE ${scope.sql} AND node_id = ?`)
    .run(...scope.binds, nodeId);
  return { changes: Number(run.changes) };
}

/** Set one profile's contact type for a contact (IPC `db:updateMeshcoreContactType`). */
export function updateMeshcoreContactTypeOn(
  d: NodeSqliteDB,
  identityId: string,
  nodeId: number,
  contactType: number,
): { changes: number } {
  const scope = meshcoreContactScope(identityId);
  const run = d
    .prepareOnce(`UPDATE meshcore_contacts SET contact_type = ? WHERE ${scope.sql} AND node_id = ?`)
    .run(contactType, ...scope.binds, nodeId);
  return { changes: Number(run.changes) };
}

/**
 * Last SNR/RSSI, best hops and newest advert time of one profile's contact
 * (IPC `db:updateMeshcoreContactLastRf`). `timestamp` is already sanitized.
 */
export function updateMeshcoreContactLastRfOn(
  d: NodeSqliteDB,
  identityId: string,
  nodeId: number,
  lastSnr: number,
  lastRssi: number,
  hops: number | null,
  timestamp: number | null,
): { changes: number } {
  const scope = meshcoreContactScope(identityId);
  const run = d
    .prepareOnce(
      'UPDATE meshcore_contacts SET ' +
        'last_snr = ?, ' +
        'last_rssi = ?, ' +
        'hops_away = CASE WHEN ? IS NOT NULL AND (hops_away IS NULL OR ? < hops_away) THEN ? ELSE hops_away END, ' +
        'last_advert = CASE WHEN ? IS NOT NULL AND ? > COALESCE(last_advert, 0) THEN ? ELSE last_advert END ' +
        `WHERE ${scope.sql} AND node_id = ?`,
    )
    .run(
      lastSnr,
      lastRssi,
      hops,
      hops,
      hops,
      timestamp,
      timestamp,
      timestamp,
      ...scope.binds,
      nodeId,
    );
  return { changes: Number(run.changes) };
}

/**
 * Mark one profile's contacts with a public key as off the radio; returns how many changed
 * (IPC `db:offloadAllMeshcoreContacts`).
 */
export function offloadAllMeshcoreContactsOn(d: NodeSqliteDB, identityId: string): number {
  const scope = meshcoreContactScope(identityId);
  return Number(
    d
      .prepareOnce(
        `UPDATE meshcore_contacts SET on_radio = 0
         WHERE ${scope.sql} AND on_radio = 1 AND public_key IS NOT NULL AND public_key != ''`,
      )
      .run(...scope.binds).changes,
  );
}

/**
 * Mark one profile's contact with this public key (64 lowercase hex) as off the radio
 * (IPC `db:markMeshcoreContactOffRadio`, the CONTACT_DELETED push).
 */
export function markMeshcoreContactOffRadioOn(
  d: NodeSqliteDB,
  identityId: string,
  publicKeyHexLower: string,
): { changes: number } {
  const scope = meshcoreContactScope(identityId);
  const run = d
    .prepareOnce(
      `UPDATE meshcore_contacts SET on_radio = 0
       WHERE ${scope.sql} AND lower(public_key) = ? AND on_radio = 1`,
    )
    .run(...scope.binds, publicKeyHexLower);
  return { changes: Number(run.changes) };
}

/** How many of one profile's contacts are on the radio (IPC `db:getMeshcoreContactCount`). */
export function countMeshcoreContactsOnRadioOn(d: NodeSqliteDB, identityId: string): number {
  const scope = meshcoreContactScope(identityId);
  const row = d
    .prepareOnce(
      `SELECT COUNT(*) as cnt FROM meshcore_contacts WHERE ${scope.sql} AND on_radio = 1`,
    )
    .get<{ cnt: number }>(...scope.binds);
  return row?.cnt ?? 0;
}

/**
 * One profile's row for a contact, with its on-radio flag (IPC `db:getMeshcoreContactById`).
 * `identityId` null reads any profile's row: for a public-key lookup, where the node id is
 * derived from the key, every profile's row carries the same key.
 */
export function getMeshcoreContactByIdOn(
  d: NodeSqliteDB,
  identityId: string | null,
  nodeId: number,
): { node_id: number; public_key: string; on_radio: number } | undefined {
  const scope =
    identityId === null ? { sql: '1 = 1', binds: [] } : meshcoreContactScope(identityId);
  return d
    .prepareOnce(
      `SELECT node_id, public_key, on_radio FROM meshcore_contacts WHERE ${scope.sql} AND node_id = ?`,
    )
    .get<{ node_id: number; public_key: string; on_radio: number }>(...scope.binds, nodeId);
}

/**
 * Delete one profile's contacts that have no public key, except chat stub nodes in
 * `[stubIdMin, stubIdMax]` (IPC `db:deleteMeshcoreContactsWithoutPubkey`).
 */
export function deleteMeshcoreContactsWithoutPubkeyOn(
  d: NodeSqliteDB,
  identityId: string,
  stubIdMin: number,
  stubIdMax: number,
): { deleted: number; excludedStubCount: number } {
  const scope = meshcoreContactScope(identityId);
  const stubs = d
    .prepareOnce(
      `SELECT COUNT(*) as cnt FROM meshcore_contacts
       WHERE ${scope.sql} AND (public_key IS NULL OR public_key = '')
       AND node_id >= ? AND node_id <= ?`,
    )
    .get<{ cnt: number }>(...scope.binds, stubIdMin, stubIdMax);
  const result = d
    .prepareOnce(
      `DELETE FROM meshcore_contacts
       WHERE ${scope.sql} AND (public_key IS NULL OR public_key = '')
       AND NOT (node_id >= ? AND node_id <= ?)`,
    )
    .run(...scope.binds, stubIdMin, stubIdMax);
  return { deleted: Number(result.changes), excludedStubCount: stubs?.cnt ?? 0 };
}

/**
 * Set the status of one profile's MeshCore message(s) with this packet id
 * (IPC `db:updateMeshcoreMessageStatus`). Another profile can hold the same packet id.
 */
export function updateMeshcoreMessageStatusOn(
  d: NodeSqliteDB,
  identityId: string,
  packetId: number,
  status: string,
): { changes: number } {
  const scope = meshcoreContactScope(identityId);
  const run = d
    .prepareOnce(`UPDATE meshcore_messages SET status = ? WHERE ${scope.sql} AND packet_id = ?`)
    .run(status, ...scope.binds, packetId);
  return { changes: Number(run.changes) };
}

/**
 * Delete one unresolved room post (sender unknown) so a blocked-author replay cannot
 * return from SQLite. A resolved author row with the same body and timestamp stays.
 */
export function deleteUnresolvedMeshcoreRoomMessageOn(
  d: NodeSqliteDB,
  identityId: string,
  key: { roomServerId: number; timestamp: number; payload: string },
): { changes: number } {
  const scope = meshcoreContactScope(identityId);
  const run = d
    .prepareOnce(
      `DELETE FROM meshcore_messages
       WHERE ${scope.sql}
         AND room_server_id = ?
         AND timestamp = ?
         AND payload = ?
         AND channel_idx = ?
         AND (sender_id IS NULL OR sender_id = 0)
         AND (sender_name IS NULL OR sender_name = '' OR sender_name = 'Unknown')`,
    )
    .run(
      ...scope.binds,
      key.roomServerId,
      key.timestamp,
      key.payload,
      MESHCORE_ROOM_MESSAGE_CHANNEL,
    );
  return { changes: Number(run.changes) };
}

/** Delete a failed outbound MeshCore row by packet id within one profile. */
export function deleteFailedMeshcoreOutboundOn(
  d: NodeSqliteDB,
  identityId: string,
  packetId: number,
): { changes: number } {
  const scope = meshcoreContactScope(identityId);
  const run = d
    .prepareOnce(
      `DELETE FROM meshcore_messages WHERE ${scope.sql} AND packet_id = ? AND status = 'failed'`,
    )
    .run(...scope.binds, packetId);
  return { changes: Number(run.changes) };
}

/**
 * Set the status of one profile's MeshCore message by its natural key
 * (IPC `db:updateMeshcoreMessageStatusByKey`, room posts that carry no packet id).
 */
export function updateMeshcoreMessageStatusByKeyOn(
  d: NodeSqliteDB,
  identityId: string,
  key: { senderId: number; timestamp: number; channelIdx: number; payload: string },
  status: string,
): { changes: number } {
  const scope = meshcoreContactScope(identityId);
  const run = d
    .prepareOnce(
      `UPDATE meshcore_messages SET status = ?
       WHERE ${scope.sql} AND sender_id = ? AND timestamp = ? AND channel_idx = ? AND payload = ?`,
    )
    .run(status, ...scope.binds, key.senderId, key.timestamp, key.channelIdx, key.payload);
  return { changes: Number(run.changes) };
}

/** Map a MeshNode-shaped IPC payload via sibling `node-upsert.js` (out of measured index.js). */
export function toNodeUpsertParams(node: Record<string, unknown>): NodeUpsertParams {
  return toNodeUpsertParamsViaSibling(node);
}

/** Single-row nodes upsert (node:sqlite sync) via sibling chunk. */
export function saveNodeRow(params: NodeUpsertParams): unknown {
  return saveNodeRowViaSibling(getDatabase(), params);
}

/**
 * Persist many nodes in one transaction (WiFi NodeDB / reconnect burst).
 * Drop-not-abort: one bad row does not lose the rest of the dump.
 */
export function saveNodesBatch(nodes: NodeUpsertParams[]): { saved: number; dropped: number } {
  return saveNodesBatchViaSibling(getDatabase(), nodes);
}

function createBaseTablesOn(target: NodeSqliteDB): void {
  try {
    target.execScript(CANONICAL_CREATE_ALL_DDL);
  } catch (error) {
    console.error(
      'mcL0013 [db] createBaseTables failed',
      sanitizeLogMessage(error instanceof Error ? error.message : String(error)),
    );
    throw new Error(
      `Failed to create base tables: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/** Export DB to a file. Best-effort for very large databases; may take a long time with no progress callback. */
export function exportDatabase(destPath: string): void {
  getDatabase(); // Ensure singleton initialized before snapshot connection opens same path.
  const snapshot = new NodeSqliteDB(getDatabasePath(), { readonly: true });
  try {
    snapshot.pragma('busy_timeout = 5000');
    snapshot.backup(destPath);
  } finally {
    snapshot.close();
  }
}

const MAX_MERGE_FILE_BYTES = 500 * 1024 * 1024; // 500 MB

/**
 * Merge copies only `nodes` and `messages`. Other tables (including
 * `scheduled_broadcasts`) are intentionally not merged.
 */
export function mergeDatabase(sourcePath: string) {
  try {
    const stat = fs.statSync(sourcePath);
    if (!stat.isFile() || stat.size > MAX_MERGE_FILE_BYTES) {
      throw new MergeSourceInvalidError('Merge source must be a file under 500 MB');
    }
  } catch (err) {
    console.error(
      'mcL0014 [db] mergeDatabase failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
    if (isMergeSourceInvalidError(err)) throw err;
    throw new Error(
      `Cannot read merge source: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const targetDb = getDatabase();
  let sourceDb: NodeSqliteDB | undefined;

  try {
    sourceDb = new NodeSqliteDB(sourcePath, { readonly: true });

    const sourceVersion = sourceDb.pragma('user_version', { simple: true }) as number;
    if (sourceVersion > CURRENT_SCHEMA_VERSION) {
      throw new DatabaseSchemaTooNewError(sourceVersion, CURRENT_SCHEMA_VERSION);
    }

    return targetDb.transaction(() => {
      let nodesAdded = 0;
      let messagesAdded = 0;

      const insertNode = targetDb.prepare(`
        INSERT OR IGNORE INTO nodes (
          node_id, long_name, short_name, hw_model, snr, rssi, battery,
          last_heard, latitude, longitude, role, hops_away, via_mqtt,
          voltage, channel_utilization, air_util_tx, altitude
        ) VALUES (
          @node_id, @long_name, @short_name, @hw_model, @snr, @rssi, @battery,
          @last_heard, @latitude, @longitude, @role, @hops_away, @via_mqtt,
          @voltage, @channel_utilization, @air_util_tx, @altitude
        )
      `);

      // Merged rows keep their mesh profile; rows without one (older sources) go to Home.
      const checkMessage = targetDb.prepare(
        `SELECT 1 FROM messages WHERE ${mtMcIdentityMatchSqlPositional()} AND sender_id = ? AND timestamp = ? AND payload = ? LIMIT 1`,
      );
      const insertMessage = targetDb.prepare(`
        INSERT INTO messages (
          identity_id, sender_id, sender_name, payload, channel, timestamp,
          packet_id, status, error, emoji, reply_id, to_node, mesh_beacon, local_outbound
        ) VALUES (
          @identity_id, @sender_id, @sender_name, @payload, @channel, @timestamp,
          @packet_id, @status, @error, @emoji, @reply_id, @to_node, @mesh_beacon, @local_outbound
        )
      `);

      for (const node of sourceDb!.prepare('SELECT * FROM nodes').iterate()) {
        try {
          // Basic shape validation: must have a finite node_id; ignore obviously malformed rows.
          const nodeId = Number((node as { node_id?: unknown }).node_id);
          if (!Number.isFinite(nodeId)) {
            console.warn(
              'mcL0015 [db] mergeDatabase: skipping node row with invalid node_id:',
              sanitizeLogMessage(String((node as { node_id?: unknown }).node_id)),
            );
            continue;
          }
          if (insertNode.run(node).changes > 0) nodesAdded++;
        } catch (e) {
          console.warn(
            'mcL0016 [db] mergeDatabase: skipping node row due to error:',
            sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
          );
        }
      }

      for (const msg of sourceDb!.prepare('SELECT * FROM messages').iterate()) {
        try {
          const senderId = (msg as { sender_id?: unknown }).sender_id;
          const timestamp = (msg as { timestamp?: unknown }).timestamp;
          const payload = (msg as { payload?: unknown }).payload;
          if (!Number.isFinite(Number(timestamp)) || typeof payload !== 'string') {
            console.warn(
              'mcL0017 [db] mergeDatabase: skipping message row with invalid timestamp/payload:',
              sanitizeLogMessage(JSON.stringify({ senderId, timestamp })),
            );
            continue;
          }
          const identityId =
            clampMtMcIdentityId((msg as { identity_id?: unknown }).identity_id) ||
            OFFLINE_MESHTASTIC_IDENTITY_ID;
          const seen = checkMessage.get(
            identityId,
            identityId,
            OFFLINE_MESHTASTIC_IDENTITY_ID,
            senderId,
            timestamp,
            payload,
          );
          if (!seen) {
            const rawBeacon = (msg as { mesh_beacon?: unknown }).mesh_beacon;
            const sanitizedBeacon =
              rawBeacon == null
                ? null
                : serializeMeshBeaconMessageMeta(parseMeshBeaconMessageMeta(rawBeacon));
            insertMessage.run({
              ...(msg as object),
              identity_id: identityId,
              mesh_beacon: sanitizedBeacon,
              local_outbound: (msg as { local_outbound?: unknown }).local_outbound === 1 ? 1 : 0,
            });
            messagesAdded++;
          }
        } catch (e) {
          console.warn(
            'mcL0018 [db] mergeDatabase: skipping message row due to error:',
            sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
          );
        }
      }

      return { nodesAdded, messagesAdded };
    })();
  } catch (err) {
    console.error(
      'mcL0019 [db] Merge failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
    throw err;
  } finally {
    if (sourceDb) sourceDb.close();
  }
}

export function searchMessages(
  identityId: string,
  query: string,
  limit = 50,
  offset = 0,
): unknown[] {
  const db = getDatabase();
  const identityMatch = mtMcIdentityMatchSqlPositional('m.identity_id');
  const identityBind = [identityId, identityId, OFFLINE_MESHTASTIC_IDENTITY_ID] as const;
  const safeOffset = Math.max(0, Math.floor(offset));
  const ftsQuery = buildFtsMatchQuery(query);
  if (ftsQuery && isMessageFtsReady(db)) {
    return db
      .prepareOnce(
        `SELECT m.id, m.sender_id, m.sender_name, m.payload, m.channel, m.timestamp, m.to_node, m.received_at, m.mesh_beacon, m.channel_key, m.status, m.mqtt_status, m.received_via, m.local_outbound
         FROM messages m
         INNER JOIN messages_fts ON messages_fts.rowid = m.id
         WHERE ${identityMatch} AND messages_fts MATCH ?
         ORDER BY COALESCE(m.received_at, m.timestamp) DESC LIMIT ? OFFSET ?`,
      )
      .all(...identityBind, ftsQuery, limit, safeOffset);
  }
  const like = `%${escapeSqlLikePattern(query)}%`;
  const identityOnly = mtMcIdentityMatchSqlPositional();
  return db
    .prepareOnce(
      `SELECT id, sender_id, sender_name, payload, channel, timestamp, to_node, received_at, mesh_beacon, channel_key, status, mqtt_status, received_via, local_outbound
       FROM messages WHERE ${identityOnly} AND payload LIKE ? ESCAPE '\\' ORDER BY COALESCE(received_at, timestamp) DESC LIMIT ? OFFSET ?`,
    )
    .all(...identityBind, like, limit, safeOffset);
}

export function searchMeshcoreMessages(
  identityId: string,
  query: string,
  limit = 50,
  offset = 0,
): unknown[] {
  const db = getDatabase();
  const identityMatch = mtMcIdentityMatchSqlPositional('m.identity_id');
  const identityBind = [identityId, identityId, OFFLINE_MESHCORE_IDENTITY_ID] as const;
  const safeOffset = Math.max(0, Math.floor(offset));
  const ftsQuery = buildFtsMatchQuery(query);
  if (ftsQuery && isMessageFtsReady(db)) {
    return db
      .prepareOnce(
        `SELECT m.id, m.sender_id, m.sender_name, m.payload, m.channel_idx, m.timestamp, m.to_node, m.received_at
         FROM meshcore_messages m
         INNER JOIN meshcore_messages_fts ON meshcore_messages_fts.rowid = m.id
         WHERE ${identityMatch} AND meshcore_messages_fts MATCH ?
         ORDER BY COALESCE(m.received_at, m.timestamp) DESC LIMIT ? OFFSET ?`,
      )
      .all(...identityBind, ftsQuery, limit, safeOffset);
  }
  const like = `%${escapeSqlLikePattern(query)}%`;
  const identityOnly = mtMcIdentityMatchSqlPositional();
  return db
    .prepareOnce(
      `SELECT id, sender_id, sender_name, payload, channel_idx, timestamp, to_node, received_at
       FROM meshcore_messages WHERE ${identityOnly} AND payload LIKE ? ESCAPE '\\' ORDER BY COALESCE(received_at, timestamp) DESC LIMIT ? OFFSET ?`,
    )
    .all(...identityBind, like, limit, safeOffset);
}

export function deleteNodesBySource(source: string): number {
  const db = getDatabase();
  const result = db.prepare('DELETE FROM nodes WHERE source = ?').run(source);
  return Number(result.changes);
}

export function migrateRfStubNodes(): number {
  const db = getDatabase();
  const result = db
    .prepare(
      "UPDATE nodes SET long_name = substr(long_name, 4), short_name = '' WHERE long_name LIKE 'RF !________'",
    )
    .run();
  return Number(result.changes);
}

export function deleteNodesWithoutLongname(): number {
  const db = getDatabase();
  const result = db
    .prepare(
      "DELETE FROM nodes WHERE (long_name IS NULL OR TRIM(long_name) = '' OR long_name = printf('!%08x', node_id) OR long_name = 'Node-' || printf('%X', node_id) OR (long_name LIKE '!%' AND (role IS NULL OR TRIM(role) = ''))) AND (favorited IS NULL OR favorited = 0)",
    )
    .run();
  return Number(result.changes);
}

export function getContactGroups(
  selfNodeId: number,
): { group_id: number; name: string; member_count: number }[] {
  return getDatabase()
    .prepare(
      `SELECT g.group_id, g.name, COUNT(m.contact_node_id) AS member_count
         FROM contact_groups g
         LEFT JOIN contact_group_members m ON m.group_id = g.group_id
        WHERE g.self_node_id = ?
        GROUP BY g.group_id
        ORDER BY g.name ASC`,
    )
    .all<{ group_id: number; name: string; member_count: number }>(selfNodeId);
}

export function createContactGroup(selfNodeId: number, name: string): number {
  const result = getDatabase()
    .prepare(`INSERT INTO contact_groups (self_node_id, name) VALUES (?, ?)`)
    .run(selfNodeId, name);
  return Number(result.lastInsertRowid);
}

export function updateContactGroup(groupId: number, name: string): void {
  getDatabase().prepare(`UPDATE contact_groups SET name = ? WHERE group_id = ?`).run(name, groupId);
}

export function deleteContactGroup(groupId: number): void {
  getDatabase().prepare(`DELETE FROM contact_groups WHERE group_id = ?`).run(groupId);
}

export function addContactToGroup(groupId: number, contactNodeId: number): void {
  getDatabase()
    .prepare(
      `INSERT OR IGNORE INTO contact_group_members (group_id, contact_node_id)
       VALUES (?, ?)`,
    )
    .run(groupId, contactNodeId);
}

export function removeContactFromGroup(groupId: number, contactNodeId: number): void {
  getDatabase()
    .prepare(`DELETE FROM contact_group_members WHERE group_id = ? AND contact_node_id = ?`)
    .run(groupId, contactNodeId);
}

export function getContactGroupMembers(groupId: number): number[] {
  const rows = getDatabase()
    .prepare(`SELECT contact_node_id FROM contact_group_members WHERE group_id = ?`)
    .all<{ contact_node_id: number }>(groupId);
  return rows.map((r) => r.contact_node_id);
}

export function closeDatabase(): void {
  dbClosed = true;
  if (db) {
    try {
      db.close();
    } catch (err) {
      console.error(
        'mcL0020 [db] Error closing database:',
        sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
      );
    } finally {
      db = null;
    }
  }
}

export function upsertNodePath(
  nodeId: number,
  lastHeard: number,
  hops: number,
  path: number[],
): void {
  const d = getDatabase();
  const pathJson = JSON.stringify(path);

  d.prepareOnce(
    `
    INSERT INTO nodes (node_id, last_heard, hops, path)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(node_id) DO UPDATE SET
        hops = excluded.hops,
        path = excluded.path,
        last_heard = excluded.last_heard
    WHERE excluded.hops < nodes.hops 
       OR excluded.last_heard > (nodes.last_heard + 300)
       OR nodes.hops IS NULL
  `,
  ).run(nodeId, normalizeLastHeardToUnixSec(lastHeard), hops, pathJson);
}

export interface MeshCoreHopHistoryRow {
  node_id: number;
  timestamp: number;
  hops: number | null;
  snr: number | null;
  rssi: number | null;
}

export interface MeshCoreTraceHistoryRow {
  id: number;
  node_id: number;
  timestamp: number;
  path_len: number | null;
  path_snrs: string | null;
  last_snr: number | null;
  tag: number | null;
}

export function getMeshcoreTraceHistory(nodeId: number): MeshCoreTraceHistoryRow[] {
  const d = getDatabase();
  const rows = d
    .prepare(
      `SELECT rowid AS id, node_id, timestamp, path_len, path_snrs, last_snr, tag
       FROM meshcore_trace_history WHERE node_id = ? ORDER BY timestamp DESC`,
    )
    .all<MeshCoreTraceHistoryRow>(nodeId);
  return rows;
}

export function saveMeshcoreHopHistory(
  nodeId: number,
  timestamp: number,
  hops: number | null,
  snr: number | null,
  rssi: number | null,
): void {
  const d = getDatabase();
  d.prepareOnce(
    `
    INSERT INTO meshcore_hop_history (node_id, timestamp, hops, snr, rssi)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(node_id) DO UPDATE SET
        timestamp = excluded.timestamp,
        hops = excluded.hops,
        snr = excluded.snr,
        rssi = excluded.rssi
    WHERE excluded.timestamp > meshcore_hop_history.timestamp
  `,
  ).run(nodeId, timestamp, hops, snr, rssi);
}

export function getMeshcoreHopHistory(nodeId: number): MeshCoreHopHistoryRow | null {
  const d = getDatabase();
  const row = d
    .prepareOnce('SELECT * FROM meshcore_hop_history WHERE node_id = ?')
    .get<MeshCoreHopHistoryRow>(nodeId);
  return row ?? null;
}

/** All hop rows for hydration backfill (one row per node_id). */
export function getAllMeshcoreHopHistoryRows(): MeshCoreHopHistoryRow[] {
  const d = getDatabase();
  return d.prepareOnce('SELECT * FROM meshcore_hop_history').all<MeshCoreHopHistoryRow>();
}

export function deleteOrphanMeshcoreHopHistory(): number {
  const d = getDatabase();
  const result = d
    .prepareOnce(
      'DELETE FROM meshcore_hop_history WHERE node_id NOT IN (SELECT node_id FROM meshcore_contacts)',
    )
    .run();
  return Number(result.changes);
}

export function saveMeshcoreTraceHistory(
  nodeId: number,
  timestamp: number,
  pathLen: number | null,
  pathSnrs: number[],
  lastSnr: number | null,
  tag: number | null,
): void {
  const d = getDatabase();
  const pathSnrsJson = JSON.stringify(pathSnrs);
  d.prepareOnce(
    `INSERT INTO meshcore_trace_history (node_id, timestamp, path_len, path_snrs, last_snr, tag)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(nodeId, timestamp, pathLen, pathSnrsJson, lastSnr, tag);

  const MAX_TRACES_PER_NODE = 5;
  d.prepareOnce(
    `DELETE FROM meshcore_trace_history
     WHERE node_id = ? AND rowid NOT IN (
       SELECT rowid FROM meshcore_trace_history
       WHERE node_id = ?
        ORDER BY timestamp DESC
        LIMIT ?
      )`,
  ).run(nodeId, nodeId, MAX_TRACES_PER_NODE);
}

export function pruneMeshcorePathHistory(nodeId: number): void {
  const d = getDatabase();
  d.prepareOnce('DELETE FROM meshcore_hop_history WHERE node_id = ?').run(nodeId);
  d.prepareOnce('DELETE FROM meshcore_trace_history WHERE node_id = ?').run(nodeId);
}

export interface MeshcorePathHistoryRow {
  id: number;
  node_id: number;
  path_hash: string;
  hop_count: number;
  path_bytes: string; // JSON array
  was_flood_discovery: number; // 0 | 1
  success_count: number;
  failure_count: number;
  trip_time_ms: number;
  route_weight: number;
  last_success_ts: number | null;
  created_at: number;
  updated_at: number;
}

let pathHistoryUpsertsSinceGlobalCount = 0;

/** Trim path history back to the global read limit (startup repair + amortized write prune). */
export function pruneMeshcorePathHistoryGlobalOn(d: NodeSqliteDB): void {
  d.prepareOnce(
    `DELETE FROM meshcore_path_history
     WHERE id NOT IN (
       SELECT id FROM meshcore_path_history
       ORDER BY updated_at DESC, id DESC
       LIMIT ?
     )`,
  ).run(MESHCORE_PATH_HISTORY_GLOBAL_ROW_LIMIT);
}

export function upsertMeshcorePathHistory(
  nodeId: number,
  pathHash: string,
  hopCount: number,
  pathBytes: number[],
  wasFloodDiscovery: boolean,
  routeWeight: number,
): void {
  const d = getDatabase();
  const now = Date.now();
  d.prepareOnce(
    `INSERT INTO meshcore_path_history
       (node_id, path_hash, hop_count, path_bytes, was_flood_discovery, route_weight, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(node_id, path_hash) DO UPDATE SET
       hop_count           = excluded.hop_count,
       was_flood_discovery = excluded.was_flood_discovery,
       route_weight        = excluded.route_weight,
       updated_at          = excluded.updated_at`,
  ).run(
    nodeId,
    pathHash,
    hopCount,
    JSON.stringify(pathBytes),
    wasFloodDiscovery ? 1 : 0,
    routeWeight,
    now,
    now,
  );
  // Indexed per-node prune stays on the write path (node_id filter).
  d.prepareOnce(
    `DELETE FROM meshcore_path_history
     WHERE node_id = ?
       AND id NOT IN (
         SELECT id FROM meshcore_path_history
         WHERE node_id = ?
         ORDER BY updated_at DESC, id DESC
         LIMIT ?
       )`,
  ).run(nodeId, nodeId, MESHCORE_PATH_HISTORY_PER_NODE_ROW_LIMIT);
  // Full-table global trim is lazy but never allowed to sit above the read cap.
  pathHistoryUpsertsSinceGlobalCount += 1;
  if (pathHistoryUpsertsSinceGlobalCount < 32) return;
  pathHistoryUpsertsSinceGlobalCount = 0;
  const countRow = d
    .prepareOnce(`SELECT COUNT(*) AS c FROM meshcore_path_history`)
    .get<{ c: number }>();
  const count = countRow?.c ?? 0;
  if (count <= MESHCORE_PATH_HISTORY_GLOBAL_ROW_LIMIT) return;
  pruneMeshcorePathHistoryGlobalOn(d);
}

export function recordMeshcorePathOutcome(
  nodeId: number,
  pathHash: string,
  success: boolean,
  tripTimeMs?: number,
): void {
  const d = getDatabase();
  const now = Date.now();
  if (success) {
    d.prepareOnce(
      `UPDATE meshcore_path_history
       SET success_count   = success_count + 1,
           trip_time_ms    = CASE WHEN ? > 0 AND (trip_time_ms = 0 OR ? < trip_time_ms) THEN ? ELSE trip_time_ms END,
           last_success_ts = ?,
           updated_at      = ?
       WHERE node_id = ? AND path_hash = ?`,
    ).run(tripTimeMs ?? 0, tripTimeMs ?? 0, tripTimeMs ?? 0, now, now, nodeId, pathHash);
  } else {
    d.prepareOnce(
      `UPDATE meshcore_path_history
       SET failure_count = failure_count + 1,
           updated_at    = ?
       WHERE node_id = ? AND path_hash = ?`,
    ).run(now, nodeId, pathHash);
  }
}

export function getMeshcorePathHistory(nodeId: number): MeshcorePathHistoryRow[] {
  const rows = getDatabase()
    .prepare(
      `SELECT * FROM meshcore_path_history WHERE node_id = ? ORDER BY updated_at DESC LIMIT ?`,
    )
    .all<MeshcorePathHistoryRow>(nodeId, MESHCORE_PATH_HISTORY_PER_NODE_ROW_LIMIT + 1);
  if (rows.length > MESHCORE_PATH_HISTORY_PER_NODE_ROW_LIMIT) {
    console.warn(
      'mcL0021 [database] getMeshcorePathHistory: row limit reached (results may be truncated)',
      { nodeId, limit: MESHCORE_PATH_HISTORY_PER_NODE_ROW_LIMIT },
    );
    return rows.slice(0, MESHCORE_PATH_HISTORY_PER_NODE_ROW_LIMIT);
  }
  return rows;
}

/** Newest path rows first — same order as global retention, so the read LIMIT cannot drop them. */
export function readAllMeshcorePathHistory(
  d: NodeSqliteDB,
  limit: number = MESHCORE_PATH_HISTORY_GLOBAL_ROW_LIMIT,
): MeshcorePathHistoryRow[] {
  return d
    .prepare(`SELECT * FROM meshcore_path_history ORDER BY updated_at DESC, id DESC LIMIT ?`)
    .all<MeshcorePathHistoryRow>(limit);
}

export function getAllMeshcorePathHistory(): MeshcorePathHistoryRow[] {
  const rows = readAllMeshcorePathHistory(
    getDatabase(),
    MESHCORE_PATH_HISTORY_GLOBAL_ROW_LIMIT + 1,
  );
  if (rows.length > MESHCORE_PATH_HISTORY_GLOBAL_ROW_LIMIT) {
    console.warn(
      'mcL0022 [database] getAllMeshcorePathHistory: row limit reached; path history is truncated',
      { limit: MESHCORE_PATH_HISTORY_GLOBAL_ROW_LIMIT },
    );
    return rows.slice(0, MESHCORE_PATH_HISTORY_GLOBAL_ROW_LIMIT);
  }
  return rows;
}

export function deleteMeshcorePathHistoryForNode(nodeId: number): void {
  getDatabase().prepare(`DELETE FROM meshcore_path_history WHERE node_id = ?`).run(nodeId);
}

export function deleteAllMeshcorePathHistory(): void {
  getDatabase().prepare(`DELETE FROM meshcore_path_history`).run();
}
