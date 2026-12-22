// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { OFFLINE_MESHTASTIC_IDENTITY_ID } from '../shared/offlineProtocolIdentityIds';
import type * as DatabaseModule from './database';
import { NodeSqliteDB } from './db-compat';
import { runSchemaUpgrade } from './db-schema-sync';

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-merge-identity-'));
vi.mock('electron', () => ({
  app: { getPath: () => profile, getVersion: () => '1.0.0', isPackaged: false },
}));
let runtime: typeof DatabaseModule;
let sourceDir: string;

beforeEach(async () => {
  vi.resetModules();
  runtime = await import('./database');
  runtime.initDatabase();
  sourceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-merge-source-'));
});
afterEach(() => {
  runtime.closeDatabase();
  for (const file of fs.readdirSync(profile))
    fs.rmSync(path.join(profile, file), { recursive: true, force: true });
  fs.rmSync(sourceDir, { recursive: true, force: true });
});
afterAll(() => {
  fs.rmSync(profile, { recursive: true, force: true });
});

function writeSource(
  rows: {
    identity: string;
    payload: string;
    meshBeacon?: string | null;
    localOutbound?: number;
  }[],
): string {
  const sourcePath = path.join(sourceDir, 'source.db');
  const source = new NodeSqliteDB(sourcePath);
  try {
    runSchemaUpgrade(source);
    const insert = source.prepareOnce(
      `INSERT INTO messages (identity_id, sender_id, sender_name, payload, channel, timestamp, mesh_beacon, local_outbound)
       VALUES (?, 7, 'A', ?, 0, 1000, ?, ?)`,
    );
    for (const row of rows) {
      insert.run(row.identity, row.payload, row.meshBeacon ?? null, row.localOutbound ?? 0);
    }
  } finally {
    source.close();
  }
  return sourcePath;
}

function targetRows(): { identity_id: string; payload: string }[] {
  return runtime
    .getDatabase()
    .prepareOnce('SELECT identity_id, payload FROM messages ORDER BY payload, identity_id')
    .all() as { identity_id: string; payload: string }[];
}

describe('mergeDatabase mesh-profile identity', () => {
  it('keeps each merged message in its profile and stamps unattributed rows to Home', () => {
    const sourcePath = writeSource([
      { identity: 'mp:travel:mt', payload: 'travel line' },
      { identity: '', payload: 'old line' },
    ]);
    expect(runtime.mergeDatabase(sourcePath).messagesAdded).toBe(2);
    expect(targetRows()).toEqual([
      { identity_id: OFFLINE_MESHTASTIC_IDENTITY_ID, payload: 'old line' },
      { identity_id: 'mp:travel:mt', payload: 'travel line' },
    ]);
  });

  it('sanitizes merged mesh beacon metadata and preserves the local outbound flag', () => {
    const sourcePath = writeSource([
      {
        identity: 'mp:travel:mt',
        payload: 'beacon',
        meshBeacon: JSON.stringify({
          source: 'port37',
          offerChannelName: 'Ops',
          psk: 'secret',
        }),
        localOutbound: 1,
      },
      {
        identity: 'mp:travel:mt',
        payload: 'bad beacon',
        meshBeacon: JSON.stringify({ source: 'evil', psk: 'secret' }),
        localOutbound: 0,
      },
    ]);
    expect(runtime.mergeDatabase(sourcePath).messagesAdded).toBe(2);
    const rows = runtime
      .getDatabase()
      .prepareOnce('SELECT payload, mesh_beacon, local_outbound FROM messages ORDER BY payload')
      .all() as { payload: string; mesh_beacon: string | null; local_outbound: number }[];
    expect(rows).toEqual([
      {
        payload: 'bad beacon',
        mesh_beacon: null,
        local_outbound: 0,
      },
      {
        payload: 'beacon',
        mesh_beacon: JSON.stringify({ source: 'port37', offerChannelName: 'Ops' }),
        local_outbound: 1,
      },
    ]);
  });

  it('imports a message that only another profile already holds', () => {
    runtime
      .getDatabase()
      .prepareOnce(
        `INSERT INTO messages (identity_id, sender_id, sender_name, payload, channel, timestamp)
         VALUES ('mp:travel:mt', 7, 'A', 'same line', 0, 1000)`,
      )
      .run();
    const sourcePath = writeSource([
      { identity: OFFLINE_MESHTASTIC_IDENTITY_ID, payload: 'same line' },
    ]);
    expect(runtime.mergeDatabase(sourcePath).messagesAdded).toBe(1);
    expect(targetRows()).toEqual([
      { identity_id: 'mp:travel:mt', payload: 'same line' },
      { identity_id: OFFLINE_MESHTASTIC_IDENTITY_ID, payload: 'same line' },
    ]);
    // The same message again in the same profile is skipped.
    expect(runtime.mergeDatabase(sourcePath).messagesAdded).toBe(0);
  });
});
