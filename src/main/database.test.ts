// @vitest-environment node
import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';

import { escapeSqlLikePattern } from '../shared/sqlLikeEscape';

/**
 * Tests for deleteNodesWithoutLongname.
 *
 * database.ts depends on Electron (app.getPath) and a native better-sqlite3
 * build compiled for Electron's ABI, so we cannot call the function directly
 * in a plain Node test environment.
 *
 * Instead:
 *  1. We verify the SQL source contains the required placeholder condition.
 *  2. We verify the JS equivalent of SQLite's printf('!%08x', node_id) to
 *     confirm the pattern matches what emptyNode() generates.
 */

const DB_SOURCE = readFileSync(join(__dirname, 'database.ts'), 'utf-8');
const NODE_UPSERT_SOURCE = readFileSync(join(__dirname, 'nodeUpsert.ts'), 'utf-8');
const SCHEMA_SYNC_SOURCE = readFileSync(join(__dirname, 'db-schema-sync.ts'), 'utf-8');

describe('database shutdown guard', () => {
  it('getDatabase throws after closeDatabase sets dbClosed', () => {
    expect(DB_SOURCE).toContain('let dbClosed = false');
    expect(DB_SOURCE).toContain('export const DATABASE_CLOSED_MESSAGE');
    expect(DB_SOURCE).toContain('export function isDatabaseClosed()');
    expect(DB_SOURCE).toContain('export function getDatabaseIfOpen()');
    expect(DB_SOURCE).toMatch(/if \(dbClosed\)[\s\S]*DATABASE_CLOSED_MESSAGE/);
    expect(DB_SOURCE).toMatch(/closeDatabase[\s\S]*dbClosed = true/);
  });
});

describe('saveNodesBatch / NODE_UPSERT_SQL', () => {
  it('exports shared upsert SQL and batch helper via sibling + thin database wrappers', () => {
    expect(NODE_UPSERT_SOURCE).toContain('export const NODE_UPSERT_SQL');
    expect(NODE_UPSERT_SOURCE).toContain('export function saveNodesBatchOn');
    expect(NODE_UPSERT_SOURCE).toContain('export function toNodeUpsertParams');
    expect(DB_SOURCE).toContain('export function saveNodesBatch');
    expect(DB_SOURCE).toContain('export function toNodeUpsertParams');
    expect(DB_SOURCE).toContain('export const MAX_SAVE_NODES_BATCH = 8000');
    expect(DB_SOURCE).toContain('saveNodesBatchViaSibling');
  });

  it('keeps hops_away min and mqtt source preserve merge rules', () => {
    expect(NODE_UPSERT_SOURCE).toMatch(/excluded\.hops_away < nodes\.hops_away/);
    expect(NODE_UPSERT_SOURCE).toMatch(/nodes\.source = 'mqtt' AND excluded\.source = 'rf'/);
  });
});

describe('deleteNodesWithoutLongname SQL', () => {
  it('deletes NULL long_name', () => {
    expect(DB_SOURCE).toMatch(/DELETE FROM nodes.*long_name IS NULL/s);
  });

  it("deletes empty-string long_name via TRIM(long_name) = ''", () => {
    expect(DB_SOURCE).toMatch(/TRIM\(long_name\) = ''/);
  });

  it("deletes placeholder names via printf('!%08x', node_id)", () => {
    expect(DB_SOURCE).toContain("printf('!%08x', node_id)");
  });

  it("deletes MeshCore-style Node- || printf('%X', node_id) auto-names", () => {
    expect(DB_SOURCE).toContain("long_name = 'Node-' || printf('%X', node_id)");
  });

  it('all prune conditions appear in the same DELETE statement', () => {
    const match = /DELETE FROM nodes[^;]*long_name[^;]*/s.exec(DB_SOURCE);
    expect(match).not.toBeNull();
    const stmt = match![0];
    expect(stmt).toContain('long_name IS NULL');
    expect(stmt).toContain("TRIM(long_name) = ''");
    expect(stmt).toContain("printf('!%08x', node_id)");
    expect(stmt).toContain("long_name = 'Node-' || printf('%X', node_id)");
  });

  it('does not delete favorited nodes', () => {
    expect(DB_SOURCE).toMatch(/favorited IS NULL OR favorited = 0/);
  });
});

