// @vitest-environment node
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  OFFLINE_MESHCORE_IDENTITY_ID,
  OFFLINE_MESHTASTIC_IDENTITY_ID,
} from '../shared/offlineProtocolIdentityIds';
import { NodeSqliteDB } from './db-compat';
import { CURRENT_SCHEMA_VERSION, runSchemaUpgrade } from './db-schema-sync';
import { claimLegacyMtMcIdentityOn } from './mtMcIdentityDb';

describe('MT/MC identity_id schema (v56)', () => {
  let db: NodeSqliteDB;
  let dir: string;

  afterEach(() => {
    db?.close();
    if (dir) {
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- test cleanup
      require('node:fs').rmSync(dir, { recursive: true, force: true });
    }
  });

  it('upgrades legacy v55-shaped DB with identity columns and offline backfill', () => {
    dir = mkdtempSync(join(tmpdir(), 'mesh-mt-mc-v56-'));
    db = new NodeSqliteDB(join(dir, 'mesh.db'));
    db.execScript(`
      CREATE TABLE messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sender_id INTEGER, sender_name TEXT, payload TEXT NOT NULL,
        channel INTEGER DEFAULT 0, timestamp INTEGER NOT NULL
      );
      CREATE TABLE meshcore_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sender_id INTEGER, payload TEXT NOT NULL, channel_idx INTEGER DEFAULT 0, timestamp INTEGER NOT NULL
      );
      CREATE TABLE meshcore_contacts (
        node_id INTEGER PRIMARY KEY,
        public_key TEXT NOT NULL
      );
      INSERT INTO messages (sender_id, sender_name, payload, channel, timestamp)
        VALUES (1, 'A', 'hello', 0, 1000);
      INSERT INTO meshcore_messages (sender_id, payload, channel_idx, timestamp)
        VALUES (2, 'mc', 0, 2000);
      INSERT INTO meshcore_contacts (node_id, public_key) VALUES (3, '${'a'.repeat(64)}');
    `);
    db.pragma('user_version = 55');
    runSchemaUpgrade(db);
    expect(db.pragma('user_version', { simple: true })).toBe(CURRENT_SCHEMA_VERSION);
    expect(
      db.prepareOnce("SELECT identity_id FROM messages WHERE payload = 'hello'").get() as {
        identity_id: string;
      },
    ).toEqual({ identity_id: OFFLINE_MESHTASTIC_IDENTITY_ID });
    expect(
      db.prepareOnce("SELECT identity_id FROM meshcore_messages WHERE payload = 'mc'").get() as {
        identity_id: string;
      },
    ).toEqual({ identity_id: OFFLINE_MESHCORE_IDENTITY_ID });
    const pkCols = (
      db.prepareOnce(`PRAGMA table_info('meshcore_contacts')`).all() as {
        name: string;
        pk: number;
      }[]
    ).filter((c) => c.pk > 0);
    expect(pkCols.map((c) => c.name)).toEqual(['identity_id', 'node_id']);
  });

  it('keeps Meshtastic/MeshCore chat rows isolated per identity_id', () => {
    db = new NodeSqliteDB(':memory:');
    runSchemaUpgrade(db);
    db.prepareOnce(
      `INSERT INTO messages (identity_id, sender_id, sender_name, payload, channel, timestamp)
       VALUES ('id-a', 1, 'A', 'mt-a', 0, 1)`,
    ).run();
    db.prepareOnce(
      `INSERT INTO messages (identity_id, sender_id, sender_name, payload, channel, timestamp)
       VALUES ('id-b', 1, 'B', 'mt-b', 0, 2)`,
    ).run();
    db.prepareOnce(
      `INSERT INTO meshcore_messages (identity_id, sender_id, payload, channel_idx, timestamp)
       VALUES ('id-a', 2, 'mc-a', 0, 3)`,
    ).run();
    db.prepareOnce(
      `INSERT INTO meshcore_messages (identity_id, sender_id, payload, channel_idx, timestamp)
       VALUES ('id-b', 2, 'mc-b', 0, 4)`,
    ).run();
    db.prepareOnce(
      `INSERT INTO meshcore_contacts (identity_id, node_id, public_key) VALUES ('id-a', 9, '${'b'.repeat(64)}')`,
    ).run();
    db.prepareOnce(
      `INSERT INTO meshcore_contacts (identity_id, node_id, public_key) VALUES ('id-b', 9, '${'c'.repeat(64)}')`,
    ).run();

    const mtA = db.prepareOnce(`SELECT payload FROM messages WHERE identity_id = 'id-a'`).all() as {
      payload: string;
    }[];
    const mtB = db.prepareOnce(`SELECT payload FROM messages WHERE identity_id = 'id-b'`).all() as {
      payload: string;
    }[];
    expect(mtA).toEqual([{ payload: 'mt-a' }]);
    expect(mtB).toEqual([{ payload: 'mt-b' }]);

    const mcA = db
      .prepareOnce(`SELECT payload FROM meshcore_messages WHERE identity_id = 'id-a'`)
      .all() as { payload: string }[];
    expect(mcA).toEqual([{ payload: 'mc-a' }]);

    const contactsBoth = db
      .prepareOnce(`SELECT identity_id, public_key FROM meshcore_contacts WHERE node_id = 9`)
      .all() as { identity_id: string; public_key: string }[];
    expect(contactsBoth).toHaveLength(2);
    expect(contactsBoth.map((r) => r.identity_id).sort()).toEqual(['id-a', 'id-b']);

    claimLegacyMtMcIdentityOn(db, 'meshtastic', 'claimed-mt');
    expect(
      db.prepareOnce(`SELECT COUNT(*) AS c FROM messages WHERE identity_id = ''`).get() as {
        c: number;
      },
    ).toEqual({ c: 0 });
  });

  it.each([
    ['meshtastic', OFFLINE_MESHTASTIC_IDENTITY_ID, 'mp:travel:mt'],
    ['meshcore', OFFLINE_MESHCORE_IDENTITY_ID, 'mp:travel:mc'],
  ] as const)(
    'leaves unstamped %s rows in Home when a travel profile hydrates first',
    (protocol, home, travel) => {
      db = new NodeSqliteDB(':memory:');
      runSchemaUpgrade(db);
      // Rows written after the v56 stamp with no identity (for example by an older merge).
      db.prepareOnce(
        `INSERT INTO messages (identity_id, sender_id, sender_name, payload, channel, timestamp)
         VALUES ('', 1, 'A', 'legacy-mt', 0, 1)`,
      ).run();
      db.prepareOnce(
        `INSERT INTO meshcore_messages (identity_id, sender_id, payload, channel_idx, timestamp)
         VALUES ('', 2, 'legacy-mc', 0, 2)`,
      ).run();
      db.prepareOnce(
        `INSERT INTO meshcore_contacts (identity_id, node_id, public_key) VALUES ('', 9, '${'d'.repeat(64)}')`,
      ).run();
      const table = protocol === 'meshtastic' ? 'messages' : 'meshcore_messages';
      const unstamped = () =>
        (
          db.prepareOnce(`SELECT COUNT(*) AS c FROM ${table} WHERE identity_id = ''`).get() as {
            c: number;
          }
        ).c;

      expect(claimLegacyMtMcIdentityOn(db, protocol, travel)).toEqual({ messages: 0, contacts: 0 });
      expect(unstamped()).toBe(1);

      const claimed = claimLegacyMtMcIdentityOn(db, protocol, home);
      expect(claimed.messages).toBe(1);
      expect(unstamped()).toBe(0);
      expect(
        (
          db
            .prepareOnce(`SELECT COUNT(*) AS c FROM ${table} WHERE identity_id = ?`)
            .get(travel) as {
            c: number;
          }
        ).c,
      ).toBe(0);
    },
  );
});
