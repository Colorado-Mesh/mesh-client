import { describe, expect, it } from 'vitest';

import { NodeSqliteDB } from './db-compat';
import { buildFtsMatchQuery, ensureMessageFtsTables } from './messageFts';

describe('buildFtsMatchQuery', () => {
  it('returns null for empty input', () => {
    expect(buildFtsMatchQuery('')).toBeNull();
    expect(buildFtsMatchQuery('   ')).toBeNull();
  });

  it('builds prefix match tokens', () => {
    expect(buildFtsMatchQuery('hello world')).toBe('"hello"* "world"*');
  });

  it('strips fts special chars from tokens', () => {
    expect(buildFtsMatchQuery('foo*bar')).toBe('"foobar"*');
  });
});

describe('MeshCom FTS table', () => {
  it('indexes text, sender, and destination and stays in sync on updates/deletes', () => {
    const db = new NodeSqliteDB(':memory:');
    try {
      db.execScript(`
        CREATE TABLE messages (id INTEGER PRIMARY KEY, payload TEXT);
        CREATE TABLE meshcore_messages (id INTEGER PRIMARY KEY, payload TEXT);
        CREATE TABLE reticulum_messages (id INTEGER PRIMARY KEY, payload TEXT);
        CREATE TABLE meshcom_messages (id INTEGER PRIMARY KEY, text TEXT, from_call TEXT, to_call_or_group TEXT);
      `);
      ensureMessageFtsTables(db);
      db.prepareOnce(
        'INSERT INTO meshcom_messages (id, text, from_call, to_call_or_group) VALUES (1, ?, ?, ?)',
      ).run('help needed', 'KD0ABC', 'ALL');
      const match = (term: string) =>
        db
          .prepareOnce(
            'SELECT rowid FROM meshcom_messages_fts WHERE meshcom_messages_fts MATCH ? ORDER BY rowid',
          )
          .all<{ rowid: number }>(term);
      expect(match('"help"*')).toEqual([{ rowid: 1 }]);
      expect(match('"KD0"*')).toEqual([{ rowid: 1 }]);
      db.prepareOnce('UPDATE meshcom_messages SET text = ? WHERE id = 1').run('all clear');
      expect(match('"help"*')).toEqual([]);
      expect(match('"all"*')).toEqual([{ rowid: 1 }]);
      db.prepareOnce('DELETE FROM meshcom_messages WHERE id = 1').run();
      expect(match('"all"*')).toEqual([]);
    } finally {
      db.close();
    }
  });
});
