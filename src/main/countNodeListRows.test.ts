import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { OFFLINE_MESHCORE_IDENTITY_ID } from '../shared/offlineProtocolIdentityIds';
import {
  countMeshcoreListableContacts,
  countMeshtasticListableNodes,
  countNodeListRows,
} from './countNodeListRows';
import { NodeSqliteDB } from './db-compat';

describe('countNodeListRows', () => {
  let directory: string;
  let db: NodeSqliteDB;

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-count-node-list-'));
    db = new NodeSqliteDB(path.join(directory, 'test.db'));
    db.execScript(`
      CREATE TABLE nodes (
        node_id INTEGER PRIMARY KEY,
        hw_model TEXT,
        last_heard INTEGER
      );
      CREATE TABLE meshcore_contacts (
        identity_id TEXT NOT NULL,
        node_id INTEGER NOT NULL,
        public_key TEXT,
        PRIMARY KEY (identity_id, node_id)
      );
    `);
  });

  afterEach(() => {
    db.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });

  it('excludes MeshCore contact-type hw_model rows from the Meshtastic listable count', () => {
    db.prepareOnce('INSERT INTO nodes (node_id, hw_model, last_heard) VALUES (?, ?, ?)').run(
      1,
      'T-Beam',
      1,
    );
    db.prepareOnce('INSERT INTO nodes (node_id, hw_model, last_heard) VALUES (?, ?, ?)').run(
      2,
      'Chat',
      2,
    );
    db.prepareOnce('INSERT INTO nodes (node_id, hw_model, last_heard) VALUES (?, ?, ?)').run(
      3,
      'Repeater',
      3,
    );
    db.prepareOnce('INSERT INTO nodes (node_id, hw_model, last_heard) VALUES (?, ?, ?)').run(
      4,
      null,
      4,
    );
    expect(countMeshtasticListableNodes(db)).toBe(2);
    expect(countNodeListRows(db, 'meshtastic')).toBe(2);
  });

  it('counts MeshCore contacts for the identity (not the shared nodes table)', () => {
    db.prepareOnce('INSERT INTO nodes (node_id, hw_model, last_heard) VALUES (?, ?, ?)').run(
      99,
      'T-Beam',
      1,
    );
    db.prepareOnce(
      'INSERT INTO meshcore_contacts (identity_id, node_id, public_key) VALUES (?, ?, ?)',
    ).run(OFFLINE_MESHCORE_IDENTITY_ID, 1, 'aa');
    db.prepareOnce(
      'INSERT INTO meshcore_contacts (identity_id, node_id, public_key) VALUES (?, ?, ?)',
    ).run(OFFLINE_MESHCORE_IDENTITY_ID, 2, 'bb');
    db.prepareOnce(
      'INSERT INTO meshcore_contacts (identity_id, node_id, public_key) VALUES (?, ?, ?)',
    ).run('other-profile', 3, 'cc');
    expect(countMeshcoreListableContacts(db, OFFLINE_MESHCORE_IDENTITY_ID)).toBe(2);
    expect(countNodeListRows(db, 'meshcore', OFFLINE_MESHCORE_IDENTITY_ID)).toBe(2);
  });
});
