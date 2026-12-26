// @vitest-environment node
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, describe, expect, it } from 'vitest';

import { NodeSqliteDB } from './db-compat';
import {
  CURRENT_SCHEMA_VERSION,
  DatabaseSchemaTooNewError,
  runSchemaUpgrade,
} from './db-schema-sync';

// Schema sync walks every migration; default 5s Vitest timeout flakes on busy CI runners.
describe('runSchemaUpgrade', { timeout: 30_000 }, () => {
  let dir: string | undefined;

  afterEach(() => {
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
      dir = undefined;
    }
  });

  it('creates the main-owned secure secret ciphertext table', () => {
    const db = new NodeSqliteDB(':memory:');
    try {
      runSchemaUpgrade(db);
      expect(
        db.prepareOnce("SELECT name FROM sqlite_master WHERE name='idx_mc_msgs_room_ts'").get(),
      ).toBeTruthy();
      const columns = db.prepareOnce('PRAGMA table_info(secure_secrets)').all() as {
        name: string;
      }[];
      expect(columns.map((column) => column.name)).toEqual(['key', 'ciphertext', 'updated_at']);
    } finally {
      db.close();
    }
  });

  it('adds local DM order to a v49 database without rewriting historical messages', () => {
    const db = new NodeSqliteDB(':memory:');
    try {
      db.execScript(`CREATE TABLE meshcore_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT, sender_id INTEGER, sender_name TEXT,
        payload TEXT NOT NULL, channel_idx INTEGER DEFAULT 0, timestamp INTEGER NOT NULL,
        status TEXT DEFAULT 'acked', packet_id INTEGER, to_node INTEGER
      ); INSERT INTO meshcore_messages (sender_id,payload,channel_idx,timestamp,to_node)
      VALUES (1,'synthetic historical DM',0,1700000000576,2);`);
      db.pragma('user_version = 49');
      runSchemaUpgrade(db);
      expect(
        db
          .prepareOnce('SELECT id,payload,channel_idx,timestamp,local_order FROM meshcore_messages')
          .get(),
      ).toEqual({
        id: 1,
        payload: 'synthetic historical DM',
        channel_idx: 0,
        timestamp: 1_700_000_000_576,
        local_order: null,
      });
      expect(db.pragma('user_version', { simple: true })).toBe(CURRENT_SCHEMA_VERSION);
      runSchemaUpgrade(db);
      expect(db.prepareOnce('SELECT COUNT(*) AS n FROM meshcore_messages').get()).toEqual({ n: 1 });
    } finally {
      db.close();
    }
  });

  it('creates node_environment_telemetry with its index when upgrading a v50 database', () => {
    const db = new NodeSqliteDB(':memory:');
    try {
      db.execScript(`CREATE TABLE position_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT, node_id INTEGER NOT NULL,
        latitude REAL NOT NULL, longitude REAL NOT NULL, recorded_at INTEGER NOT NULL
      );`);
      db.pragma('user_version = 50');
      runSchemaUpgrade(db);
      const cols = (
        db.prepareOnce('PRAGMA table_info(node_environment_telemetry)').all() as { name: string }[]
      ).map((c) => c.name);
      expect(cols).toEqual(
        expect.arrayContaining([
          'protocol',
          'node_id',
          'recorded_at',
          'temperature',
          'relative_humidity',
          'barometric_pressure',
          'uv_index',
          'source',
        ]),
      );
      expect(
        db
          .prepareOnce(
            `SELECT 1 AS ok FROM sqlite_master WHERE type='index' AND name='idx_node_env_telemetry_node_time'`,
          )
          .get(),
      ).toEqual({ ok: 1 });
      const indexCols = (
        db.prepareOnce(`PRAGMA index_info('idx_node_env_telemetry_node_time')`).all() as {
          name: string;
        }[]
      ).map((c) => c.name);
      expect(indexCols).toEqual(expect.arrayContaining(['identity_id', 'protocol', 'node_id']));
      expect(CURRENT_SCHEMA_VERSION).toBeGreaterThanOrEqual(56);
      expect(db.pragma('user_version', { simple: true })).toBe(CURRENT_SCHEMA_VERSION);
    } finally {
      db.close();
    }
  });

  it('creates idx_node_env_telemetry_node_time including identity_id on fresh sync', () => {
    const db = new NodeSqliteDB(':memory:');
    try {
      runSchemaUpgrade(db);
      const cols = (
        db.prepareOnce(`PRAGMA index_info('idx_node_env_telemetry_node_time')`).all() as {
          name: string;
        }[]
      ).map((c) => c.name);
      expect(cols).toEqual(
        expect.arrayContaining(['protocol', 'identity_id', 'node_id', 'recorded_at']),
      );
    } finally {
      db.close();
    }
  });

  it.each(['linux', 'darwin', 'win32'])(
    'rebuilds v49 MeshCore indexes to retain distinct recipients on %s',
    () => {
      const db = new NodeSqliteDB(':memory:');
      try {
        runSchemaUpgrade(db);
        db.execScript(`DROP INDEX idx_mc_msg_dedup; DROP INDEX idx_mc_msg_dedup_null_sender;
        CREATE UNIQUE INDEX idx_mc_msg_dedup ON meshcore_messages(sender_id,timestamp,channel_idx,payload) WHERE sender_id IS NOT NULL;
        CREATE UNIQUE INDEX idx_mc_msg_dedup_null_sender ON meshcore_messages(timestamp,channel_idx,payload) WHERE sender_id IS NULL;`);
        const insert = db.prepareOnce(
          `INSERT INTO meshcore_messages(sender_id,payload,channel_idx,timestamp,to_node) VALUES (?,'command',-1,1700000000000,?)`,
        );
        insert.run(1, 2);
        insert.run(null, 2);
        db.pragma('user_version = 49');
        runSchemaUpgrade(db);
        for (const sender of [1, null]) {
          for (const recipient of [null, 0, 3, 0xffffffff]) insert.run(sender, recipient);
          expect(() => insert.run(sender, 2)).toThrow();
          expect(() => insert.run(sender, null)).toThrow();
        }
        const rows = db
          .prepareOnce('SELECT id,sender_id,to_node FROM meshcore_messages ORDER BY id')
          .all();
        expect(rows).toHaveLength(10);
        const indexes = db
          .prepareOnce(
            "SELECT name,sql FROM sqlite_master WHERE name IN ('idx_mc_msg_dedup','idx_mc_msg_dedup_null_sender') ORDER BY name",
          )
          .all();
        runSchemaUpgrade(db);
        expect(
          db.prepareOnce('SELECT id,sender_id,to_node FROM meshcore_messages ORDER BY id').all(),
        ).toEqual(rows);
        expect(
          db
            .prepareOnce(
              "SELECT name,sql FROM sqlite_master WHERE name IN ('idx_mc_msg_dedup','idx_mc_msg_dedup_null_sender') ORDER BY name",
            )
            .all(),
        ).toEqual(indexes);
      } finally {
        db.close();
      }
    },
  );

  it.each(['linux', 'darwin', 'win32'])(
    'keeps another recipient sending when an acked DM exists on %s',
    () => {
      const db = new NodeSqliteDB(':memory:');
      try {
        runSchemaUpgrade(db);
        const timestamp = Date.now();
        db.prepareOnce(
          `INSERT INTO meshcore_messages(sender_id,payload,channel_idx,timestamp,to_node,status)
        VALUES (1,'command',-1,?,2,'sending'),(1,'command',-1,?,3,'acked')`,
        ).run(timestamp, timestamp);
        runSchemaUpgrade(db);
        expect(
          db.prepareOnce('SELECT to_node,status FROM meshcore_messages ORDER BY id').all(),
        ).toEqual([
          { to_node: 2, status: 'sending' },
          { to_node: 3, status: 'acked' },
        ]);
      } finally {
        db.close();
      }
    },
  );

  it('brings a new database to CURRENT_SCHEMA_VERSION with retention defaults', () => {
    dir = mkdtempSync(join(tmpdir(), 'mesh-schema-test-'));
    const dbPath = join(dir, 'test.db');
    const db = new NodeSqliteDB(dbPath);
    db.pragma('journal_mode = WAL');
    runSchemaUpgrade(db);
    expect(db.pragma('user_version', { simple: true })).toBe(CURRENT_SCHEMA_VERSION);
    const rows = db.prepare('SELECT key FROM app_settings ORDER BY key').all() as { key: string }[];
    expect(rows.map((r) => r.key)).toEqual([
      'meshcomMessageRetentionCount',
      'meshcomMessageRetentionEnabled',
      'meshcoreMessageRetentionCount',
      'meshcoreMessageRetentionEnabled',
      'meshtasticMessageRetentionCount',
      'meshtasticMessageRetentionEnabled',
      'reticulumMessageRetentionCount',
      'reticulumMessageRetentionEnabled',
      'rrcMessageRetentionCount',
      'rrcMessageRetentionEnabled',
    ]);
    db.close();
  });

  it('upgrades a legacy minimal schema and stamps CURRENT_SCHEMA_VERSION', () => {
    dir = mkdtempSync(join(tmpdir(), 'mesh-schema-test-'));
    const dbPath = join(dir, 'legacy.db');
    const db = new NodeSqliteDB(dbPath);
    db.execScript('CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT);');
    db.pragma('user_version = 3');
    runSchemaUpgrade(db);
    expect(db.pragma('user_version', { simple: true })).toBe(CURRENT_SCHEMA_VERSION);
    const mcCols = db.prepare('PRAGMA table_info(meshcore_contacts)').all() as { name: string }[];
    expect(mcCols.some((c) => c.name === 'public_key')).toBe(true);
    const reticulumCols = db.prepare('PRAGMA table_info(reticulum_messages)').all() as {
      name: string;
    }[];
    expect(reticulumCols.some((c) => c.name === 'received_via')).toBe(true);
    db.close();
  });

  it('repairs corrupt repeater last_advert from hop history and invalid GPS', () => {
    dir = mkdtempSync(join(tmpdir(), 'mesh-schema-repair-'));
    const db = new NodeSqliteDB(join(dir, 'test.db'));
    db.pragma('journal_mode = WAL');
    runSchemaUpgrade(db);

    db.prepareOnce(
      `INSERT INTO meshcore_contacts (node_id, public_key, contact_type, last_advert, adv_lat, adv_lon, on_radio)
       VALUES (?, ?, 2, 6, 34.0, 2147.48, 1)`,
    ).run(0xabc, 'aa'.repeat(32));
    db.prepareOnce(
      `INSERT INTO meshcore_hop_history (node_id, timestamp, hops, snr, rssi)
       VALUES (?, ?, 3, 1.0, -90)`,
    ).run(0xabc, 1_781_401_113_001);

    runSchemaUpgrade(db);

    const row = db
      .prepareOnce('SELECT last_advert, adv_lon FROM meshcore_contacts WHERE node_id = ?')
      .get(0xabc) as { last_advert: number | null; adv_lon: number | null };
    expect(row.last_advert).toBe(1_781_401_113);
    expect(row.adv_lon).toBeNull();
    db.close();
  });

  it('repairs NULL messages.status including rows with null received_via and packet_id', () => {
    dir = mkdtempSync(join(tmpdir(), 'mesh-schema-null-status-'));
    const db = new NodeSqliteDB(join(dir, 'test.db'));
    db.pragma('journal_mode = WAL');
    runSchemaUpgrade(db);

    const ts = Date.now();
    db.prepareOnce(
      `INSERT INTO messages (sender_id, payload, channel, timestamp, packet_id, status, received_via)
       VALUES (1, 'with packet', 0, ?, 42, NULL, 'rf')`,
    ).run(ts);
    db.prepareOnce(
      `INSERT INTO messages (sender_id, payload, channel, timestamp, packet_id, status, received_via)
       VALUES (2, 'emoji only', 0, ?, NULL, NULL, NULL)`,
    ).run(ts + 1);

    runSchemaUpgrade(db);

    const nullCount = (
      db.prepareOnce('SELECT COUNT(*) as c FROM messages WHERE status IS NULL').get() as {
        c: number;
      }
    ).c;
    expect(nullCount).toBe(0);
    const statuses = db
      .prepareOnce('SELECT payload, status FROM messages ORDER BY timestamp')
      .all() as { payload: string; status: string }[];
    expect(statuses).toEqual([
      { payload: 'with packet', status: 'acked' },
      { payload: 'emoji only', status: 'acked' },
    ]);
    db.close();
  });

  it('converts millisecond nodes.last_heard to Unix seconds (v36)', () => {
    dir = mkdtempSync(join(tmpdir(), 'mesh-schema-last-heard-'));
    const db = new NodeSqliteDB(join(dir, 'test.db'));
    db.pragma('journal_mode = WAL');
    runSchemaUpgrade(db);

    db.prepareOnce(
      `INSERT INTO nodes (node_id, last_heard, source) VALUES (1, ?, 'rf'), (2, ?, 'rf')`,
    ).run(1_781_468_253_215, 1_781_468_200);

    runSchemaUpgrade(db);

    const rows = db.prepareOnce('SELECT node_id, last_heard FROM nodes ORDER BY node_id').all() as {
      node_id: number;
      last_heard: number;
    }[];
    expect(rows[0].last_heard).toBe(1_781_468_253);
    expect(rows[1].last_heard).toBe(1_781_468_200);
    db.close();
  });

  it('dedupes meshcore_messages with null sender_id', () => {
    dir = mkdtempSync(join(tmpdir(), 'mesh-schema-mc-null-'));
    const db = new NodeSqliteDB(join(dir, 'test.db'));
    db.pragma('journal_mode = WAL');
    runSchemaUpgrade(db);
    db.execScript('DROP INDEX IF EXISTS idx_mc_msg_dedup_null_sender');

    const insert = db.prepareOnce(
      `INSERT INTO meshcore_messages (sender_id, payload, channel_idx, timestamp)
       VALUES (NULL, ?, 0, ?)`,
    );
    insert.run('hello', 1_774_000_000_000);
    insert.run('hello', 1_774_000_000_000);

    runSchemaUpgrade(db);

    const count = (
      db.prepareOnce('SELECT COUNT(*) as cnt FROM meshcore_messages').get() as { cnt: number }
    ).cnt;
    expect(count).toBe(1);
    db.close();
  });

  it('skips meshcore dedup DROP when both unique indexes already exist', () => {
    dir = mkdtempSync(join(tmpdir(), 'mesh-schema-mc-dedup-fast-'));
    const db = new NodeSqliteDB(join(dir, 'test.db'));
    db.pragma('journal_mode = WAL');
    runSchemaUpgrade(db);

    const insert = db.prepareOnce(
      `INSERT INTO meshcore_messages (sender_id, payload, channel_idx, timestamp)
       VALUES (?, ?, 0, ?)`,
    );
    insert.run(1, 'keep', 1_774_000_000_001);
    // Second open must keep unique indexes (duplicate insert fails).
    runSchemaUpgrade(db);
    expect(() => insert.run(1, 'keep', 1_774_000_000_001)).toThrow();

    const count = (
      db.prepareOnce('SELECT COUNT(*) as cnt FROM meshcore_messages').get() as { cnt: number }
    ).cnt;
    expect(count).toBe(1);
    db.close();
  });

  it('removes orphan meshtastic sending rows when acked twin exists', () => {
    dir = mkdtempSync(join(tmpdir(), 'mesh-schema-orphan-send-'));
    const db = new NodeSqliteDB(join(dir, 'test.db'));
    db.pragma('journal_mode = WAL');
    runSchemaUpgrade(db);

    const ts = Date.now() - 60_000;
    db.prepareOnce(
      `INSERT INTO messages (sender_id, payload, channel, timestamp, packet_id, status)
       VALUES (100, 'test', 1, ?, 111, 'sending'), (100, 'test', 1, ?, 222, 'acked')`,
    ).run(ts, ts + 1000);

    runSchemaUpgrade(db);

    const rows = db.prepareOnce('SELECT status FROM messages ORDER BY packet_id').all() as {
      status: string;
    }[];
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe('acked');
    db.close();
  });

  it('clamps future meshcore last_advert beyond RTC skew', () => {
    dir = mkdtempSync(join(tmpdir(), 'mesh-schema-future-advert-'));
    const db = new NodeSqliteDB(join(dir, 'test.db'));
    db.pragma('journal_mode = WAL');
    runSchemaUpgrade(db);

    const futureSec = Math.floor(Date.now() / 1000) + 86_400;
    db.prepareOnce(
      `INSERT INTO meshcore_contacts (node_id, public_key, last_advert, on_radio)
       VALUES (?, ?, ?, 1)`,
    ).run(0xabc, 'bb'.repeat(32), futureSec);

    runSchemaUpgrade(db);

    const row = db
      .prepareOnce('SELECT last_advert FROM meshcore_contacts WHERE node_id = ?')
      .get(0xabc) as { last_advert: number };
    expect(row.last_advert).toBeLessThanOrEqual(Math.floor(Date.now() / 1000));
    db.close();
  });

  it('deletes orphan meshcore_hop_history rows without contacts', () => {
    dir = mkdtempSync(join(tmpdir(), 'mesh-schema-orphan-hop-'));
    const db = new NodeSqliteDB(join(dir, 'test.db'));
    db.pragma('journal_mode = WAL');
    runSchemaUpgrade(db);

    db.prepareOnce(
      `INSERT INTO meshcore_hop_history (node_id, timestamp, hops, snr, rssi)
       VALUES (999, ?, 1, 0, -90)`,
    ).run(Date.now());

    runSchemaUpgrade(db);

    const count = (
      db.prepareOnce('SELECT COUNT(*) as cnt FROM meshcore_hop_history').get() as { cnt: number }
    ).cnt;
    expect(count).toBe(0);
    db.close();
  });

  it('collapses case-variant reticulum_destinations onto lowercase 32-hex PK (v43)', () => {
    dir = mkdtempSync(join(tmpdir(), 'mesh-schema-rns-hash-'));
    const db = new NodeSqliteDB(join(dir, 'test.db'));
    db.pragma('journal_mode = WAL');
    runSchemaUpgrade(db);

    const upper = 'AABBCCDDEEFF00112233445566778899';
    const lower = upper.toLowerCase();
    db.prepareOnce(
      `INSERT INTO reticulum_destinations
         (destination_hash, display_name, last_heard, favorited, icon_name, icon_color)
       VALUES (?, 'Alice', 100, 1, NULL, NULL)`,
    ).run(upper);
    db.prepareOnce(
      `INSERT INTO reticulum_destinations
         (destination_hash, display_name, last_heard, favorited, icon_name, icon_color)
       VALUES (?, NULL, 200, 0, 'star', 'amber')`,
    ).run(lower);

    runSchemaUpgrade(db);

    const rows = db
      .prepareOnce('SELECT * FROM reticulum_destinations ORDER BY destination_hash')
      .all() as Record<string, unknown>[];
    expect(rows).toHaveLength(1);
    expect(rows[0]?.destination_hash).toBe(lower);
    expect(rows[0]?.display_name).toBe('Alice');
    expect(rows[0]?.favorited).toBe(1);
    expect(rows[0]?.icon_name).toBe('star');
    expect(rows[0]?.icon_color).toBe('amber');
    expect(rows[0]?.last_heard).toBe(200);
    db.close();
  });

  it('v48 backfill promotes last_heard rows to is_contact when upgrading from <48', () => {
    dir = mkdtempSync(join(tmpdir(), 'mesh-schema-v48-backfill-'));
    const db = new NodeSqliteDB(join(dir, 'test.db'));
    db.pragma('journal_mode = WAL');
    runSchemaUpgrade(db);

    const hash = 'ab'.repeat(16);
    db.prepareOnce(
      `INSERT INTO reticulum_destinations (destination_hash, display_name, last_heard, is_contact, favorited)
       VALUES (?, 'Legacy', 1700000000, 0, 0)`,
    ).run(hash);
    db.pragma('user_version = 47');

    runSchemaUpgrade(db);

    const row = db
      .prepareOnce(
        'SELECT is_contact, last_heard FROM reticulum_destinations WHERE destination_hash = ?',
      )
      .get(hash) as { is_contact: number; last_heard: number };
    expect(row.is_contact).toBe(1);
    expect(row.last_heard).toBe(1700000000);
    expect(db.pragma('user_version', { simple: true })).toBe(CURRENT_SCHEMA_VERSION);

    // Already at v48: clearing is_contact must not be re-promoted on startup.
    db.prepareOnce(
      `UPDATE reticulum_destinations SET is_contact = 0 WHERE destination_hash = ?`,
    ).run(hash);
    runSchemaUpgrade(db);
    const after = db
      .prepareOnce('SELECT is_contact FROM reticulum_destinations WHERE destination_hash = ?')
      .get(hash) as { is_contact: number };
    expect(after.is_contact).toBe(0);
    db.close();
  });

  it('rejects database newer than CURRENT_SCHEMA_VERSION without mutating schema', () => {
    dir = mkdtempSync(join(tmpdir(), 'mesh-schema-too-new-'));
    const db = new NodeSqliteDB(join(dir, 'too-new.db'));
    db.execScript('CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT);');
    db.pragma(`user_version = ${CURRENT_SCHEMA_VERSION + 1}`);

    expect(() => {
      runSchemaUpgrade(db);
    }).toThrow(DatabaseSchemaTooNewError);
    expect(db.pragma('user_version', { simple: true })).toBe(CURRENT_SCHEMA_VERSION + 1);

    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='app_settings'")
      .all();
    expect(tables).toHaveLength(0);
    db.close();
  });

  it('promotes stale meshcore room sending rows to acked', () => {
    dir = mkdtempSync(join(tmpdir(), 'mesh-schema-mc-room-send-'));
    const db = new NodeSqliteDB(join(dir, 'test.db'));
    db.pragma('journal_mode = WAL');
    runSchemaUpgrade(db);

    const staleTs = Date.now() - 60_000;
    db.prepareOnce(
      `INSERT INTO meshcore_messages (sender_id, payload, channel_idx, timestamp, status, room_server_id)
       VALUES (?, ?, -2, ?, 'sending', ?)`,
    ).run(0xabc, 'test post', staleTs, 0xdef);

    runSchemaUpgrade(db);

    const row = db
      .prepareOnce('SELECT status FROM meshcore_messages WHERE sender_id = ?')
      .get(0xabc) as { status: string };
    expect(row.status).toBe('acked');
    db.close();
  });

  it('removes orphan meshcore sending rows when acked twin exists', () => {
    dir = mkdtempSync(join(tmpdir(), 'mesh-schema-mc-orphan-send-'));
    const db = new NodeSqliteDB(join(dir, 'test.db'));
    db.pragma('journal_mode = WAL');
    runSchemaUpgrade(db);

    const ts = Date.now() - 60_000;
    db.prepareOnce(
      `INSERT INTO meshcore_messages (sender_id, payload, channel_idx, timestamp, status)
       VALUES (?, ?, 0, ?, 'sending'), (?, ?, 0, ?, 'acked')`,
    ).run(100, 'hello', ts, 100, 'hello', ts + 1000);

    runSchemaUpgrade(db);

    const count = (
      db.prepareOnce('SELECT COUNT(*) as cnt FROM meshcore_messages').get() as { cnt: number }
    ).cnt;
    expect(count).toBe(1);
    const row = db.prepareOnce('SELECT status FROM meshcore_messages').get() as { status: string };
    expect(row.status).toBe('acked');
    db.close();
  });

  it('purges MeshCore contact hw_model rows from meshtastic nodes table', () => {
    dir = mkdtempSync(join(tmpdir(), 'mesh-schema-purge-mc-nodes-'));
    const db = new NodeSqliteDB(join(dir, 'test.db'));
    db.pragma('journal_mode = WAL');
    runSchemaUpgrade(db);

    db.prepareOnce(
      `INSERT INTO nodes (node_id, hw_model, source) VALUES (1, 'RAK4631', 'rf'), (2, 'Repeater', 'rf')`,
    ).run();

    runSchemaUpgrade(db);

    const rows = db.prepareOnce('SELECT node_id FROM nodes ORDER BY node_id').all() as {
      node_id: number;
    }[];
    expect(rows).toEqual([{ node_id: 1 }]);
    db.close();
  });

  it('repairs meshtastic inbound messages with NULL status to acked', () => {
    dir = mkdtempSync(join(tmpdir(), 'mesh-schema-null-status-'));
    const db = new NodeSqliteDB(join(dir, 'test.db'));
    db.pragma('journal_mode = WAL');
    runSchemaUpgrade(db);

    db.prepareOnce(
      `INSERT INTO messages (sender_id, payload, channel, timestamp, packet_id, status, received_via)
       VALUES (100, 'hi', 0, ?, 999, NULL, 'rf')`,
    ).run(Date.now());

    runSchemaUpgrade(db);

    const row = db.prepareOnce('SELECT status FROM messages').get() as { status: string };
    expect(row.status).toBe('acked');
    db.close();
  });

  it('adds chat_outbox.priority to legacy outbox rows with a normal default', () => {
    dir = mkdtempSync(join(tmpdir(), 'mesh-schema-outbox-priority-'));
    const db = new NodeSqliteDB(join(dir, 'test.db'));
    db.execScript(`
      CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT);
      CREATE TABLE chat_outbox (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        protocol TEXT NOT NULL,
        view_key TEXT NOT NULL,
        channel INTEGER NOT NULL,
        to_node INTEGER,
        payload TEXT NOT NULL,
        reply_id INTEGER,
        status TEXT NOT NULL DEFAULT 'queued',
        error TEXT,
        attempt_count INTEGER NOT NULL DEFAULT 0,
        next_retry_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        group_id TEXT,
        group_index INTEGER,
        group_total INTEGER
      );
      INSERT INTO chat_outbox (protocol, view_key, channel, payload, created_at, updated_at)
        VALUES ('meshtastic', 'ch:0', 0, 'legacy', 1, 1);
    `);
    db.pragma(`user_version = ${CURRENT_SCHEMA_VERSION}`);
    runSchemaUpgrade(db);

    const legacy = db
      .prepareOnce("SELECT priority FROM chat_outbox WHERE payload = 'legacy'")
      .get() as { priority: string };
    expect(legacy.priority).toBe('normal');
    const legacyIdentity = db
      .prepareOnce("SELECT identity_id FROM chat_outbox WHERE payload = 'legacy'")
      .get() as { identity_id: string | null };
    expect(legacyIdentity.identity_id).toBeNull();

    db.prepareOnce(
      `INSERT INTO chat_outbox (protocol, view_key, channel, payload, created_at, updated_at, priority)
       VALUES ('meshcore', 'ch:0', 0, 'mayday', 2, 2, 'emergency')`,
    ).run();
    const emergency = db
      .prepareOnce("SELECT priority FROM chat_outbox WHERE payload = 'mayday'")
      .get() as { priority: string };
    expect(emergency.priority).toBe('emergency');
    db.close();
  });

  it.each(['linux', 'darwin', 'win32'])(
    'sweeps duplicate RF DMs once when upgrading below v52 on %s',
    () => {
      const db = new NodeSqliteDB(':memory:');
      try {
        runSchemaUpgrade(db);
        db.pragma('user_version = 51');
        const insert = db.prepareOnce(
          `INSERT INTO meshcore_messages
             (sender_id, payload, channel_idx, timestamp, to_node, received_via)
           VALUES (?, ?, ?, ?, ?, ?)`,
        );
        insert.run(1, 'same', -1, 1_000, 2, 'rf');
        insert.run(1, 'same', -1, 1_000 + 120_000, 2, 'rf');
        insert.run(1, 'same', -1, 1_000 + 240_001, 2, 'rf');
        insert.run(1, 'mqtt twin', -1, 3_000, 2, 'mqtt');
        insert.run(1, 'mqtt twin', -1, 3_100, 2, 'mqtt');
        insert.run(1, 'group', 0, 1_000, null, 'rf');
        insert.run(1, 'group', 0, 1_050, null, 'rf');

        runSchemaUpgrade(db);

        expect(db.prepareOnce('SELECT payload FROM meshcore_messages ORDER BY id').all()).toEqual([
          { payload: 'same' },
          { payload: 'same' },
          { payload: 'mqtt twin' },
          { payload: 'mqtt twin' },
          { payload: 'group' },
          { payload: 'group' },
        ]);
        expect(db.pragma('user_version', { simple: true })).toBe(CURRENT_SCHEMA_VERSION);

        insert.run(3, 'again', -1, 5_000, 4, 'rf');
        insert.run(3, 'again', -1, 5_100, 4, 'rf');
        runSchemaUpgrade(db);
        expect(
          db
            .prepareOnce("SELECT COUNT(*) AS n FROM meshcore_messages WHERE payload = 'again'")
            .get(),
        ).toEqual({ n: 2 });
      } finally {
        db.close();
      }
    },
  );

  it('promotes a populated scheduled_broadcasts_new before ensureTablesOnly creates main', () => {
    const db = new NodeSqliteDB(':memory:');
    try {
      db.execScript(`
        CREATE TABLE scheduled_broadcasts_new (
          slot INTEGER PRIMARY KEY CHECK (slot BETWEEN 1 AND 12),
          label TEXT NOT NULL DEFAULT '',
          text TEXT NOT NULL DEFAULT '',
          enabled INTEGER NOT NULL DEFAULT 0,
          interval TEXT NOT NULL DEFAULT 'weekly',
          time_of_day_min INTEGER NOT NULL DEFAULT 540 CHECK (time_of_day_min BETWEEN 0 AND 1439),
          weekday INTEGER CHECK (weekday IS NULL OR weekday BETWEEN 0 AND 6),
          day_of_month INTEGER CHECK (day_of_month IS NULL OR day_of_month BETWEEN 1 AND 31),
          anchor_ymd TEXT,
          next_due_at INTEGER,
          last_attempt_at INTEGER,
          last_result_json TEXT,
          targets_json TEXT NOT NULL DEFAULT '[]',
          updated_at INTEGER NOT NULL
        );
        INSERT INTO scheduled_broadcasts_new (slot, text, enabled, interval, updated_at)
        VALUES (4, 'orphan-upgrade', 1, 'weekly', 4);
      `);
      expect(
        db
          .prepareOnce(
            "SELECT name FROM sqlite_master WHERE type='table' AND name='scheduled_broadcasts'",
          )
          .get(),
      ).toBeUndefined();

      runSchemaUpgrade(db);

      expect(
        db
          .prepareOnce(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='scheduled_broadcasts_new'",
          )
          .get(),
      ).toBeUndefined();
      const saved = db
        .prepareOnce(`SELECT text FROM scheduled_broadcasts WHERE slot = 4`)
        .get() as { text: string };
      expect(saved.text).toBe('orphan-upgrade');
    } finally {
      db.close();
    }
  });
});