/**
 * Tests for migrateRfStubNodes — verifies the one-time migration that renames
 * legacy "RF !xxxxxxxx" stub nodes to the standard "!xxxxxxxx" format.
 */
describe('migrateRfStubNodes SQL', () => {
  it('targets only nodes matching the legacy RF !xxxxxxxx pattern', () => {
    expect(DB_SOURCE).toMatch(/UPDATE nodes[^;]*LIKE 'RF !________'/s);
  });

  it('strips the 3-char "RF " prefix via substr(long_name, 4)', () => {
    const match = /UPDATE nodes[^;]*RF[^;]*/s.exec(DB_SOURCE);
    expect(match).not.toBeNull();
    expect(match![0]).toContain('substr(long_name, 4)');
  });

  it('clears short_name on migrated stub nodes', () => {
    const match = /UPDATE nodes[^;]*RF[^;]*/s.exec(DB_SOURCE);
    expect(match).not.toBeNull();
    expect(match![0]).toContain("short_name = ''");
  });

  it('JS substr equivalent strips "RF " correctly', () => {
    // Verifies the 3-char prefix arithmetic: SQLite substr(str, 4) = JS slice(3)
    const legacy = 'RF !be1f4697';
    expect(legacy.slice(3)).toBe('!be1f4697');
  });
});

/**
 * Verify the placeholder format that SQLite's printf('!%08x', node_id) produces.
 * This matches what emptyNode() generates in useMeshtasticRuntime.
 */
describe('placeholder name format', () => {
  function placeholder(nodeId: number): string {
    return '!' + (nodeId >>> 0).toString(16).padStart(8, '0');
  }

  it('produces !abcd1234 for node 0xabcd1234', () => {
    expect(placeholder(0xabcd1234)).toBe('!abcd1234');
  });

  it('produces !00000001 for node 0x1', () => {
    expect(placeholder(0x00000001)).toBe('!00000001');
  });

  it('produces !deadbeef for node 0xdeadbeef', () => {
    expect(placeholder(0xdeadbeef)).toBe('!deadbeef');
  });

  it('placeholder for node A does not equal placeholder for node B', () => {
    expect(placeholder(0xabcd1234)).not.toBe(placeholder(0x00000001));
  });

  it('a real name is never equal to its own placeholder', () => {
    // Ensures the condition only matches auto-generated names
    expect('Alice').not.toMatch(/^![0-9a-f]{8}$/);
    expect('MyNode').not.toMatch(/^![0-9a-f]{8}$/);
  });
});

/**
 * MeshCore message dedup + fresh-install stamp — INSERT OR IGNORE must not drop
 * distinct lines that share sender + second-resolution timestamp + channel only.
 * Fresh installs stamp CURRENT_SCHEMA_VERSION then runSchemaUpgrade() (idempotent).
 */
