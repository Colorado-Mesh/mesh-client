import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { NodeSqliteDB } from '../db-compat';
import { runSchemaUpgrade } from '../db-schema-sync';
import {
  clearMeshcomContactsOn,
  clearMeshcomDmMessagesOn,
  clearMeshcomMessagesByChannelOn,
  clearMeshcomMessagesOn,
  listMeshcomMessageChannelsOn,
  persistMeshcomMessage,
  pruneMeshcomContactsByCountOn,
  pruneMeshcomMessagesByCountOn,
  rebindMeshcomIdentityOn,
  registerMeshcomDbIpcHandlers,
  validateDeleteMeshcomContact,
  validateSaveMeshcomContact,
  validateSaveMeshcomMessage,
} from './meshcom-db-handlers';
import { registerMeshcomDbIpcFallbackHandlers } from './meshcom-db-handlers-fallback';

describe('registerMeshcomDbIpcHandlers sender guard', () => {
  // This module ships as its own bundle: a guard imported here would be a separate copy whose
  // suspended-sender set the session:clearData fence in index.ts never reaches.
  it("checks every channel with main's guard from deps", async () => {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const ipcMain = {
      handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) => {
        handlers.set(channel, fn);
      },
    };
    const assertIpcSender = vi.fn((_event: unknown, channel: string) => {
      throw new Error(`${channel}: fenced`);
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    registerMeshcomDbIpcHandlers({
      ipcMain: ipcMain as unknown as Parameters<typeof registerMeshcomDbIpcHandlers>[0]['ipcMain'],
      assertIpcSender,
      getDbForIpc: () => null,
      finishDbIpcHandler: (_channel, err) => {
        throw err;
      },
    });
    expect(handlers.size).toBeGreaterThan(0);
    for (const [channel, fn] of handlers) {
      await expect(Promise.resolve().then(() => fn({}))).rejects.toThrow(`${channel}: fenced`);
      expect(assertIpcSender).toHaveBeenCalledWith({}, channel);
    }
  });

  it('uses injected getDbForIpc and returns shutdown fallbacks when db is closed', async () => {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const getDbForIpc = vi.fn(() => null);
    registerMeshcomDbIpcHandlers({
      ipcMain: {
        handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) => {
          handlers.set(channel, fn);
        },
      } as unknown as Parameters<typeof registerMeshcomDbIpcHandlers>[0]['ipcMain'],
      assertIpcSender: vi.fn(),
      getDbForIpc,
      finishDbIpcHandler: (_channel, err) => {
        throw err;
      },
    });
    expect(await handlers.get('db:getMeshcomMessages')?.({}, 'offline-meshcom')).toEqual([]);
    expect(
      await handlers.get('db:saveMeshcomMessage')?.({}, { text: 'hi', timestamp: 1000 }),
    ).toEqual({ changes: 0 });
    expect(await handlers.get('db:getMeshcomContacts')?.({}, 'offline-meshcom')).toEqual([]);
    expect(getDbForIpc).toHaveBeenCalledWith('db:getMeshcomMessages');
    expect(getDbForIpc).toHaveBeenCalledWith('db:saveMeshcomMessage');
    expect(getDbForIpc).toHaveBeenCalledWith('db:getMeshcomContacts');
  });

  it('does not acknowledge db:deleteMeshcomContact as a no-op when the database is closed', () => {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    registerMeshcomDbIpcHandlers({
      ipcMain: {
        handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) => {
          handlers.set(channel, fn);
        },
      } as unknown as Parameters<typeof registerMeshcomDbIpcHandlers>[0]['ipcMain'],
      assertIpcSender: vi.fn(),
      getDbForIpc: () => null,
      finishDbIpcHandler: (_channel, err) => {
        throw err;
      },
    });
    expect(() =>
      handlers.get('db:deleteMeshcomContact')?.({}, 'offline-meshcom', 'W1AW-1'),
    ).toThrow(/database unavailable/);
  });

  it('orders db:getMeshcomMessages by COALESCE(received_at, timestamp) DESC', () => {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const db = new NodeSqliteDB(':memory:');
    try {
      runSchemaUpgrade(db);
      registerMeshcomDbIpcHandlers({
        ipcMain: {
          handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) => {
            handlers.set(channel, fn);
          },
        } as unknown as Parameters<typeof registerMeshcomDbIpcHandlers>[0]['ipcMain'],
        assertIpcSender: vi.fn(),
        getDbForIpc: () => db,
        finishDbIpcHandler: (_channel, err) => {
          throw err;
        },
      });
      const ins = db.prepare(
        `INSERT INTO meshcom_messages (identity_id, msg_id, text, channel_idx, timestamp, received_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      );
      // Skewed future peer clock (timestamp 999999) received earlier than normal msg (received_at 2000).
      ins.run('mc-1', 'm-old-skewed', 'skewed-old', 0, 999_999, 1_000);
      ins.run('mc-1', 'm-newer', 'newer-receipt', 0, 2_000, 2_000);
      const rows = handlers.get('db:getMeshcomMessages')?.({}, 'mc-1', 0, 1) as { text: string }[];
      expect(rows.map((r) => r.text)).toEqual(['newer-receipt']);
    } finally {
      db.close();
    }
  });
});

describe('validateSaveMeshcomMessage', () => {
  it('accepts a minimal valid message', () => {
    expect(() => {
      validateSaveMeshcomMessage({
        text: 'hello',
        timestamp: Date.now(),
      });
    }).not.toThrow();
  });

  it('rejects missing text', () => {
    expect(() => {
      validateSaveMeshcomMessage({ timestamp: 1 });
    }).toThrow(/text/);
  });

  it('rejects invalid received_via', () => {
    expect(() => {
      validateSaveMeshcomMessage({
        text: 'x',
        timestamp: 1,
        received_via: 'carrier-pigeon',
      });
    }).toThrow(/received_via/);
  });

  it('accepts received_via network (gateway)', () => {
    expect(() => {
      validateSaveMeshcomMessage({
        text: 'x',
        timestamp: 1,
        received_via: 'network',
      });
    }).not.toThrow();
  });

  it('accepts GRC group channel_idx above 255 (e.g. SP 260)', () => {
    expect(() => {
      validateSaveMeshcomMessage({
        text: 'siema',
        timestamp: 1,
        channel_idx: 260,
      });
    }).not.toThrow();
    expect(() => {
      validateSaveMeshcomMessage({
        text: 'siema',
        timestamp: 1,
        channel_idx: 99999,
      });
    }).not.toThrow();
  });

  it('rejects channel_idx outside -1..99999', () => {
    expect(() => {
      validateSaveMeshcomMessage({
        text: 'x',
        timestamp: 1,
        channel_idx: 100000,
      });
    }).toThrow(/channel_idx/);
    expect(() => {
      validateSaveMeshcomMessage({
        text: 'x',
        timestamp: 1,
        channel_idx: 1.5,
      });
    }).toThrow(/channel_idx/);
  });
});

describe('validateSaveMeshcomContact', () => {
  it('accepts a callsign + node_id', () => {
    expect(() => {
      validateSaveMeshcomContact({
        callsign: 'OE1KFR-1',
        node_id: 1,
      });
    }).not.toThrow();
  });

  it('rejects empty callsign', () => {
    expect(() => {
      validateSaveMeshcomContact({ callsign: '  ', node_id: 1 });
    }).toThrow(/callsign/);
  });

  it('accepts explicit favorited 0/1', () => {
    expect(() => {
      validateSaveMeshcomContact({ callsign: 'OE1ABC-1', node_id: 2, favorited: 1 });
    }).not.toThrow();
    expect(() => {
      validateSaveMeshcomContact({ callsign: 'OE1ABC-1', node_id: 2, favorited: false });
    }).not.toThrow();
  });
});

describe('saveMeshcomContact favorited upsert SQL', () => {
  it('preserves existing favorited when the field is omitted on ingest upsert', async () => {
    const { readFileSync } = await import('node:fs');
    const { fileURLToPath } = await import('node:url');
    const path = await import('node:path');
    const src = readFileSync(
      path.join(path.dirname(fileURLToPath(import.meta.url)), 'meshcom-db-handlers.ts'),
      'utf8',
    );
    expect(src).toMatch(/WHEN @favorited_provided = 1 THEN excluded\.favorited/);
    expect(src).toMatch(/ELSE meshcom_contacts\.favorited/);
  });
});

describe('validateDeleteMeshcomContact', () => {
  it('uppercases callsign and trims identity (same as saveMeshcomContact)', () => {
    expect(validateDeleteMeshcomContact('  offline-meshcom  ', 'oe1kfr-1')).toEqual({
      identityId: 'offline-meshcom',
      callsign: 'OE1KFR-1',
    });
  });

  it('rejects empty identity or callsign', () => {
    expect(() => {
      validateDeleteMeshcomContact('', 'W1AW-1');
    }).toThrow(/identityId/);
    expect(() => {
      validateDeleteMeshcomContact('id', '  ');
    }).toThrow(/callsign/);
  });
});

describe('deleteMeshcomContact SQL', () => {
  it('deletes by identity_id and callsign PK', async () => {
    const { readFileSync } = await import('node:fs');
    const { fileURLToPath } = await import('node:url');
    const path = await import('node:path');
    const src = readFileSync(
      path.join(path.dirname(fileURLToPath(import.meta.url)), 'meshcom-db-handlers.ts'),
      'utf8',
    );
    expect(src).toMatch(/DELETE FROM meshcom_contacts WHERE identity_id = \? AND callsign = \?/);
  });
});

describe('pruneMeshcomMessagesByCountOn', () => {
  it('keeps the newest N rows per identity_id ordered by SQL_CHAT_RECEIPT_ORDER_MS', () => {
    const run = vi.fn().mockReturnValue({ changes: 7 });
    const prepareOnce = vi.fn().mockReturnValue({ run });
    const db = { prepareOnce } as unknown as NodeSqliteDB;
    expect(pruneMeshcomMessagesByCountOn(db, 4000)).toBe(7);
    expect(prepareOnce).toHaveBeenCalledWith(
      expect.stringMatching(
        /PARTITION BY identity_id[\s\S]*ORDER BY COALESCE\(CASE WHEN received_at IS NOT NULL AND received_at <= @max_receipt THEN received_at END, timestamp\) DESC, id DESC/,
      ),
    );
    expect(run).toHaveBeenCalledWith({ max_receipt: expect.any(Number), cap: 4000 });
  });

  it('retains newer received_at rows over older rows with skewed future timestamps', () => {
    const db = new NodeSqliteDB(':memory:');
    try {
      runSchemaUpgrade(db);
      const ins = db.prepare(
        `INSERT INTO meshcom_messages (identity_id, msg_id, text, channel_idx, timestamp, received_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      );
      ins.run('mc-1', 'skewed', 'old-skewed', 0, 9_999_999, 1_000);
      ins.run('mc-1', 'recent', 'recent-rx', 0, 2_000, 2_000);
      expect(pruneMeshcomMessagesByCountOn(db, 1)).toBe(1);
      const kept = db
        .prepare('SELECT msg_id FROM meshcom_messages WHERE identity_id = ?')
        .all('mc-1') as { msg_id: string }[];
      expect(kept.map((r) => r.msg_id)).toEqual(['recent']);
    } finally {
      db.close();
    }
  });
});

