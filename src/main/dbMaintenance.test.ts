// @vitest-environment node
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { NodeSqliteDB } from './db-compat';
import { runSchemaUpgrade } from './db-schema-sync';
import { runDatabaseMaintenance } from './dbMaintenance';
import { RENDERER_MEMORY_SAMPLE_MAX_ROWS } from './renderer-memory-samples';

describe('runDatabaseMaintenance', () => {
  let db: NodeSqliteDB;
  let dir: string;

  afterEach(() => {
    db.close();
  });

  function openDb(withFullSchema: boolean): NodeSqliteDB {
    dir = mkdtempSync(path.join(tmpdir(), 'mesh-db-maint-'));
    db = new NodeSqliteDB(path.join(dir, 'mesh.db'));
    if (withFullSchema) {
      runSchemaUpgrade(db);
    } else {
      db.execScript(`
        CREATE TABLE renderer_memory_samples (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          captured_at INTEGER NOT NULL,
          bytes INTEGER NOT NULL,
          source TEXT NOT NULL,
          app_version TEXT,
          session_id TEXT,
          js_heap_bytes INTEGER,
          total_js_heap_bytes INTEGER,
          dom_nodes INTEGER
        );
      `);
    }
    return db;
  }

  it('returns ok with duration and prunes stale renderer memory samples', () => {
    openDb(false);
    const insert = db.prepare(
      `INSERT INTO renderer_memory_samples (captured_at, bytes, source) VALUES (?, ?, ?)`,
    );
    const stale = Date.now() - 40 * 24 * 60 * 60 * 1000;
    for (let i = 0; i < RENDERER_MEMORY_SAMPLE_MAX_ROWS + 5; i++) {
      insert.run(stale + i, 100 + i, 'user-agent');
    }
    const before = (
      db.prepare(`SELECT COUNT(*) AS c FROM renderer_memory_samples`).get() as { c: number }
    ).c;
    expect(before).toBeGreaterThan(RENDERER_MEMORY_SAMPLE_MAX_ROWS);

    const result = runDatabaseMaintenance(db);

    expect(result).toEqual({ ok: true, durationMs: expect.any(Number) });
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
    const after = (
      db.prepare(`SELECT COUNT(*) AS c FROM renderer_memory_samples`).get() as { c: number }
    ).c;
    expect(after).toBeLessThanOrEqual(RENDERER_MEMORY_SAMPLE_MAX_ROWS);
  });

  it('runs on full schema without throwing', () => {
    openDb(true);
    expect(runDatabaseMaintenance(db)).toMatchObject({ ok: true });
  });
});