describe('meshcore_messages dedup index and fresh DB version', () => {
  it('canonical DDL defines idx_mc_msg_dedup including payload and recipient', () => {
    expect(SCHEMA_SYNC_SOURCE).toMatch(
      /CREATE UNIQUE INDEX IF NOT EXISTS idx_mc_msg_dedup\s+ON meshcore_messages\(\$\{MC_DEDUP_IDENTITY_KEY\}, sender_id, timestamp, channel_idx, payload, COALESCE\(to_node, -1\)\)/s,
    );
  });

  it('canonical DDL defines meshcore_contacts.contact_flags', () => {
    expect(SCHEMA_SYNC_SOURCE).toMatch(/meshcore_contacts.*contact_flags INTEGER DEFAULT 0/s);
  });

  it('fresh DB init stamps user_version = CURRENT_SCHEMA_VERSION then runs runSchemaUpgrade', () => {
    expect(DB_SOURCE).toMatch(/CURRENT_SCHEMA_VERSION/);
    expect(DB_SOURCE).toMatch(
      /if \(cur === 0\) \{[\s\S]*?createBaseTablesOn\(active\)[\s\S]*?pragma\(`user_version = \$\{CURRENT_SCHEMA_VERSION\}`\)[\s\S]*?\}\s*runSchemaUpgrade\(active\)/,
    );
  });

  it('confirms irreversible schema upgrade before runSchemaUpgrade when behind', () => {
    expect(DB_SOURCE).toContain('confirmDatabaseSchemaUpgrade');
    expect(DB_SOURCE).toContain('DatabaseSchemaTooNewError');
    expect(DB_SOURCE).toContain('DatabaseSchemaUpgradeDeclinedError');
    expect(DB_SOURCE).toMatch(
      /userVersion > 0 && userVersion < CURRENT_SCHEMA_VERSION[\s\S]*?confirmDatabaseSchemaUpgrade/,
    );
    expect(DB_SOURCE).toMatch(
      /!confirmDatabaseSchemaUpgrade[\s\S]*?throw new DatabaseSchemaUpgradeDeclinedError/,
    );
    // Confirm before writable setup so decline leaves journal_mode untouched.
    const confirmIdx = DB_SOURCE.indexOf('confirmDatabaseSchemaUpgrade(userVersion');
    const walIdx = DB_SOURCE.indexOf("candidate.pragma('journal_mode = WAL')");
    const chmodIdx = DB_SOURCE.indexOf('fs.chmodSync(dbPath');
    expect(confirmIdx).toBeGreaterThan(-1);
    expect(walIdx).toBeGreaterThan(confirmIdx);
    expect(chmodIdx).toBeGreaterThan(confirmIdx);
  });

  it('canonical DDL defines protocol-neutral contact_groups tables', () => {
    expect(SCHEMA_SYNC_SOURCE).toMatch(/CREATE TABLE IF NOT EXISTS contact_groups/s);
    expect(SCHEMA_SYNC_SOURCE).toMatch(/CREATE TABLE IF NOT EXISTS contact_group_members/s);
  });
});

