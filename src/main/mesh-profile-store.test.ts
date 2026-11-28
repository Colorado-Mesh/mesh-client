// @vitest-environment node
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { HOBBYIST_SETTING_KEYS } from '../shared/hobbyistGapsContracts';
import {
  OFFLINE_MESHCORE_IDENTITY_ID,
  OFFLINE_MESHTASTIC_IDENTITY_ID,
} from '../shared/offlineProtocolIdentityIds';
import { NodeSqliteDB } from './db-compat';
import { runSchemaUpgrade } from './db-schema-sync';
import {
  createMeshProfile,
  ensureMeshProfileRegistry,
  getActiveMeshProfileStored,
  getMeshProfileStored,
  listMeshProfiles,
  MESH_PROFILE_DEFAULT_ID,
  readMeshProfileRegistry,
  setActiveMeshProfile,
} from './mesh-profile-store';

describe('mesh-profile-store', () => {
  let db: NodeSqliteDB;
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'mesh-profile-store-'));
    db = new NodeSqliteDB(join(dir, 'mesh.db'));
    runSchemaUpgrade(db);
  });

  afterEach(() => {
    db?.close();
    if (dir) {
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- test cleanup
      require('node:fs').rmSync(dir, { recursive: true, force: true });
    }
  });

  it('seeds Home profile with offline MT/MC identity ids', () => {
    ensureMeshProfileRegistry(db);
    const active = getActiveMeshProfileStored(db);
    expect(active?.id).toBe(MESH_PROFILE_DEFAULT_ID);
    expect(active?.meshtasticIdentityId).toBe(OFFLINE_MESHTASTIC_IDENTITY_ID);
    expect(active?.meshcoreIdentityId).toBe(OFFLINE_MESHCORE_IDENTITY_ID);
    const row = db
      .prepareOnce('SELECT value FROM app_settings WHERE key = ?')
      .get(HOBBYIST_SETTING_KEYS.activeMeshProfileId) as { value: string };
    expect(row.value).toBe(MESH_PROFILE_DEFAULT_ID);
  });

  it('assigns distinct identity ids to new profiles', () => {
    ensureMeshProfileRegistry(db);
    const travel = createMeshProfile(db, 'Travel');
    const stored = getMeshProfileStored(db, travel.id);
    expect(stored?.meshtasticIdentityId).not.toBe(OFFLINE_MESHTASTIC_IDENTITY_ID);
    expect(stored?.meshcoreIdentityId).not.toBe(OFFLINE_MESHCORE_IDENTITY_ID);
    expect(stored?.meshtasticIdentityId).not.toBe(stored?.meshcoreIdentityId);
  });

  it('isolates Meshtastic messages per profile identity_id', () => {
    ensureMeshProfileRegistry(db);
    const a = createMeshProfile(db, 'A');
    const b = createMeshProfile(db, 'B');
    const storedA = getMeshProfileStored(db, a.id)!;
    const storedB = getMeshProfileStored(db, b.id)!;
    db.prepareOnce(
      `INSERT INTO messages (identity_id, sender_id, sender_name, payload, channel, timestamp) VALUES (?, 1, 'n', 'msg-a', 0, 1)`,
    ).run(storedA.meshtasticIdentityId);
    db.prepareOnce(
      `INSERT INTO messages (identity_id, sender_id, sender_name, payload, channel, timestamp) VALUES (?, 1, 'n', 'msg-b', 0, 2)`,
    ).run(storedB.meshtasticIdentityId);
    const rowsA = db
      .prepareOnce(`SELECT payload FROM messages WHERE identity_id = ?`)
      .all(storedA.meshtasticIdentityId) as { payload: string }[];
    const rowsB = db
      .prepareOnce(`SELECT payload FROM messages WHERE identity_id = ?`)
      .all(storedB.meshtasticIdentityId) as { payload: string }[];
    expect(rowsA.map((r) => r.payload)).toEqual(['msg-a']);
    expect(rowsB.map((r) => r.payload)).toEqual(['msg-b']);
  });

  it('setActive switches active id', () => {
    const home = ensureMeshProfileRegistry(db)[0];
    const travel = createMeshProfile(db, 'Travel');
    setActiveMeshProfile(db, travel.id);
    expect(getActiveMeshProfileStored(db)?.id).toBe(travel.id);
    setActiveMeshProfile(db, home.id);
    expect(getActiveMeshProfileStored(db)?.id).toBe(home.id);
    expect(
      listMeshProfiles(db)
        .map((p) => p.id)
        .sort(),
    ).toEqual([home.id, travel.id].sort());
  });

  it('listMeshProfiles hides archived rows', () => {
    ensureMeshProfileRegistry(db);
    const travel = createMeshProfile(db, 'Travel');
    const registry = readMeshProfileRegistry(db);
    const archived = registry.map((p) => (p.id === travel.id ? { ...p, archived: true } : p));
    db.prepareOnce('INSERT OR REPLACE INTO app_settings(key, value) VALUES (?, ?)').run(
      'meshProfiles.registry',
      JSON.stringify(archived),
    );
    const visible = listMeshProfiles(db).map((p) => p.id);
    expect(visible).not.toContain(travel.id);
    expect(visible).toContain(MESH_PROFILE_DEFAULT_ID);
  });
});