describe('pruneMeshcomContactsByCountOn', () => {
  it('partitions contact pruning per identity_id and preserves favorited rows', () => {
    const db = new NodeSqliteDB(':memory:');
    try {
      runSchemaUpgrade(db);
      const ins = db.prepare(
        `INSERT INTO meshcom_contacts (callsign, identity_id, node_id, last_heard, favorited)
         VALUES (?, ?, ?, ?, ?)`,
      );
      // Identity A has 4 rows (1 favorited + 3 non-favorited), over cap=2.
      ins.run('FAV-1', 'id-a', 1, 10, 1);
      ins.run('OLD-1', 'id-a', 2, 100, 0);
      ins.run('MID-1', 'id-a', 3, 200, 0);
      ins.run('NEW-1', 'id-a', 4, 300, 0);
      // Identity B has 2 rows (under/at cap=2) with very old last_heard — must NOT be touched.
      ins.run('B-OLD-1', 'id-b', 10, 1, 0);
      ins.run('B-OLD-2', 'id-b', 11, 2, 0);

      expect(pruneMeshcomContactsByCountOn(db, 2)).toBe(2);

      const remainingA = (
        db
          .prepare('SELECT callsign FROM meshcom_contacts WHERE identity_id = ? ORDER BY callsign')
          .all('id-a') as { callsign: string }[]
      ).map((r) => r.callsign);
      const remainingB = (
        db
          .prepare('SELECT callsign FROM meshcom_contacts WHERE identity_id = ? ORDER BY callsign')
          .all('id-b') as { callsign: string }[]
      ).map((r) => r.callsign);

      expect(remainingA).toEqual(['FAV-1', 'NEW-1']);
      expect(remainingB).toEqual(['B-OLD-1', 'B-OLD-2']);
      // Re-running under cap is a no-op.
      expect(pruneMeshcomContactsByCountOn(db, 2)).toBe(0);
    } finally {
      db.close();
    }
  });
});