describe('meshcore_trace_history schema and retention', () => {
  it('schema sync rebuilds meshcore_trace_history when id column is missing', () => {
    expect(SCHEMA_SYNC_SOURCE).toMatch(/meshcore_trace_history_new/);
    expect(SCHEMA_SYNC_SOURCE).toMatch(/rebuildMeshcoreTraceHistoryIfNeeded/);
  });

  it('saveMeshcoreTraceHistory prune uses rowid so retention works without id column', () => {
    const match =
      /DELETE FROM meshcore_trace_history[\s\S]*?WHERE node_id = \? AND rowid NOT IN \([\s\S]*?SELECT rowid FROM meshcore_trace_history/s.exec(
        DB_SOURCE,
      );
    expect(match).not.toBeNull();
  });

  it('getMeshcoreTraceHistory selects rowid as id for stable row ids', () => {
    expect(DB_SOURCE).toMatch(
      /SELECT rowid AS id, node_id, timestamp, path_len, path_snrs, last_snr, tag\s+FROM meshcore_trace_history/s,
    );
  });
});

/**
 * Tests for saveNode UPSERT — ensures partial node updates preserve existing data
 * instead of overwriting with null/empty values.
 */
describe('saveNode UPSERT COALESCE preservation', () => {
  // Shared SQL lives in nodeUpsert.ts (`NODE_UPSERT_SQL`) for single + batch writes.
  it('uses COALESCE for long_name to preserve existing values', () => {
    expect(NODE_UPSERT_SOURCE).toMatch(
      /long_name = COALESCE\(NULLIF\(excluded\.long_name, ''\), nodes\.long_name\)/,
    );
  });

  it('uses COALESCE for short_name to preserve existing values', () => {
    expect(NODE_UPSERT_SOURCE).toMatch(
      /short_name = COALESCE\(NULLIF\(excluded\.short_name, ''\), nodes\.short_name\)/,
    );
  });

  it('uses COALESCE for hw_model to preserve existing values', () => {
    expect(NODE_UPSERT_SOURCE).toMatch(
      /hw_model = COALESCE\(NULLIF\(excluded\.hw_model, ''\), nodes\.hw_model\)/,
    );
  });

  it('uses COALESCE for snr to preserve existing values', () => {
    expect(NODE_UPSERT_SOURCE).toMatch(/snr = COALESCE\(excluded\.snr, nodes\.snr\)/);
  });

  it('uses COALESCE for rssi to preserve existing values', () => {
    expect(NODE_UPSERT_SOURCE).toMatch(/rssi = COALESCE\(excluded\.rssi, nodes\.rssi\)/);
  });

  it('uses COALESCE for battery to preserve existing values', () => {
    expect(NODE_UPSERT_SOURCE).toMatch(/battery = COALESCE\(excluded\.battery, nodes\.battery\)/);
  });

  it('uses CASE for last_heard to only update when positive', () => {
    expect(NODE_UPSERT_SOURCE).toMatch(
      /last_heard = CASE WHEN excluded\.last_heard IS NOT NULL AND excluded\.last_heard > 0/,
    );
  });

  it('uses CASE for latitude to only update when non-zero', () => {
    expect(NODE_UPSERT_SOURCE).toMatch(
      /latitude = CASE WHEN excluded\.latitude IS NOT NULL AND excluded\.latitude != 0/,
    );
  });

  it('uses CASE for longitude to only update when non-zero', () => {
    expect(NODE_UPSERT_SOURCE).toMatch(
      /longitude = CASE WHEN excluded\.longitude IS NOT NULL AND excluded\.longitude != 0/,
    );
  });

  it('uses COALESCE for voltage to preserve existing values', () => {
    expect(NODE_UPSERT_SOURCE).toMatch(/voltage = COALESCE\(excluded\.voltage, nodes\.voltage\)/);
  });

  it('uses COALESCE for altitude to preserve existing values', () => {
    expect(NODE_UPSERT_SOURCE).toMatch(
      /altitude = COALESCE\(excluded\.altitude, nodes\.altitude\)/,
    );
  });
});

/**
 * Tests for saveMeshcoreContact UPSERT — ensures partial contact updates preserve existing data.
 */
describe('saveMeshcoreContact UPSERT COALESCE preservation', () => {
  const DATABASE_SOURCE = readFileSync(join(__dirname, '../main/database.ts'), 'utf-8');

  it('uses COALESCE for adv_name to preserve existing values', () => {
    expect(DATABASE_SOURCE).toMatch(
      /ELSE COALESCE\(NULLIF\(excluded\.adv_name, ''\), meshcore_contacts\.adv_name\)/,
    );
  });

  it('uses COALESCE for last_advert to only update when positive', () => {
    expect(DATABASE_SOURCE).toMatch(
      /last_advert = CASE WHEN excluded\.last_advert IS NOT NULL AND excluded\.last_advert > 0/,
    );
  });

  it('only moves last_advert forward', () => {
    expect(DATABASE_SOURCE).toMatch(
      /excluded\.last_advert > COALESCE\(meshcore_contacts\.last_advert, 0\) AND NOT \(/,
    );
  });

  it('uses COALESCE for adv_lat to preserve existing values', () => {
    expect(DATABASE_SOURCE).toMatch(
      /adv_lat = CASE WHEN excluded\.adv_lat IS NOT NULL AND excluded\.adv_lat != 0/,
    );
  });

  it('uses COALESCE for adv_lon to preserve existing values', () => {
    expect(DATABASE_SOURCE).toMatch(
      /adv_lon = CASE WHEN excluded\.adv_lon IS NOT NULL AND excluded\.adv_lon != 0/,
    );
  });

  it('uses COALESCE for last_snr to preserve existing values', () => {
    expect(DATABASE_SOURCE).toMatch(
      /ELSE COALESCE\(excluded\.last_snr, meshcore_contacts\.last_snr\)/,
    );
  });

  it('uses COALESCE for last_rssi to preserve existing values', () => {
    expect(DATABASE_SOURCE).toMatch(
      /ELSE COALESCE\(excluded\.last_rssi, meshcore_contacts\.last_rssi\)/,
    );
  });

  it('preserves on_radio when a synthetic placeholder upsert conflicts', () => {
    expect(DATABASE_SOURCE).toMatch(
      /on_radio = CASE WHEN lower\(substr\(IFNULL\(excluded\.public_key, ''\), 1, 8\)\) = '4d434854'/,
    );
    expect(DATABASE_SOURCE).toMatch(
      /THEN meshcore_contacts\.on_radio ELSE COALESCE\(excluded\.on_radio, meshcore_contacts\.on_radio\) END/,
    );
  });

  it('preserves last_synced_from_radio when a synthetic placeholder upsert conflicts', () => {
    expect(DATABASE_SOURCE).toMatch(
      /last_synced_from_radio = CASE WHEN lower\(substr\(IFNULL\(excluded\.public_key, ''\), 1, 8\)\) = '4d434854'/,
    );
    expect(DATABASE_SOURCE).toMatch(
      /THEN meshcore_contacts\.last_synced_from_radio ELSE excluded\.last_synced_from_radio END/,
    );
  });

  it('preserves public_key when incoming is empty, invalid, or a synthetic over a real key', () => {
    expect(DATABASE_SOURCE).toMatch(
      /public_key = CASE WHEN excluded\.public_key IS NOT NULL AND excluded\.public_key != '' AND LENGTH\(excluded\.public_key\) = 64/,
    );
    expect(DATABASE_SOURCE).toContain('4d434854');
    expect(DATABASE_SOURCE).toMatch(
      /THEN excluded\.public_key ELSE meshcore_contacts\.public_key END/,
    );
  });

  it('uses meshcoreContactsAgeCutoffSec for deleteMeshcoreContactsByAge (Unix seconds)', () => {
    expect(DATABASE_SOURCE).toMatch(
      /deleteMeshcoreContactsByAge[\s\S]*meshcoreContactsAgeCutoffSec\(days\)/,
    );
    expect(DATABASE_SOURCE).not.toMatch(
      /deleteMeshcoreContactsByAge[\s\S]*Date\.now\(\) - days \* MS_PER_DAY/,
    );
  });

  it('pruneMeshcoreContactsByCount keeps newest N per identity_id', () => {
    expect(DATABASE_SOURCE).toMatch(
      /pruneMeshcoreContactsByCountOn[\s\S]*PARTITION BY identity_id/,
    );
    expect(DATABASE_SOURCE).toMatch(
      /pruneMeshcoreContactsByCountOn[\s\S]*DELETE FROM meshcore_contacts WHERE identity_id = \? AND node_id = \?/,
    );
    expect(DATABASE_SOURCE).not.toMatch(
      /pruneMeshcoreContactsByCountOn[\s\S]*const toDelete = Math\.min\(total - maxCount, deletable\)/,
    );
  });

  it('cascades room BBS messages when MeshCore contacts are pruned', () => {
    expect(DATABASE_SOURCE).toContain('deleteMeshcoreMessagesForRoomServerIds');
    expect(DATABASE_SOURCE).toContain('deleteOrphanMeshcoreRoomMessagesOn');
    expect(DATABASE_SOURCE).toContain('deleteMeshcoreContactsWithRoomMessageCascade');
    expect(DATABASE_SOURCE).toContain('deleteMeshcoreContactOn');
    expect(DATABASE_SOURCE).toMatch(
      /deleteMeshcoreContactsByAge[\s\S]*deleteMeshcoreContactsWithRoomMessageCascade/,
    );
    expect(DATABASE_SOURCE).toMatch(
      /pruneMeshcoreContactsByCount[\s\S]*deleteMeshcoreContactsWithRoomMessageCascade/,
    );
  });
});

describe('mergeDatabase source validation', () => {
  it('throws MergeSourceInvalidError for invalid merge sources', () => {
    expect(DB_SOURCE).toContain('throw new MergeSourceInvalidError');
    expect(DB_SOURCE).toMatch(/isMergeSourceInvalidError\(err\)\) throw err/);
    expect(DB_SOURCE).toContain("readonly code = 'MERGE_SOURCE_INVALID'");
  });

  it('rejects merge source when user_version exceeds CURRENT_SCHEMA_VERSION', () => {
    expect(DB_SOURCE).toContain('DatabaseSchemaTooNewError');
    expect(DB_SOURCE).toMatch(/sourceVersion > CURRENT_SCHEMA_VERSION/);
  });
});

describe('schema downgrade guard', () => {
  it('runSchemaUpgrade checks user_version before mutations', () => {
    expect(SCHEMA_SYNC_SOURCE).toMatch(
      /if \(cur > CURRENT_SCHEMA_VERSION\)[\s\S]*?throw new DatabaseSchemaTooNewError/,
    );
  });

  it('exports DatabaseSchemaTooNewError from database.ts', () => {
    expect(DB_SOURCE).toContain('DatabaseSchemaTooNewError');
    expect(DB_SOURCE).toContain('isDatabaseSchemaTooNewError');
  });
});

describe('escapeSqlLikePattern', () => {
  it('escapes percent for LIKE wildcards', () => {
    expect(escapeSqlLikePattern('foo%bar')).toBe('foo\\%bar');
  });

  it('escapes underscore for LIKE wildcards', () => {
    expect(escapeSqlLikePattern('a_b')).toBe('a\\_b');
  });

  it('escapes backslashes first so later escapes are literal', () => {
    expect(escapeSqlLikePattern('x\\y%z')).toBe('x\\\\y\\%z');
  });

  it('leaves normal text unchanged', () => {
    expect(escapeSqlLikePattern('hello world')).toBe('hello world');
  });

  it('returns empty string for empty input', () => {
    expect(escapeSqlLikePattern('')).toBe('');
  });
});

/**
 * DB-backed message retention setting (issue #387) via app_settings + schema sync seeds.
 * Source-level checks because we cannot exercise the Electron-bound DB layer
 * directly in this Node test environment.
 */
describe('app_settings table + message retention defaults (schema sync)', () => {
  const INDEX_SOURCE = readFileSync(join(__dirname, '../main/index.ts'), 'utf-8');

  it('canonical DDL creates the app_settings KV table', () => {
    expect(SCHEMA_SYNC_SOURCE).toMatch(/CREATE TABLE IF NOT EXISTS app_settings\s*\(/);
    expect(SCHEMA_SYNC_SOURCE).toMatch(/key TEXT PRIMARY KEY/);
    expect(SCHEMA_SYNC_SOURCE).toMatch(/value TEXT NOT NULL/);
  });

  it('seeds the five retention defaults via INSERT OR IGNORE so user values are preserved', () => {
    expect(SCHEMA_SYNC_SOURCE).toMatch(
      /INSERT OR IGNORE INTO app_settings\(key, value\) VALUES \(\?, \?\)/,
    );
    expect(SCHEMA_SYNC_SOURCE).toContain("'meshtasticMessageRetentionEnabled', '1'");
    expect(SCHEMA_SYNC_SOURCE).toContain("'meshtasticMessageRetentionCount', '4000'");
    expect(SCHEMA_SYNC_SOURCE).toContain("'reticulumMessageRetentionEnabled', '1'");
    expect(SCHEMA_SYNC_SOURCE).toContain("'reticulumMessageRetentionCount', '4000'");
    expect(SCHEMA_SYNC_SOURCE).toContain("'rrcMessageRetentionEnabled', '1'");
    expect(SCHEMA_SYNC_SOURCE).toContain("'rrcMessageRetentionCount', '10000'");
    expect(SCHEMA_SYNC_SOURCE).toContain("'meshcoreMessageRetentionEnabled', '1'");
    expect(SCHEMA_SYNC_SOURCE).toContain("'meshcoreMessageRetentionCount', '4000'");
    expect(SCHEMA_SYNC_SOURCE).toContain("'meshcomMessageRetentionEnabled', '1'");
    expect(SCHEMA_SYNC_SOURCE).toContain("'meshcomMessageRetentionCount', '4000'");
    expect(SCHEMA_SYNC_SOURCE).toMatch(
      /db\.pragma\(`user_version = \$\{CURRENT_SCHEMA_VERSION\}`\)/,
    );
  });

  it('appSettings:get IPC handler reads from app_settings', () => {
    expect(INDEX_SOURCE).toContain("'appSettings:get'");
    expect(INDEX_SOURCE).toMatch(/SELECT key, value FROM app_settings/);
  });

  it('appSettings:set IPC handler enforces an allow-list of retention keys', () => {
    expect(INDEX_SOURCE).toContain("'appSettings:set'");
    expect(INDEX_SOURCE).toContain('APP_SETTINGS_ALLOWED_KEYS');
    expect(INDEX_SOURCE).toContain("['meshtastic', 'meshcore', 'meshcom', 'reticulum', 'rrc']");
    expect(INDEX_SOURCE).toContain('MessageRetentionEnabled');
    expect(INDEX_SOURCE).toContain('MessageRetentionCount');
    expect(INDEX_SOURCE).toContain('reduceMotion');
    expect(INDEX_SOURCE).toContain('use24HourTime');
    expect(INDEX_SOURCE).toContain('MESHCORE_ROOM_SYNC_SETTING_PREFIX');
    expect(INDEX_SOURCE).toContain('MESHCORE_ROOM_LAST_POST_SETTING_PREFIX');
    expect(INDEX_SOURCE).toContain('MESHCORE_ROOM_CREDENTIAL_SETTING_PREFIX');
    expect(INDEX_SOURCE).toContain('reticulumLastSelfLxmfHash');
    expect(INDEX_SOURCE).toContain('reticulumRmapAnnounceIntervalMin');
    expect(INDEX_SOURCE).toContain('reticulumRmapReachableOn');
    expect(INDEX_SOURCE).toContain('reticulumRmapHeightMeters');
    expect(INDEX_SOURCE).not.toContain('reticulumRmapNotAllowed');
    expect(INDEX_SOURCE).toMatch(/key not allowed/);
    expect(INDEX_SOURCE).toMatch(/INSERT OR REPLACE INTO app_settings\(key, value\) VALUES/);
  });

  it('appSettings:set allowlists RMAP prefs for SQLite persistence', () => {
    // Source-level: Electron-bound IPC cannot be exercised here; assert write path + allowlist.
    const allowListBlock = INDEX_SOURCE.slice(
      INDEX_SOURCE.indexOf('APP_SETTINGS_ALLOWED_KEYS'),
      INDEX_SOURCE.indexOf('APP_SETTINGS_MAX_VALUE_LENGTH'),
    );
    expect(allowListBlock).toContain("'reticulumLastSelfLxmfHash'");
    expect(allowListBlock).toContain("'reticulumRmapAnnounceIntervalMin'");
    expect(allowListBlock).toContain("'reticulumRmapReachableOn'");
    expect(allowListBlock).toContain("'reticulumRmapHeightMeters'");
    expect(allowListBlock).not.toContain("'reticulumRmapNotAllowed'");
    expect(INDEX_SOURCE).toMatch(
      /isAppSettingsKeyAllowed\(key\)[\s\S]*?throw new Error\('appSettings:set: key not allowed'\)/,
    );
    expect(INDEX_SOURCE).toMatch(
      /\.prepareOnce\('INSERT OR REPLACE INTO app_settings\(key, value\) VALUES \(\?, \?\)'\)/,
    );
    expect(INDEX_SOURCE).toMatch(/SELECT key, value FROM app_settings/);
  });

  it('appSettings:set rejects oversized values to bound DB writes', () => {
    expect(INDEX_SOURCE).toContain('APP_SETTINGS_MAX_VALUE_LENGTH');
    expect(INDEX_SOURCE).toContain('appSettingsMaxValueLengthForKey');
    expect(INDEX_SOURCE).toMatch(/value\.length > maxValueLength/);
  });

  it('db:pruneMessagesByCount keeps the newest N rows per identity_id', () => {
    expect(INDEX_SOURCE).toContain("'db:pruneMessagesByCount'");
    expect(INDEX_SOURCE).toContain('pruneMessagesByCountOn(db, cap)');
    expect(DB_SOURCE).toMatch(
      /export function pruneMessagesByCountOn[\s\S]*?PARTITION BY identity_id[\s\S]*?SQL_CHAT_RECEIPT_ORDER_MS[\s\S]*?maxQueryableChatReceiptMs\(\)/,
    );
  });

  it('db:pruneMeshcoreMessagesByCount keeps the newest N rows per identity_id in each pool', () => {
    // Behavior (chat and room pools, NULL channel rows, per-identity) is covered with real
    // SQLite in meshcore-message-retention.test.ts.
    expect(INDEX_SOURCE).toContain("'db:pruneMeshcoreMessagesByCount'");
    expect(INDEX_SOURCE).toContain('pruneMeshcoreMessagesByCountOn(db, cap)');
    expect(DB_SOURCE).toMatch(
      /export function pruneMeshcoreMessagesByCountOn[\s\S]*?PARTITION BY identity_id[\s\S]*?SQL_CHAT_RECEIPT_ORDER_MS[\s\S]*?maxQueryableChatReceiptMs\(\)/,
    );
  });

  it('prune handlers reject obviously invalid maxCount inputs', () => {
    // Both prune handlers should refuse counts under the safety floor (100).
    const matches = INDEX_SOURCE.match(/maxCount < 100 \|\| !isFinite\(maxCount\)/g);
    expect(matches).not.toBeNull();
    expect(matches!.length).toBeGreaterThanOrEqual(2);
  });
});

describe('meshcore_path_history bounded reads', () => {
  it('getMeshcorePathHistory uses ORDER BY updated_at DESC with a LIMIT placeholder', () => {
    expect(DB_SOURCE).toMatch(
      /export function getMeshcorePathHistory[\s\S]*?ORDER BY updated_at DESC LIMIT \?/,
    );
    expect(DB_SOURCE).toContain('MESHCORE_PATH_HISTORY_PER_NODE_ROW_LIMIT');
  });

  it('getAllMeshcorePathHistory reads newest rows by updated_at then id', () => {
    expect(DB_SOURCE).toMatch(
      /export function readAllMeshcorePathHistory[\s\S]*?ORDER BY updated_at DESC, id DESC LIMIT \?/,
    );
    expect(DB_SOURCE).toMatch(
      /export function getAllMeshcorePathHistory[\s\S]*?readAllMeshcorePathHistory\(\s*getDatabase\(\),\s*MESHCORE_PATH_HISTORY_GLOBAL_ROW_LIMIT \+ 1/,
    );
    expect(DB_SOURCE).toContain('MESHCORE_PATH_HISTORY_GLOBAL_ROW_LIMIT');
  });

  it('upsertMeshcorePathHistory prunes per-node eagerly and global trim never sits above the read cap', () => {
    const upsert =
      /export function upsertMeshcorePathHistory[\s\S]*?(?=export function recordMeshcorePathOutcome)/.exec(
        DB_SOURCE,
      );
    expect(upsert).not.toBeNull();
    const body = upsert![0];
    expect(body).toMatch(
      /DELETE FROM meshcore_path_history[\s\S]*?WHERE node_id = \?[\s\S]*?ORDER BY updated_at DESC, id DESC[\s\S]*?LIMIT \?/,
    );
    expect(body).toContain('MESHCORE_PATH_HISTORY_PER_NODE_ROW_LIMIT');
    expect(body).toContain('SELECT COUNT(*) AS c FROM meshcore_path_history');
    expect(body).toMatch(
      /count <= MESHCORE_PATH_HISTORY_GLOBAL_ROW_LIMIT\) return;[\s\S]*?pruneMeshcorePathHistoryGlobalOn\(d\)/,
    );
    expect(DB_SOURCE).toContain('export function pruneMeshcorePathHistoryGlobalOn');
  });

  it('isolates a startup path-history trim failure from database initialization', () => {
    expect(DB_SOURCE).toMatch(
      /try \{\s*pruneMeshcorePathHistoryGlobalOn\(active\);\s*\} catch \(error\) \{[\s\S]*?mcL1669/,
    );
  });

  it('reads probe one row past each limit so warnings only fire on real truncation', () => {
    expect(DB_SOURCE).toContain('MESHCORE_PATH_HISTORY_PER_NODE_ROW_LIMIT + 1');
    expect(DB_SOURCE).toContain('MESHCORE_PATH_HISTORY_GLOBAL_ROW_LIMIT + 1');
    expect(DB_SOURCE).toContain('if (rows.length > MESHCORE_PATH_HISTORY_PER_NODE_ROW_LIMIT)');
    expect(DB_SOURCE).toContain('if (rows.length > MESHCORE_PATH_HISTORY_GLOBAL_ROW_LIMIT)');
    expect(DB_SOURCE).toContain('pruneMeshcorePathHistoryGlobalOn(active)');
  });
});
