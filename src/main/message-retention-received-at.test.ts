// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { joinUnderRoot } from '../shared/pathUnderRoot';
import { CHAT_RECEIPT_SEED_MAX_LEAD_MS } from '../shared/timeConstants';
import { pruneMeshcoreMessagesByCountOn, pruneMessagesByCountOn } from './database';
import { NodeSqliteDB } from './db-compat';
import { runSchemaUpgrade } from './db-schema-sync';

describe('message retention receive time', () => {
  let dir: string | undefined;

  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  function openDb(prefix: string): NodeSqliteDB {
    dir = mkdtempSync(joinUnderRoot(tmpdir(), prefix));
    const db = new NodeSqliteDB(joinUnderRoot(dir, 'test.db'));
    db.pragma('journal_mode = WAL');
    runSchemaUpgrade(db);
    return db;
  }

  it('ignores a receipt past the host-clock bound and keeps the newly received row', () => {
    const now = 1_700_000_000_000;
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const db = openDb('mesh-mt-retention-bound-');
    const insert = db.prepareOnce(
      `INSERT INTO messages (identity_id, sender_id, sender_name, payload, channel, timestamp, received_at, status)
       VALUES ('id', 1, 'x', ?, 0, ?, ?, 'acked')`,
    );
    insert.run('poisoned-clock', 1_000, now + CHAT_RECEIPT_SEED_MAX_LEAD_MS + 60_000);
    insert.run('just-received', 2_000, now);
    expect(pruneMessagesByCountOn(db, 1)).toBe(1);
    const kept = db.prepareOnce('SELECT payload FROM messages').all() as { payload: string }[];
    expect(kept.map((row) => row.payload)).toEqual(['just-received']);
    vi.restoreAllMocks();
    db.close();
  });

  it('keeps a recently received Meshtastic row ahead of a stale clock', () => {
    const db = openDb('mesh-mt-retention-recv-');
    const insert = db.prepareOnce(
      `INSERT INTO messages (identity_id, sender_id, sender_name, payload, channel, timestamp, received_at, status)
       VALUES ('id', 1, 'x', ?, 0, ?, ?, 'acked')`,
    );
    // Sender clock is new, but the row arrived long ago.
    insert.run('stale-clock', 9_000, 100);
    // Sender clock is old, but we just received it.
    insert.run('fresh-receive', 50, 8_000);
    insert.run('middle', 500, 500);
    expect(pruneMessagesByCountOn(db, 2)).toBe(1);
    const kept = (
      db.prepareOnce('SELECT payload FROM messages ORDER BY payload').all() as { payload: string }[]
    ).map((row) => row.payload);
    expect(kept).toEqual(['fresh-receive', 'middle']);
    const plan = db
      .prepareOnce(
        `EXPLAIN QUERY PLAN
         SELECT id FROM (
           SELECT id, ROW_NUMBER() OVER (
             PARTITION BY identity_id
             ORDER BY COALESCE(received_at, timestamp) DESC, id DESC
           ) AS rn FROM messages
         )`,
      )
      .all() as { detail: string }[];
    expect(plan.some((row) => row.detail.includes('idx_messages_identity_recv'))).toBe(true);
    db.close();
  });

  it('keeps a recently received MeshCore row ahead of a stale clock', () => {
    const db = openDb('mesh-mc-retention-recv-');
    const insert = db.prepareOnce(
      `INSERT INTO meshcore_messages (identity_id, sender_id, sender_name, payload, channel_idx, timestamp, received_at, status)
       VALUES ('id', 1, 'x', ?, 0, ?, ?, 'acked')`,
    );
    insert.run('stale-clock', 9_000, 100);
    insert.run('fresh-receive', 50, 8_000);
    insert.run('middle', 500, 500);
    expect(pruneMeshcoreMessagesByCountOn(db, 2)).toEqual({ chat: 1, room: 0 });
    const kept = (
      db.prepareOnce('SELECT payload FROM meshcore_messages ORDER BY payload').all() as {
        payload: string;
      }[]
    ).map((row) => row.payload);
    expect(kept).toEqual(['fresh-receive', 'middle']);
    const plan = db
      .prepareOnce(
        `EXPLAIN QUERY PLAN
         SELECT id FROM (
           SELECT id, ROW_NUMBER() OVER (
             PARTITION BY identity_id
             ORDER BY COALESCE(received_at, timestamp) DESC, id DESC
           ) AS rn FROM meshcore_messages
         )`,
      )
      .all() as { detail: string }[];
    expect(plan.some((row) => row.detail.includes('idx_mc_msgs_identity_recv'))).toBe(true);
    db.close();
  });
});
