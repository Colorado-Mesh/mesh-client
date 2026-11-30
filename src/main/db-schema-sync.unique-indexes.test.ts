// @vitest-environment node
/**
 * Contract + regression tests for CREATE UNIQUE INDEX in schema sync.
 *
 * When adding a new UNIQUE index to INDEX_DDLS, you must:
 * 1. Add dedupe (or equivalent) in structuralUpgrades before that index can be created on dirty DBs.
 * 2. Append the index name to UNIQUE_INDEX_NAMES_WITH_DEDUPE_PATH below (contract test).
 * 3. Add a regression test that drops the index, inserts duplicates on the indexed key, and
 *    asserts runSchemaUpgrade() succeeds (see existing examples).
 */
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { afterEach, describe, expect, it } from 'vitest';

import { joinUnderRoot } from '../shared/pathUnderRoot';
import { NodeSqliteDB } from './db-compat';
import { INDEX_DDLS, runSchemaUpgrade } from './db-schema-sync';

/** Must stay in sync with every `CREATE UNIQUE INDEX` in INDEX_DDLS — contract test enforces this. */
const UNIQUE_INDEX_NAMES_WITH_DEDUPE_PATH = new Set([
  'idx_reaction_dedup',
  'idx_msg_packet_dedup',
  'idx_mc_msg_dedup',
  'idx_mc_msg_dedup_null_sender',
  'idx_meshcom_msg_id',
]);

function parseUniqueIndexNamesFromDdls(ddls: readonly string[]): Set<string> {
  const names = new Set<string>();
  for (const ddl of ddls) {
    const oneLine = ddl.replace(/\s+/g, ' ').trim();
    const m = /CREATE UNIQUE INDEX IF NOT EXISTS\s+(\w+)/i.exec(oneLine);
    if (m) names.add(m[1]);
  }
  return names;
}

describe('unique index contract (INDEX_DDLS vs dedupe coverage)', () => {
  it('every CREATE UNIQUE INDEX has a registered dedupe path name', () => {
    const fromDdl = parseUniqueIndexNamesFromDdls(INDEX_DDLS);
    expect(fromDdl).toEqual(UNIQUE_INDEX_NAMES_WITH_DEDUPE_PATH);
  });
});

