// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { OFFLINE_MESHCOM_IDENTITY_ID } from '../shared/offlineProtocolIdentityIds';
import { NodeSqliteDB } from './db-compat';
import { runSchemaUpgrade } from './db-schema-sync';
import { parseLocalApiFocus, readLocalApiMessages, readLocalApiNodes } from './local-api-reads';

describe('local-api-reads', () => {
  let db: NodeSqliteDB;

  const run = (sql: string, ...params: unknown[]) => {
    db.prepareOnce(sql).run(...(params as never[]));
  };

  const columns = (table: string): string[] =>
    (db.prepareOnce(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);

  beforeEach(() => {
    db = new NodeSqliteDB(':memory:');
    runSchemaUpgrade(db);
  });

  afterEach(() => {
    db.close();
  });

  it('reads MeshCom rows from the offline persist slot, whatever the session id', () => {
    run(
      'INSERT INTO meshcom_messages (identity_id, from_call, text, timestamp) VALUES (?, ?, ?, 100)',
      OFFLINE_MESHCOM_IDENTITY_ID,
      'OE1ABC',
      'persisted',
    );
    run(
      'INSERT INTO meshcom_messages (identity_id, from_call, text, timestamp) VALUES (?, ?, ?, 200)',
      'id-session',
      'OE1ABC',
      'stray',
    );
    run(
      'INSERT INTO meshcom_contacts (callsign, identity_id, node_id, last_heard) VALUES (?, ?, 1, 100)',
      'OE1ABC',
      OFFLINE_MESHCOM_IDENTITY_ID,
    );
    const focus = { identityId: 'id-session', protocol: 'meshcom' as const };
    expect((readLocalApiMessages(db, focus, 10) as { text: string }[]).map((r) => r.text)).toEqual([
      'persisted',
    ]);
    expect((readLocalApiNodes(db, focus) as { callsign: string }[]).map((r) => r.callsign)).toEqual(
      ['OE1ABC'],
    );
  });

  it('scopes Reticulum messages to the identity, newest first, within the limit', () => {
    run(
      'INSERT INTO reticulum_messages (identity_id, sender_id, payload, timestamp) VALUES (?, ?, ?, ?)',
      'ret-a',
      'peer',
      'old',
      100,
    );
    run(
      'INSERT INTO reticulum_messages (identity_id, sender_id, payload, timestamp) VALUES (?, ?, ?, ?)',
      'ret-a',
      'peer',
      'new',
      200,
    );
    run(
      'INSERT INTO reticulum_messages (identity_id, sender_id, payload, timestamp) VALUES (?, ?, ?, ?)',
      'ret-b',
      'peer',
      'other',
      300,
    );
    const focus = { identityId: 'ret-a', protocol: 'reticulum' as const };
    expect(
      (readLocalApiMessages(db, focus, 1) as { payload: string }[]).map((r) => r.payload),
    ).toEqual(['new']);
  });

  it('documents that Meshtastic nodes and Reticulum destinations have no identity column', () => {
    // The Local API doc says these two routes return every identity's rows; this pins why.
    expect(columns('nodes')).not.toContain('identity_id');
    expect(columns('reticulum_destinations')).not.toContain('identity_id');
  });

  it.each([
    [null, null],
    [{ identityId: 'x', protocol: 'carrier-pigeon' }, null],
    [{ identityId: '  ', protocol: 'meshcore' }, null],
    [{ identityId: 7, protocol: 'meshcore' }, null],
    [
      { identityId: ' id-1 ', protocol: 'reticulum' },
      { identityId: 'id-1', protocol: 'reticulum' },
    ],
  ])('parses focus %j as %j', (raw, expected) => {
    expect(parseLocalApiFocus(raw)).toEqual(expected);
  });

  it('returns nothing without a focus', () => {
    expect(readLocalApiNodes(db, null)).toEqual([]);
    expect(readLocalApiMessages(db, null, 10)).toEqual([]);
  });
});
