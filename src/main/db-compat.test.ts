// @vitest-environment node
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, describe, expect, it } from 'vitest';

import { NodeSqliteDB } from './db-compat';

describe('NodeSqliteDB.backup (export snapshot pattern)', () => {
  let dir: string | undefined;

  afterEach(() => {
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
      dir = undefined;
    }
  });

  it('copies a WAL database via read-only connection backup()', () => {
    dir = mkdtempSync(join(tmpdir(), 'mesh-db-compat-wal-'));
    const dbPath = join(dir, 'live.db');
    const destPath = join(dir, 'export.db');

    const live = new NodeSqliteDB(dbPath);
    live.execScript('CREATE TABLE t (x INTEGER NOT NULL);');
    live.pragma('journal_mode = WAL');
    live.prepare('INSERT INTO t (x) VALUES (?)').run(42);

    const snapshot = new NodeSqliteDB(dbPath, { readonly: true });
    try {
      snapshot.backup(destPath);
    } finally {
      snapshot.close();
    }
    live.close();

    expect(existsSync(destPath)).toBe(true);
    const verify = new NodeSqliteDB(destPath, { readonly: true });
    try {
      const row = verify.prepare('SELECT x FROM t LIMIT 1').get<{ x: number }>();
      expect(row?.x).toBe(42);
    } finally {
      verify.close();
    }
  });

  it('allows read-only backup while another connection has an open transaction', () => {
    dir = mkdtempSync(join(tmpdir(), 'mesh-db-compat-txn-'));
    const dbPath = join(dir, 'live.db');
    const destPath = join(dir, 'export.db');

    const live = new NodeSqliteDB(dbPath);
    live.execScript('CREATE TABLE t (x INTEGER NOT NULL);');
    live.pragma('journal_mode = WAL');
    live.prepare('INSERT INTO t (x) VALUES (?)').run(1);
    live.execScript('BEGIN');
    live.prepare('INSERT INTO t (x) VALUES (?)').run(99);

    expect(() => {
      live.backup(destPath);
    }).toThrow(/cannot VACUUM from within a transaction/i);

    const snapshot = new NodeSqliteDB(dbPath, { readonly: true });
    try {
      snapshot.backup(destPath);
    } finally {
      snapshot.close();
    }

    expect(existsSync(destPath)).toBe(true);
    live.execScript('ROLLBACK');
    live.close();

    const verify = new NodeSqliteDB(destPath, { readonly: true });
    try {
      const rows = verify.prepare('SELECT COUNT(*) as c FROM t').get<{ c: number }>();
      expect(rows?.c).toBe(1);
    } finally {
      verify.close();
    }
  });

  it('preserves an existing backup file when VACUUM INTO fails and writes 0o600 on POSIX (MAIN-14)', () => {
    dir = mkdtempSync(join(tmpdir(), 'mesh-db-compat-atomic-'));
    const dbPath = join(dir, 'live.db');
    const destPath = join(dir, 'export.db');
    writeFileSync(destPath, 'existing-good-backup', 'utf8');

    const live = new NodeSqliteDB(dbPath);
    try {
      live.execScript('CREATE TABLE t (x INTEGER NOT NULL);');
      live.prepare('INSERT INTO t (x) VALUES (?)').run(7);
      live.execScript('BEGIN');
      expect(() => {
        live.backup(destPath);
      }).toThrow(/cannot VACUUM from within a transaction/i);
      // Existing backup must NOT have been deleted before VACUUM INTO failed.
      expect(existsSync(destPath)).toBe(true);
      expect(readFileSync(destPath, 'utf8')).toBe('existing-good-backup');
      live.execScript('ROLLBACK');

      // Successful backup replaces existing file atomically with mode 0o600 on POSIX.
      live.backup(destPath);
      if (process.platform !== 'win32') {
        expect(statSync(destPath).mode & 0o777).toBe(0o600);
      }
      const verify = new NodeSqliteDB(destPath, { readonly: true });
      try {
        expect(verify.prepare('SELECT x FROM t').get()).toEqual({ x: 7 });
      } finally {
        verify.close();
      }
    } finally {
      live.close();
    }
  });

  it('returns typed rows from generic get/all and keeps the untyped unknown path', () => {
    dir = mkdtempSync(join(tmpdir(), 'mesh-db-compat-generic-'));
    const db = new NodeSqliteDB(join(dir, 'rows.db'));
    try {
      db.execScript('CREATE TABLE t (id INTEGER NOT NULL, name TEXT NOT NULL);');
      db.prepare('INSERT INTO t (id, name) VALUES (?, ?)').run(1, 'alpha');

      const typed = db
        .prepare('SELECT id, name FROM t WHERE id = ?')
        .get<{ id: number; name: string }>(1);
      expect(typed).toEqual({ id: 1, name: 'alpha' });
      expect(db.prepare('SELECT id FROM t WHERE id = ?').get<{ id: number }>(99)).toBeUndefined();

      const typedRows = db
        .prepare('SELECT id, name FROM t ORDER BY id')
        .all<{ id: number; name: string }>();
      expect(typedRows).toEqual([{ id: 1, name: 'alpha' }]);

      const untyped = db.prepare('SELECT id, name FROM t WHERE id = ?').get(1);
      expect(untyped).toEqual({ id: 1, name: 'alpha' });
      const untypedRows = db.prepare('SELECT id FROM t').all();
      expect(untypedRows).toEqual([{ id: 1 }]);
    } finally {
      db.close();
    }
  });

  it('supports long destination filenames via short private staging directory without leaking temp dirs', () => {
    dir = mkdtempSync(join(tmpdir(), 'mesh-db-compat-long-'));
    const dbPath = join(dir, 'live.db');
    const longDestPath = join(dir, `${'a'.repeat(220)}.db`);

    const live = new NodeSqliteDB(dbPath);
    try {
      live.execScript('CREATE TABLE t (x INTEGER NOT NULL);');
      live.prepare('INSERT INTO t (x) VALUES (?)').run(123);
      live.backup(longDestPath);
      expect(existsSync(longDestPath)).toBe(true);
      if (process.platform !== 'win32') {
        expect(statSync(longDestPath).mode & 0o777).toBe(0o600);
      }
    } finally {
      live.close();
    }
  });
});