// Each case opens a DB and runs runSchemaUpgrade twice; allow headroom on slow CI.
describe(
  'runSchemaUpgrade tolerates missing unique indexes + duplicate keys',
  { timeout: 30_000 },
  () => {
    let dir: string | undefined;

    afterEach(() => {
      if (dir) {
        rmSync(dir, { recursive: true, force: true });
        dir = undefined;
      }
    });

    function openFreshUpgradedDb(name: string): NodeSqliteDB {
      dir = mkdtempSync(joinUnderRoot(tmpdir(), 'mesh-uniq-test-'));
      const dbPath = joinUnderRoot(dir, name);
      const db = new NodeSqliteDB(dbPath);
      runSchemaUpgrade(db);
      return db;
    }

    it('idx_msg_packet_dedup: dedupes duplicate (sender_id, packet_id) rows', () => {
      const db = openFreshUpgradedDb('packet.db');
      db.execScript('DROP INDEX IF EXISTS idx_msg_packet_dedup');
      db.prepare(
        `INSERT INTO messages (sender_id, sender_name, payload, channel, timestamp, packet_id)
       VALUES (42, 'n', 'p1', 0, 1000, 999)`,
      ).run();
      db.prepare(
        `INSERT INTO messages (sender_id, sender_name, payload, channel, timestamp, packet_id)
       VALUES (42, 'n', 'p2', 0, 1001, 999)`,
      ).run();
      runSchemaUpgrade(db);
      const n = (
        db
          .prepare('SELECT COUNT(*) as c FROM messages WHERE sender_id = 42 AND packet_id = 999')
          .get() as {
          c: number;
        }
      ).c;
      expect(n).toBe(1);
      expect(
        db
          .prepare(
            `SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_msg_packet_dedup' LIMIT 1`,
          )
          .get(),
      ).toBeDefined();
      db.close();
    });

    it('idx_reaction_dedup: dedupes duplicate (sender_id, reply_id, emoji) rows', () => {
      const db = openFreshUpgradedDb('reaction.db');
      db.execScript('DROP INDEX IF EXISTS idx_reaction_dedup');
      db.prepare(
        `INSERT INTO messages (sender_id, sender_name, payload, channel, timestamp, reply_id, emoji)
       VALUES (1, 'a', 'x', 0, 100, 5, 10)`,
      ).run();
      db.prepare(
        `INSERT INTO messages (sender_id, sender_name, payload, channel, timestamp, reply_id, emoji)
       VALUES (1, 'a', 'x2', 0, 101, 5, 10)`,
      ).run();
      runSchemaUpgrade(db);
      const n = (
        db
          .prepare('SELECT COUNT(*) as c FROM messages WHERE reply_id = 5 AND emoji = 10')
          .get() as {
          c: number;
        }
      ).c;
      expect(n).toBe(1);
      expect(
        db
          .prepare(
            `SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_reaction_dedup' LIMIT 1`,
          )
          .get(),
      ).toBeDefined();
      db.close();
    });

    it('idx_mc_msg_dedup: dedupes duplicate (sender_id, timestamp, channel_idx, payload) rows', () => {
      const db = openFreshUpgradedDb('mc.db');
      db.execScript('DROP INDEX IF EXISTS idx_mc_msg_dedup');
      db.prepare(
        `INSERT INTO meshcore_messages (sender_id, sender_name, payload, channel_idx, timestamp)
       VALUES (7, 'u', 'same', 2, 5000)`,
      ).run();
      db.prepare(
        `INSERT INTO meshcore_messages (sender_id, sender_name, payload, channel_idx, timestamp)
       VALUES (7, 'u', 'same', 2, 5000)`,
      ).run();
      runSchemaUpgrade(db);
      const n = (
        db
          .prepare(
            'SELECT COUNT(*) as c FROM meshcore_messages WHERE sender_id = 7 AND channel_idx = 2 AND payload = ?',
          )
          .get('same') as { c: number }
      ).c;
      expect(n).toBe(1);
      expect(
        db
          .prepare(
            `SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_mc_msg_dedup' LIMIT 1`,
          )
          .get(),
      ).toBeDefined();
      db.close();
    });

    it('idx_mc_msg_dedup_null_sender: dedupes duplicate null sender channel rows', () => {
      const db = openFreshUpgradedDb('mc-null.db');
      db.execScript('DROP INDEX IF EXISTS idx_mc_msg_dedup_null_sender');
      db.prepare(
        `INSERT INTO meshcore_messages (sender_id, sender_name, payload, channel_idx, timestamp)
       VALUES (NULL, 'u', 'same', 0, 5000)`,
      ).run();
      db.prepare(
        `INSERT INTO meshcore_messages (sender_id, sender_name, payload, channel_idx, timestamp)
       VALUES (NULL, 'u', 'same', 0, 5000)`,
      ).run();
      runSchemaUpgrade(db);
      const n = (
        db
          .prepare(
            'SELECT COUNT(*) as c FROM meshcore_messages WHERE sender_id IS NULL AND channel_idx = 0 AND payload = ?',
          )
          .get('same') as { c: number }
      ).c;
      expect(n).toBe(1);
      expect(
        db
          .prepare(
            `SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_mc_msg_dedup_null_sender' LIMIT 1`,
          )
          .get(),
      ).toBeDefined();
      db.close();
    });

    it.each([1, null])(
      'rebuilding MeshCore indexes deduplicates within recipient for sender %s',
      (sender) => {
        const db = openFreshUpgradedDb('mc-recipients.db');
        try {
          db.execScript('DROP INDEX idx_mc_msg_dedup; DROP INDEX idx_mc_msg_dedup_null_sender;');
          const insert =
            db.prepareOnce(`INSERT INTO meshcore_messages(sender_id,payload,channel_idx,timestamp,to_node)
          VALUES (?,'command',-1,1700000000000,?)`);
          for (const recipient of [null, 0, 2, 3]) {
            insert.run(sender, recipient);
            insert.run(sender, recipient);
          }
          runSchemaUpgrade(db);
          expect(db.prepareOnce('SELECT to_node FROM meshcore_messages ORDER BY id').all()).toEqual(
            [{ to_node: null }, { to_node: 0 }, { to_node: 2 }, { to_node: 3 }],
          );
          for (const recipient of [null, 0, 2, 3])
            expect(() => insert.run(sender, recipient)).toThrow();
        } finally {
          db.close();
        }
      },
    );

    it('idx_meshcom_msg_id: dedupes duplicate (identity_id, msg_id) rows', () => {
      const db = openFreshUpgradedDb('meshcom.db');
      db.execScript('DROP INDEX IF EXISTS idx_meshcom_msg_id');
      db.prepare(
        `INSERT INTO meshcom_messages (identity_id, msg_id, from_call, text, channel_idx, timestamp)
       VALUES ('offline-meshcom', 'm1', 'N0CALL', 'a', 0, 1000)`,
      ).run();
      db.prepare(
        `INSERT INTO meshcom_messages (identity_id, msg_id, from_call, text, channel_idx, timestamp)
       VALUES ('offline-meshcom', 'm1', 'N0CALL', 'b', 0, 1001)`,
      ).run();
      runSchemaUpgrade(db);
      const n = (
        db
          .prepare(
            `SELECT COUNT(*) as c FROM meshcom_messages
             WHERE identity_id = 'offline-meshcom' AND msg_id = 'm1'`,
          )
          .get() as { c: number }
      ).c;
      expect(n).toBe(1);
      expect(
        db
          .prepare(
            `SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_meshcom_msg_id' LIMIT 1`,
          )
          .get(),
      ).toBeDefined();
      db.close();
    });

    /** The four dedup indexes as builds before the identity-scoped keys created them. */
    const PRE_IDENTITY_DEDUP_INDEXES = `
      DROP INDEX IF EXISTS idx_reaction_dedup;
      DROP INDEX IF EXISTS idx_msg_packet_dedup;
      DROP INDEX IF EXISTS idx_mc_msg_dedup;
      DROP INDEX IF EXISTS idx_mc_msg_dedup_null_sender;
      CREATE UNIQUE INDEX idx_reaction_dedup ON messages(sender_id, reply_id, emoji)
        WHERE emoji IS NOT NULL AND reply_id IS NOT NULL;
      CREATE UNIQUE INDEX idx_msg_packet_dedup ON messages(sender_id, packet_id)
        WHERE packet_id IS NOT NULL;
      CREATE UNIQUE INDEX idx_mc_msg_dedup
        ON meshcore_messages(sender_id, timestamp, channel_idx, payload, COALESCE(to_node, -1))
        WHERE sender_id IS NOT NULL;
      CREATE UNIQUE INDEX idx_mc_msg_dedup_null_sender
        ON meshcore_messages(timestamp, channel_idx, payload, COALESCE(to_node, -1))
        WHERE sender_id IS NULL;`;

    it('dedup indexes keep one copy of a packet per mesh profile after upgrade', () => {
      const db = openFreshUpgradedDb('identity-dedup.db');
      try {
        db.execScript(PRE_IDENTITY_DEDUP_INDEXES);
        const mt = db.prepareOnce(
          `INSERT OR IGNORE INTO messages (identity_id, sender_id, sender_name, payload, channel, timestamp, packet_id, reply_id, emoji)
           VALUES (?, 42, 'n', ?, 0, 1000, ?, ?, ?)`,
        );
        const mc = db.prepareOnce(
          `INSERT OR IGNORE INTO meshcore_messages (identity_id, sender_id, payload, channel_idx, timestamp)
           VALUES (?, ?, 'room post', -2, 5000)`,
        );
        mt.run('offline-meshtastic', 'sf', 999, null, null);
        mt.run('offline-meshtastic', 'tapback', null, 7, 10);
        mc.run('offline-meshcore', 7);
        mc.run('offline-meshcore', null);
        db.pragma('user_version = 57');
        runSchemaUpgrade(db);
        runSchemaUpgrade(db);
        // A second profile hearing the same packet keeps its own copy.
        expect(mt.run('mp:travel:mt', 'sf', 999, null, null).changes).toBe(1);
        expect(mt.run('mp:travel:mt', 'tapback', null, 7, 10).changes).toBe(1);
        expect(mc.run('mp:travel:mc', 7).changes).toBe(1);
        expect(mc.run('mp:travel:mc', null).changes).toBe(1);
        // The same packet again in the same profile is still a duplicate.
        expect(mt.run('mp:travel:mt', 'sf', 999, null, null).changes).toBe(0);
        expect(mt.run('mp:travel:mt', 'tapback', null, 7, 10).changes).toBe(0);
        expect(mc.run('mp:travel:mc', 7).changes).toBe(0);
        expect(mc.run('mp:travel:mc', null).changes).toBe(0);
        expect(
          (db.prepareOnce('SELECT COUNT(*) AS c FROM messages').get() as { c: number }).c,
        ).toBe(4);
        expect(
          (db.prepareOnce('SELECT COUNT(*) AS c FROM meshcore_messages').get() as { c: number }).c,
        ).toBe(4);
      } finally {
        db.close();
      }
    });

    it('rebuilt dedup indexes collapse duplicates only within one mesh profile', () => {
      const db = openFreshUpgradedDb('identity-dedup-dirty.db');
      try {
        db.execScript(`DROP INDEX idx_msg_packet_dedup; DROP INDEX idx_reaction_dedup;
          DROP INDEX idx_mc_msg_dedup; DROP INDEX idx_mc_msg_dedup_null_sender;`);
        const mt = db.prepareOnce(
          `INSERT INTO messages (identity_id, sender_id, sender_name, payload, channel, timestamp, packet_id)
           VALUES (?, 42, 'n', 'p', 0, 1000, 999)`,
        );
        const mc = db.prepareOnce(
          `INSERT INTO meshcore_messages (identity_id, sender_id, payload, channel_idx, timestamp)
           VALUES (?, 7, 'room post', -2, 5000)`,
        );
        for (const identity of ['offline-meshtastic', 'offline-meshtastic', 'mp:travel:mt']) {
          mt.run(identity);
        }
        for (const identity of ['offline-meshcore', 'offline-meshcore', 'mp:travel:mc']) {
          mc.run(identity);
        }
        db.pragma('user_version = 57');
        runSchemaUpgrade(db);
        expect(
          db.prepareOnce('SELECT identity_id FROM messages ORDER BY identity_id').all(),
        ).toEqual([{ identity_id: 'mp:travel:mt' }, { identity_id: 'offline-meshtastic' }]);
        expect(
          db.prepareOnce('SELECT identity_id FROM meshcore_messages ORDER BY identity_id').all(),
        ).toEqual([{ identity_id: 'mp:travel:mc' }, { identity_id: 'offline-meshcore' }]);
        const before = db
          .prepareOnce(
            "SELECT name, sql FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_%dedup%' ORDER BY name",
          )
          .all();
        runSchemaUpgrade(db);
        expect(
          db
            .prepareOnce(
              "SELECT name, sql FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_%dedup%' ORDER BY name",
            )
            .all(),
        ).toEqual(before);
      } finally {
        db.close();
      }
    });

    it('idx_mc_msg_dedup: UPDATE by natural key upgrades sending row to acked', () => {
      const db = openFreshUpgradedDb('mc-upsert.db');
      const senderId = 42;
      const ts = 1_700_000_000_000;
      const channelIdx = -2;
      const payload = 'room post body';
      db.prepare(
        `INSERT INTO meshcore_messages (sender_id, sender_name, payload, channel_idx, timestamp, status)
         VALUES (?, 'Me', ?, ?, ?, 'sending')`,
      ).run(senderId, payload, channelIdx, ts);
      const updated = db
        .prepare(
          `UPDATE meshcore_messages SET status = 'acked', packet_id = ?
           WHERE sender_id = ? AND timestamp = ? AND channel_idx = ? AND payload = ?`,
        )
        .run(0xdeadbeef, senderId, ts, channelIdx, payload);
      expect(updated.changes).toBe(1);
      const row = db
        .prepare(
          'SELECT status, packet_id FROM meshcore_messages WHERE sender_id = ? AND payload = ?',
        )
        .get(senderId, payload) as { status: string; packet_id: number };
      expect(row.status).toBe('acked');
      expect(row.packet_id).toBe(0xdeadbeef);
      db.close();
    });
  },
);
