// @vitest-environment node
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-db-test-'));

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn(() => tmpDir),
    getVersion: vi.fn(() => '1.0.0'),
    isPackaged: false,
  },
}));

describe('database shutdown runtime', () => {
  beforeEach(() => {
    vi.resetModules();
    for (const file of fs.readdirSync(tmpDir)) {
      fs.rmSync(path.join(tmpDir, file), { force: true, recursive: true });
    }
  });

  afterEach(() => {
    vi.resetModules();
  });

  it('getDatabaseIfOpen returns null after closeDatabase', async () => {
    const { closeDatabase, DATABASE_CLOSED_MESSAGE, getDatabase, getDatabaseIfOpen, initDatabase } =
      await import('./database');

    initDatabase();
    expect(getDatabaseIfOpen()).not.toBeNull();
    closeDatabase();
    expect(getDatabaseIfOpen()).toBeNull();
    expect(() => getDatabase()).toThrow(DATABASE_CLOSED_MESSAGE);
  });

  it('closes leaked handle and resets launch flag when initDatabase fails with DatabaseSchemaTooNewError (MAIN-11)', async () => {
    const { NodeSqliteDB } = await import('./db-compat');
    const dbPath = path.join(tmpDir, 'mesh-client.db');
    const future = new NodeSqliteDB(dbPath);
    future.pragma('user_version = 999999');
    future.close();

    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { getDatabase, initDatabase, wasDatabaseCreatedThisLaunch } =
        await import('./database');
      const { isDatabaseSchemaTooNewError } = await import('./db-schema-sync');

      let caught: unknown;
      try {
        initDatabase();
      } catch (e) {
        caught = e;
      }
      expect(isDatabaseSchemaTooNewError(caught)).toBe(true);
      expect(wasDatabaseCreatedThisLaunch()).toBe(false);
      // Handle was closed and db singleton stayed null — a follow-up getDatabase() must NOT
      // return an open unmigrated handle; it must reject with DatabaseSchemaTooNewError again.
      let caughtAgain: unknown;
      try {
        getDatabase();
      } catch (e) {
        caughtAgain = e;
      }
      expect(isDatabaseSchemaTooNewError(caughtAgain)).toBe(true);
    } finally {
      errSpy.mockRestore();
    }
  });

  it('deleteMeshcoreContactOn deletes legacy empty-identity contacts for the Home offline profile (MAIN-10)', async () => {
    const { OFFLINE_MESHCORE_IDENTITY_ID } = await import('../shared/offlineProtocolIdentityIds');
    const { deleteMeshcoreContactOn, closeDatabase, getDatabase, initDatabase } =
      await import('./database');
    initDatabase();
    const db = getDatabase();
    try {
      db.prepare(
        `INSERT INTO meshcore_contacts (identity_id, node_id, public_key, contact_type) VALUES (?, ?, ?, ?)`,
      ).run('', 42, 'aa'.repeat(32), 1);
      db.prepare(
        `INSERT INTO meshcore_contacts (identity_id, node_id, public_key, contact_type) VALUES (?, ?, ?, ?)`,
      ).run('mp:travel', 42, 'bb'.repeat(32), 1);

      const res = deleteMeshcoreContactOn(db, OFFLINE_MESHCORE_IDENTITY_ID, 42);
      expect(res.changes).toBe(1);
      const remaining = db
        .prepare('SELECT identity_id FROM meshcore_contacts WHERE node_id = 42')
        .all() as { identity_id: string }[];
      expect(remaining).toEqual([{ identity_id: 'mp:travel' }]);
    } finally {
      closeDatabase();
    }
  });
});