describe('persistMeshcomMessage', () => {
  it('updates the same logical message and remints a wrapped wire id', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'mesh-mc-save-'));
    try {
      const db = new NodeSqliteDB(path.join(dir, 'test.db'));
      runSchemaUpgrade(db);
      persistMeshcomMessage(db, {
        identity_id: 'offline-meshcom',
        msg_id: '1',
        from_call: 'N0CALL',
        to_call_or_group: '*',
        text: 'outbound',
        channel_idx: 0,
        timestamp: 1_000,
        status: 'acked',
      });
      persistMeshcomMessage(db, {
        identity_id: 'offline-meshcom',
        msg_id: '1',
        from_call: 'N0CALL',
        to_call_or_group: '*',
        text: 'outbound',
        channel_idx: 0,
        timestamp: 1_000,
        status: 'sent',
      });
      persistMeshcomMessage(db, {
        identity_id: 'offline-meshcom',
        msg_id: '1',
        from_call: 'SP2ONG',
        to_call_or_group: '*',
        text: 'inbound',
        channel_idx: 0,
        timestamp: 5_000,
      });
      persistMeshcomMessage(db, {
        identity_id: 'offline-meshcom',
        msg_id: '1',
        from_call: 'SP2ONG',
        to_call_or_group: '*',
        text: 'inbound',
        channel_idx: 0,
        timestamp: 5_000,
        status: 'failed',
      });
      const rows = db
        .prepareOnce(
          `SELECT msg_id, from_call, text, status, timestamp FROM meshcom_messages
           ORDER BY timestamp`,
        )
        .all() as {
        msg_id: string;
        from_call: string;
        text: string;
        status: string;
        timestamp: number;
      }[];
      expect(rows).toEqual([
        expect.objectContaining({
          msg_id: '1',
          from_call: 'N0CALL',
          text: 'outbound',
          status: 'sent',
          timestamp: 1_000,
        }),
        expect.objectContaining({
          msg_id: '1~5000',
          from_call: 'SP2ONG',
          text: 'inbound',
          status: 'failed',
          timestamp: 5_000,
        }),
      ]);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('rebindMeshcomIdentityOn', () => {
  it('moves messages and contacts from an ephemeral id into offline', () => {
    const run = vi.fn().mockReturnValue({ changes: 2 });
    const get = vi.fn().mockReturnValue(undefined);
    const prepareOnce = vi.fn((sql: string) => ({
      run,
      get,
      all: vi
        .fn()
        .mockReturnValue(
          sql.includes('SELECT id, msg_id FROM meshcom_messages')
            ? [{ id: 7, msg_id: 'dup-1' }]
            : [],
        ),
    }));
    const db = {
      prepareOnce,
      transaction: <T>(fn: () => T) => fn,
    } as unknown as NodeSqliteDB;
    // drop-logical + remint + move messages + merge + drop + move contacts
    expect(rebindMeshcomIdentityOn(db, 'id-old-session', 'offline-meshcom')).toEqual({
      changes: 12,
    });
    expect(prepareOnce).toHaveBeenCalledWith(
      expect.stringContaining('UPDATE meshcom_messages SET identity_id'),
    );
    expect(prepareOnce).toHaveBeenCalledWith(
      expect.stringContaining('UPDATE meshcom_contacts SET identity_id'),
    );
    expect(prepareOnce).toHaveBeenCalledWith(
      expect.stringContaining('UPDATE meshcom_messages SET msg_id = @msgId WHERE id = @id'),
    );
    expect(run).toHaveBeenCalledWith({ fromId: 'id-old-session', toId: 'offline-meshcom' });
    expect(run).toHaveBeenCalledWith({ msgId: 'dup-1-rb7', id: 7 });
  });

  it('no-ops when fromId equals toId', () => {
    const prepareOnce = vi.fn();
    const db = { prepareOnce } as unknown as NodeSqliteDB;
    expect(rebindMeshcomIdentityOn(db, 'offline-meshcom', 'offline-meshcom')).toEqual({
      changes: 0,
    });
    expect(prepareOnce).not.toHaveBeenCalled();
  });

  it('consolidates every non-toId bucket when fromId is *', () => {
    const bucketAll = vi.fn().mockReturnValue([{ id: 'id-a' }, { id: '' }, { id: 'id-b' }]);
    const run = vi.fn().mockReturnValue({ changes: 1 });
    const get = vi.fn().mockReturnValue(undefined);
    const prepareOnce = vi.fn((sql: string) => ({
      run,
      get,
      all: sql.includes('UNION') ? bucketAll : vi.fn().mockReturnValue([]),
    }));
    const db = {
      prepareOnce,
      transaction: <T>(fn: () => T) => fn,
    } as unknown as NodeSqliteDB;
    expect(rebindMeshcomIdentityOn(db, '*', 'offline-meshcom').changes).toBeGreaterThan(0);
    expect(bucketAll).toHaveBeenCalledWith('offline-meshcom', 'offline-meshcom');
    expect(run).toHaveBeenCalledWith({ fromId: 'id-a', toId: 'offline-meshcom' });
    expect(run).toHaveBeenCalledWith({ fromId: '', toId: 'offline-meshcom' });
    expect(run).toHaveBeenCalledWith({ fromId: 'id-b', toId: 'offline-meshcom' });
  });
});

describe('rebindMeshcomIdentityOn with NodeSqliteDB', () => {
  it('keeps distinct msg_id collisions and drops only logical duplicates', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'mesh-mc-rebind-'));
    try {
      const db = new NodeSqliteDB(path.join(dir, 'test.db'));
      runSchemaUpgrade(db);
      const insert = db.prepareOnce(
        `INSERT INTO meshcom_messages
           (identity_id, msg_id, from_call, text, channel_idx, timestamp)
         VALUES (?, ?, ?, ?, ?, ?)`,
      );
      // Same logical message under both identities — source should be dropped.
      insert.run('offline-meshcom', 'shared', 'N0CALL', 'same body', 0, 1000);
      insert.run('id-old', 'shared', 'N0CALL', 'same body', 0, 1000);
      // msg_id collision with different body — both must survive (source reminted).
      insert.run('offline-meshcom', 'collide', 'N0CALL', 'offline text', 0, 2000);
      insert.run('id-old', 'collide', 'N0PEER', 'orphan text', 312, 2001);
      // Source-only id — moves unchanged.
      insert.run('id-old', 'only-src', 'N0CALL', 'orphan only', 0, 3000);
      // Null msg_id under source — moves; unrelated identity untouched.
      insert.run('id-old', null, 'N0CALL', 'null id', 0, 4000);
      insert.run('id-unrelated', 'shared', 'N0OTHER', 'leave me', 0, 5000);

      rebindMeshcomIdentityOn(db, 'id-old', 'offline-meshcom');

      const rows = db
        .prepareOnce(
          `SELECT identity_id, msg_id, from_call, text, channel_idx, timestamp
           FROM meshcom_messages ORDER BY timestamp, id`,
        )
        .all() as {
        identity_id: string;
        msg_id: string | null;
        from_call: string | null;
        text: string;
        channel_idx: number;
        timestamp: number;
      }[];

      expect(rows.filter((r) => r.identity_id === 'id-old')).toEqual([]);
      expect(rows.filter((r) => r.identity_id === 'id-unrelated')).toEqual([
        expect.objectContaining({
          msg_id: 'shared',
          text: 'leave me',
          from_call: 'N0OTHER',
        }),
      ]);
      const offline = rows.filter((r) => r.identity_id === 'offline-meshcom');
      expect(offline).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            msg_id: 'shared',
            text: 'same body',
            from_call: 'N0CALL',
            timestamp: 1000,
          }),
          expect.objectContaining({
            msg_id: 'collide',
            text: 'offline text',
            from_call: 'N0CALL',
          }),
          expect.objectContaining({
            msg_id: expect.stringMatching(/^collide-rb\d+$/),
            text: 'orphan text',
            from_call: 'N0PEER',
            channel_idx: 312,
          }),
          expect.objectContaining({
            msg_id: 'only-src',
            text: 'orphan only',
          }),
          expect.objectContaining({
            msg_id: null,
            text: 'null id',
          }),
        ]),
      );
      // Logical duplicate was not double-inserted.
      expect(offline.filter((r) => r.msg_id === 'shared' && r.text === 'same body')).toHaveLength(
        1,
      );
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20_000);

  it('merges source favorite and coords into destination before dropping the contact', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'mesh-mc-rebind-contact-'));
    try {
      const db = new NodeSqliteDB(path.join(dir, 'test.db'));
      runSchemaUpgrade(db);
      db.prepareOnce(
        `INSERT INTO meshcom_contacts
           (callsign, identity_id, node_id, lat, lon, batt, last_heard, favorited)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run('N0CALL', 'offline-meshcom', 1, null, null, null, 100, 0);
      db.prepareOnce(
        `INSERT INTO meshcom_contacts
           (callsign, identity_id, node_id, lat, lon, batt, last_heard, favorited)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run('N0CALL', 'id-old', 1, 39.7, -105.0, 88, 200, 1);

      rebindMeshcomIdentityOn(db, 'id-old', 'offline-meshcom');

      const row = db
        .prepareOnce(
          `SELECT identity_id, favorited, lat, lon, batt, last_heard
           FROM meshcom_contacts WHERE callsign = 'N0CALL'`,
        )
        .get() as {
        identity_id: string;
        favorited: number;
        lat: number | null;
        lon: number | null;
        batt: number | null;
        last_heard: number | null;
      };
      expect(row.identity_id).toBe('offline-meshcom');
      expect(row.favorited).toBe(1);
      expect(row.lat).toBe(39.7);
      expect(row.lon).toBe(-105.0);
      expect(row.batt).toBe(88);
      expect(row.last_heard).toBe(200);
      expect(
        (
          db
            .prepareOnce(`SELECT COUNT(*) AS c FROM meshcom_contacts WHERE callsign = 'N0CALL'`)
            .get() as { c: number }
        ).c,
      ).toBe(1);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20_000);

  it('does not treat same msg_id with different recipients as logical duplicates', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'mesh-mc-rebind-to-'));
    try {
      const db = new NodeSqliteDB(path.join(dir, 'test.db'));
      runSchemaUpgrade(db);
      const insert = db.prepareOnce(
        `INSERT INTO meshcom_messages
           (identity_id, msg_id, from_call, to_call_or_group, text, channel_idx, timestamp)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
      insert.run('offline-meshcom', 'm1', 'N0CALL', 'W1AW', 'hi', -1, 1000);
      insert.run('id-old', 'm1', 'N0CALL', 'K1ABC', 'hi', -1, 1000);
      rebindMeshcomIdentityOn(db, 'id-old', 'offline-meshcom');
      const rows = db
        .prepareOnce(
          `SELECT msg_id, to_call_or_group FROM meshcom_messages
           WHERE identity_id = 'offline-meshcom' ORDER BY id`,
        )
        .all() as { msg_id: string; to_call_or_group: string }[];
      expect(rows).toHaveLength(2);
      expect(rows.map((r) => r.to_call_or_group).sort()).toEqual(['K1ABC', 'W1AW']);
      expect(rows.some((r) => r.msg_id === 'm1')).toBe(true);
      expect(rows.some((r) => /^m1-rb\d+$/.test(r.msg_id))).toBe(true);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20_000);

  it('rolls back messages and contacts atomically if a mid-rebind statement throws', () => {
    const db = new NodeSqliteDB(':memory:');
    try {
      runSchemaUpgrade(db);
      db.prepare(
        `INSERT INTO meshcom_messages (identity_id, msg_id, from_call, text, channel_idx, timestamp)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run('id-src', 'm1', 'N0CALL', 'hello', 0, 1000);
      db.prepare(
        `INSERT INTO meshcom_contacts (callsign, identity_id, node_id) VALUES (?, ?, ?)`,
      ).run('N0CALL', 'id-src', 1);

      // Force failure when moving contacts after messages have already been updated.
      db.execScript(`
        CREATE TRIGGER fail_contact_move BEFORE UPDATE ON meshcom_contacts
        BEGIN
          SELECT RAISE(ABORT, 'simulated mid-rebind error');
        END;
      `);

      expect(() => rebindMeshcomIdentityOn(db, 'id-src', 'offline-meshcom')).toThrow(
        /simulated mid-rebind error/,
      );

      // Message move must have been rolled back alongside the contact failure.
      const msgs = db
        .prepare('SELECT identity_id FROM meshcom_messages WHERE msg_id = ?')
        .all('m1') as { identity_id: string }[];
      const contacts = db
        .prepare('SELECT identity_id FROM meshcom_contacts WHERE callsign = ?')
        .all('N0CALL') as { identity_id: string }[];
      expect(msgs).toEqual([{ identity_id: 'id-src' }]);
      expect(contacts).toEqual([{ identity_id: 'id-src' }]);
    } finally {
      db.close();
    }
  });
});

describe('MeshCom clear helpers', () => {
  it('lists channels and clears messages/contacts without touching other profiles', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'mesh-mc-clear-'));
    try {
      const db = new NodeSqliteDB(path.join(dir, 'test.db'));
      try {
        runSchemaUpgrade(db);
        const insertMessage = db.prepare(
          `INSERT INTO meshcom_messages (identity_id, text, channel_idx, timestamp)
           VALUES (?, ?, ?, ?)`,
        );
        insertMessage.run('offline-meshcom', 'ALL', 0, 1);
        insertMessage.run('offline-meshcom', 'DM', -1, 2);
        insertMessage.run('offline-meshcom', 'GRC', 42, 3);
        insertMessage.run('other', 'other', 0, 4);

        expect(listMeshcomMessageChannelsOn(db, 'offline-meshcom')).toEqual([
          { channel: -1 },
          { channel: 0 },
          { channel: 42 },
        ]);

        expect(clearMeshcomMessagesByChannelOn(db, 'offline-meshcom', 0)).toBe(1);
        expect(
          db
            .prepare('SELECT COUNT(*) AS cnt FROM meshcom_messages WHERE identity_id = ?')
            .get('offline-meshcom'),
        ).toEqual({ cnt: 2 });
        expect(
          db
            .prepare('SELECT COUNT(*) AS cnt FROM meshcom_messages WHERE identity_id = ?')
            .get('other'),
        ).toEqual({ cnt: 1 });

        expect(clearMeshcomMessagesOn(db, 'offline-meshcom')).toBe(2);
        expect(
          db
            .prepare('SELECT COUNT(*) AS cnt FROM meshcom_messages WHERE identity_id = ?')
            .get('other'),
        ).toEqual({ cnt: 1 });

        const insertContact = db.prepare(
          'INSERT INTO meshcom_contacts (callsign, identity_id, node_id) VALUES (?, ?, ?)',
        );
        insertContact.run('N0CALL', 'offline-meshcom', 1);
        insertContact.run('N0CALL', 'other', 2);
        expect(clearMeshcomContactsOn(db, 'offline-meshcom')).toBe(1);
        expect(
          db
            .prepare('SELECT COUNT(*) AS cnt FROM meshcom_contacts WHERE identity_id = ?')
            .get('other'),
        ).toEqual({ cnt: 1 });
      } finally {
        db.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('clearMeshcomDmMessagesOn deletes only one peer DM thread and preserves ALL, GRC, other peers, and other profiles', () => {
    const db = new NodeSqliteDB(':memory:');
    try {
      runSchemaUpgrade(db);
      const ins = db.prepare(
        `INSERT INTO meshcom_messages (identity_id, from_call, to_call_or_group, text, channel_idx, timestamp)
         VALUES (?, ?, ?, ?, ?, ?)`,
      );
      ins.run('mc-id', 'N4CNR-1', 'K0ABC-1', 'in dm', -1, 1);
      ins.run('mc-id', 'K0ABC-1', 'n4cnr-1', 'out dm lowercase', -1, 2);
      ins.run('*', 'N4CNR-1', 'K0ABC-1', 'legacy star identity dm', -1, 3);
      ins.run('mc-id', 'N4CNR-1', '*', 'public ALL', 0, 4);
      ins.run('mc-id', 'N4CNR-1', '232', 'GRC group', 232, 5);
      ins.run('mc-id', 'W0XYZ-1', 'K0ABC-1', 'other peer dm', -1, 6);
      ins.run('other-id', 'N4CNR-1', 'K0ABC-1', 'other profile dm', -1, 7);

      expect(clearMeshcomDmMessagesOn(db, 'mc-id', ['n4cnr-1'])).toBe(3);

      const remaining = db
        .prepare('SELECT text FROM meshcom_messages ORDER BY id ASC')
        .all()
        .map((r) => (r as { text: string }).text);
      expect(remaining).toEqual(['public ALL', 'GRC group', 'other peer dm', 'other profile dm']);
    } finally {
      db.close();
    }
  });

  it('fallback handler rejects db:clearMeshcomDmMessages when MeshCom storage is degraded', () => {
    const handlers = new Map<string, (event: unknown) => unknown>();
    registerMeshcomDbIpcFallbackHandlers({
      ipcMain: {
        handle: (channel, fn) => {
          handlers.set(channel, fn as (event: unknown) => unknown);
        },
      },
      assertIpcSender: () => {},
    });
    const clearDm = handlers.get('db:clearMeshcomDmMessages');
    expect(clearDm).toBeTypeOf('function');
    expect(() => clearDm?.({})).toThrow('MeshCom database unavailable');
    const deleteContact = handlers.get('db:deleteMeshcomContact');
    expect(deleteContact).toBeTypeOf('function');
    expect(() => deleteContact?.({})).toThrow('MeshCom database unavailable');
  });

  it('ignores far-future received_at beyond maxQueryableChatReceiptMs in both db:getMeshcomMessages and pruneMeshcomMessagesByCountOn', () => {
    const db = new NodeSqliteDB(':memory:');
    try {
      runSchemaUpgrade(db);
      const now = Date.now();
      const farFutureReceipt = now + 7 * 24 * 60 * 60 * 1000;
      const insert = db.prepare(
        `INSERT INTO meshcom_messages (identity_id, text, channel_idx, timestamp, received_at)
         VALUES (?, ?, ?, ?, ?)`,
      );
      // Old message with corrupted +7d future receipt vs fresh message with current timestamp.
      insert.run('mc-id', 'stale-future-receipt', 0, now - 60_000, farFutureReceipt);
      insert.run('mc-id', 'fresh-corrected', 0, now - 1_000, now - 1_000);

      const handlers = new Map<string, (...args: unknown[]) => unknown>();
      registerMeshcomDbIpcHandlers({
        ipcMain: {
          handle: (channel: string, fn: (...args: unknown[]) => unknown) => {
            handlers.set(channel, fn);
          },
        } as never,
        assertIpcSender: () => {},
        getDbForIpc: () => db,
        finishDbIpcHandler: (_c, err) => {
          throw err;
        },
      });
      const getMsgs = handlers.get('db:getMeshcomMessages')!;
      const top1All = getMsgs({}, 'mc-id', null, 1) as { text: string }[];
      const top1Chan = getMsgs({}, 'mc-id', 0, 1) as { text: string }[];
      expect(top1All.map((r) => r.text)).toEqual(['fresh-corrected']);
      expect(top1Chan.map((r) => r.text)).toEqual(['fresh-corrected']);

      // Pruning to cap 1 must evict the stale-future-receipt row and retain fresh-corrected.
      expect(pruneMeshcomMessagesByCountOn(db, 1)).toBe(1);
      const remaining = db
        .prepare('SELECT text FROM meshcom_messages WHERE identity_id = ?')
        .all('mc-id') as { text: string }[];
      expect(remaining.map((r) => r.text)).toEqual(['fresh-corrected']);
    } finally {
      db.close();
    }
  });

  it('fast-paths per-identity contact prune and preserves favorites without touching other profiles', () => {
    const db = new NodeSqliteDB(':memory:');
    try {
      runSchemaUpgrade(db);
      const ins = db.prepare(
        `INSERT INTO meshcom_contacts (callsign, identity_id, node_id, last_heard, favorited)
         VALUES (?, ?, ?, ?, ?)`,
      );
      ins.run('FAV1', 'id-a', 1, 10, 1);
      ins.run('OLD1', 'id-a', 2, 20, 0);
      ins.run('NEW1', 'id-a', 3, 30, 0);
      ins.run('B1', 'id-b', 4, 1, 0);
      ins.run('B2', 'id-b', 5, 2, 0);
      ins.run('B3', 'id-b', 6, 3, 0);

      // Single-identity fast path when at/below cap returns 0 without deleting id-b's excess.
      expect(pruneMeshcomContactsByCountOn(db, 3, 'id-a')).toBe(0);
      // Pruning id-a to cap 2 removes OLD1 (oldest non-fav) while keeping FAV1, NEW1, and all of id-b.
      expect(pruneMeshcomContactsByCountOn(db, 2, 'id-a')).toBe(1);
      const rowsA = db
        .prepare('SELECT callsign FROM meshcom_contacts WHERE identity_id = ? ORDER BY callsign')
        .all('id-a') as { callsign: string }[];
      const rowsB = db
        .prepare('SELECT callsign FROM meshcom_contacts WHERE identity_id = ? ORDER BY callsign')
        .all('id-b') as { callsign: string }[];
      expect(rowsA.map((r) => r.callsign)).toEqual(['FAV1', 'NEW1']);
      expect(rowsB.map((r) => r.callsign)).toEqual(['B1', 'B2', 'B3']);
    } finally {
      db.close();
    }
  });

  it('picks an unused replacement msg_id during rebind when -rb<id> is already occupied in destination', () => {
    const db = new NodeSqliteDB(':memory:');
    try {
      runSchemaUpgrade(db);
      const insert = db.prepare(
        `INSERT INTO meshcom_messages
           (id, identity_id, msg_id, from_call, to_call_or_group, text, channel_idx, timestamp)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      insert.run(1, 'dest', 'm', 'N0CALL', 'W1AW', 'dest-original', 0, 1000);
      insert.run(2, 'src', 'm', 'N0CALL', 'K1ABC', 'src-distinct', 0, 1000);
      // Destination already occupies the default reminted id `m-rb2`!
      insert.run(3, 'dest', 'm-rb2', 'N0CALL', 'W2XYZ', 'dest-already-rb2', 0, 1000);

      rebindMeshcomIdentityOn(db, 'src', 'dest');
      const rows = db
        .prepare('SELECT msg_id, text FROM meshcom_messages WHERE identity_id = ? ORDER BY id')
        .all('dest') as { msg_id: string; text: string }[];
      expect(rows).toEqual([
        { msg_id: 'm', text: 'dest-original' },
        { msg_id: 'm-rb2-1', text: 'src-distinct' },
        { msg_id: 'm-rb2', text: 'dest-already-rb2' },
      ]);
    } finally {
      db.close();
    }
  });

  it('bounds reminted msg_id candidates to MAX_MSG_ID_LEN (128) before occupancy check so clamped updates never collide', () => {
    const db = new NodeSqliteDB(':memory:');
    try {
      runSchemaUpgrade(db);
      const base124 = 'b'.repeat(124);
      const occupiedRb2 = `${base124}-rb2`;
      expect(occupiedRb2.length).toBe(128);
      const insert = db.prepare(
        `INSERT INTO meshcom_messages
           (id, identity_id, msg_id, from_call, to_call_or_group, text, channel_idx, timestamp)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      insert.run(1, 'dest', base124, 'N0CALL', 'W1AW', 'dest-base', 0, 1000);
      insert.run(2, 'src', base124, 'N0CALL', 'K1ABC', 'src-distinct', 0, 1000);
      insert.run(3, 'dest', occupiedRb2, 'N0CALL', 'W2XYZ', 'dest-rb2', 0, 1000);

      rebindMeshcomIdentityOn(db, 'src', 'dest');
      const rows = db
        .prepare('SELECT id, msg_id, text FROM meshcom_messages WHERE identity_id = ? ORDER BY id')
        .all('dest') as { id: number; msg_id: string; text: string }[];
      const reminted = rows.find((r) => r.text === 'src-distinct');
      expect(reminted).toBeDefined();
      expect(reminted!.msg_id.length).toBeLessThanOrEqual(128);
      expect(reminted!.msg_id).not.toBe(occupiedRb2);
      expect(reminted!.msg_id.slice(0, 128)).not.toBe(occupiedRb2);
      expect(new Set(rows.map((r) => r.msg_id.slice(0, 128))).size).toBe(3);
    } finally {
      db.close();
    }
  });

  it('db:searchMeshcomMessages queries full history before LIMIT, escapes LIKE wildcards, and scopes by identity', () => {
    const db = new NodeSqliteDB(':memory:');
    try {
      runSchemaUpgrade(db);
      const handlers = new Map<string, (...args: unknown[]) => unknown>();
      registerMeshcomDbIpcHandlers({
        ipcMain: {
          handle: (channel: string, fn: (...args: unknown[]) => unknown) => {
            handlers.set(channel, fn);
          },
        } as never,
        assertIpcSender: () => {},
        getDbForIpc: () => db,
        finishDbIpcHandler: (_c, err) => {
          throw err;
        },
      });
      const searchMsgs = handlers.get('db:searchMeshcomMessages')!;

      const insert = db.prepare(
        `INSERT INTO meshcom_messages
           (identity_id, msg_id, from_call, to_call_or_group, text, channel_idx, timestamp, received_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const base = Date.now() - 10_000_000;
      // Older matching row buried behind >2,000 newer non-matching rows
      insert.run('mc-1', 'old-hit', 'OE1OLD-1', '42', '100% alpine_rescue beacon', 42, base, base);
      insert.run(
        'mc-other',
        'other-id-hit',
        'OE1OLD-1',
        '42',
        '100% alpine_rescue beacon',
        42,
        base + 1,
        base + 1,
      );
      insert.run(
        'mc-1',
        'wildcard-decoy',
        'OE1OLD-1',
        '42',
        '1000 alpineXrescue beacon',
        42,
        base + 2,
        base + 2,
      );
      insert.run(
        'mc-1',
        'unicode-hit',
        'OE1OLD-1',
        '42',
        'ÜBUNG 100%_\\ beacon',
        42,
        base + 3,
        base + 3,
      );
      insert.run(
        'mc-1',
        'unicode-decoy',
        'OE1OLD-1',
        '42',
        'ÜBUNG 1000X\\ beacon',
        42,
        base + 4,
        base + 4,
      );
      db.prepare('BEGIN').run();
      for (let i = 0; i < 2050; i++) {
        const ts = base + 100 + i;
        insert.run('mc-1', `noise-${i}`, 'OE9NOI-1', '*', `routine traffic ${i}`, 0, ts, ts);
      }
      db.prepare('COMMIT').run();

      // Multi-token + SQL LIKE wildcard escaping (% and _): matches only old-hit, never wildcard-decoy or mc-other
      const hits = searchMsgs({}, 'mc-1', '100% alpine_rescue OE1OLD', 50) as {
        msg_id: string;
        text: string;
      }[];
      expect(hits.map((r) => r.msg_id)).toEqual(['old-hit']);

      // Unicode case folding (ÜBUNG <-> übung) + literal %, _, \ escaping before LIMIT
      const unicodeHits = searchMsgs({}, 'mc-1', 'übung 100%_\\', 50) as {
        msg_id: string;
        text: string;
      }[];
      expect(unicodeHits.map((r) => r.msg_id)).toEqual(['unicode-hit']);

      // Simple alphanumeric tokens use FTS5 and still honor identity and pagination.
      const ftsHits = searchMsgs({}, 'mc-1', 'alpine', 50) as { msg_id: string }[];
      expect(ftsHits.map((r) => r.msg_id)).toContain('old-hit');
      expect(ftsHits.map((r) => r.msg_id)).not.toContain('other-id-hit');

      // Empty/whitespace query returns [] without scanning
      expect(searchMsgs({}, 'mc-1', '   ', 50)).toEqual([]);
    } finally {
      db.close();
    }
  });
});
