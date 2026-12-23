// @vitest-environment node
import net from 'node:net';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  HOBBYIST_SETTING_KEYS,
  LOCAL_API_ROUTES,
  LOCAL_API_SECRET_KEY,
  type LocalApiStatus,
} from '../../shared/hobbyistGapsContracts';
import { NodeSqliteDB } from '../db-compat';
import { runSchemaUpgrade } from '../db-schema-sync';
import type { SecureSecretStore } from '../secure-secret-store';
import { registerLocalApiIpcHandlers } from './local-api-handlers';

const harness = vi.hoisted(() => ({
  handle: vi.fn(),
  on: vi.fn(),
  invoke: new Map<string, (...args: unknown[]) => unknown>(),
}));

vi.mock('electron', () => ({
  ipcMain: { handle: harness.handle, on: harness.on },
}));

describe('localApi IPC handlers', () => {
  const settings = new Map<string, string>();
  const secrets = new Map<string, string>();

  const db = {
    prepareOnce: (sql: string) => {
      if (sql.includes('SELECT value FROM app_settings')) {
        return {
          get: (key: string) => {
            const value = settings.get(key);
            return value === undefined ? undefined : { value };
          },
        };
      }
      if (sql.includes('INSERT OR REPLACE INTO app_settings')) {
        return {
          run: (key: string, value: string) => {
            settings.set(key, value);
            return { changes: 1 };
          },
        };
      }
      if (sql.includes('FROM nodes')) {
        return { all: () => [] };
      }
      if (sql.includes('FROM messages')) {
        return { all: () => [] };
      }
      throw new Error(`unexpected sql: ${sql}`);
    },
  } as unknown as NodeSqliteDB;

  const secureSecrets = {
    get: vi.fn((key: string) => Promise.resolve(secrets.get(key) ?? null)),
    set: vi.fn((key: string, value: string) => {
      secrets.set(key, value);
      return Promise.resolve({ available: true, persistent: true, verified: true });
    }),
    remove: vi.fn((key: string) => {
      secrets.delete(key);
      return Promise.resolve();
    }),
  } as unknown as SecureSecretStore;

  let dispose: (() => void) | null = null;
  const occupiedServers: net.Server[] = [];

  /** A port nothing listens on (bound once to learn it, then released). */
  async function freePort(): Promise<number> {
    const server = net.createServer();
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', resolve);
    });
    const { port } = server.address() as net.AddressInfo;
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    });
    return port;
  }

  /** A port another listener holds for the rest of the test. */
  async function occupiedPort(): Promise<number> {
    const server = net.createServer();
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', resolve);
    });
    occupiedServers.push(server);
    return (server.address() as net.AddressInfo).port;
  }

  beforeEach(async () => {
    settings.clear();
    secrets.clear();
    settings.set(HOBBYIST_SETTING_KEYS.localApiPort, String(await freePort()));
    harness.handle.mockReset();
    harness.on.mockReset();
    harness.invoke.clear();
    harness.handle.mockImplementation((channel: string, fn: (...args: unknown[]) => unknown) => {
      harness.invoke.set(channel, fn);
    });
    dispose = registerLocalApiIpcHandlers({
      ipcMain: { handle: harness.handle, on: harness.on },
      assertIpcSender: vi.fn(),
      validateIpcSender: vi.fn(() => true),
      getDatabase: () => db,
      secureSecrets,
      getMainWindow: () => null,
      getAppVersion: () => '0.0.0-test',
      isRadioConnected: () => false,
    });
  });

  afterEach(async () => {
    dispose?.();
    dispose = null;
    for (const server of occupiedServers.splice(0)) {
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    }
    settings.clear();
    secrets.clear();
  });

  async function callStatus(): Promise<LocalApiStatus> {
    const fn = harness.invoke.get('localApi:getStatus');
    expect(fn).toBeDefined();
    return (await fn!({})) as LocalApiStatus;
  }

  it('registers the identity directory and typed event bridges', () => {
    const channels = harness.on.mock.calls.map((call) => call[0]);
    expect(channels).toContain('localApi:bridgeIdentities');
    expect(channels).toContain('localApi:bridgePublishEvents');
    expect(channels).not.toContain('localApi:bridgePushEvent');
  });

  it('defaults to disabled with auth off', async () => {
    const status = await callStatus();
    expect(status.enabled).toBe(false);
    expect(status.authEnabled).toBe(false);
    expect(status.host).toBe('127.0.0.1');
  });

  it('never returns password in status after setCredentials', async () => {
    const setCreds = harness.invoke.get('localApi:setCredentials');
    const status = (await setCreds!(
      {},
      {
        userId: 'bot',
        password: 'hunter2-long-enough',
      },
    )) as LocalApiStatus & { password?: string };
    expect(status.userId).toBe('bot');
    expect(status.credentialsConfigured).toBe(true);
    expect('password' in status).toBe(false);
    expect(JSON.stringify(status)).not.toContain('hunter2-long-enough');
    expect(secrets.get(LOCAL_API_SECRET_KEY)).toContain('hunter2-long-enough');
  });

  it('rejects passwords shorter than the minimum length', async () => {
    const setCreds = harness.invoke.get('localApi:setCredentials');
    await expect(setCreds!({}, { userId: 'bot', password: 'short' })).rejects.toThrow(
      /invalid password/,
    );
    expect(secrets.get(LOCAL_API_SECRET_KEY)).toBeUndefined();
  });

  it('refuses a user id with a colon, which HTTP Basic could never match', async () => {
    const setCreds = harness.invoke.get('localApi:setCredentials');
    await expect(
      setCreds!({}, { userId: 'bot:one', password: 'hunter2-long-enough' }),
    ).rejects.toThrow(/userId must not contain a colon/);
    expect(secrets.get(LOCAL_API_SECRET_KEY)).toBeUndefined();
  });

  it('ignores and clears a legacy stored user id that contains a colon', async () => {
    secrets.set(
      LOCAL_API_SECRET_KEY,
      JSON.stringify({ userId: 'legacy:bot', password: 'hunter2-long-enough' }),
    );
    const status = await callStatus();
    expect(status.credentialsConfigured).toBe(false);
    expect(status.userId).toBeNull();
    expect(secrets.get(LOCAL_API_SECRET_KEY)).toBeUndefined();
  });

  it('leaves the API off and says the port is in use when listen fails', async () => {
    const port = await occupiedPort();
    settings.set(HOBBYIST_SETTING_KEYS.localApiPort, String(port));
    const setCreds = harness.invoke.get('localApi:setCredentials');
    await setCreds!({}, { userId: 'bot', password: 'hunter2-long-enough' });
    const setEnabled = harness.invoke.get('localApi:setEnabled');
    await expect(setEnabled!({}, true)).rejects.toThrow(`localApi: port ${port} is in use`);
    expect(settings.get(HOBBYIST_SETTING_KEYS.localApiEnabled)).not.toBe('true');
    const status = await callStatus();
    expect(status.enabled).toBe(false);
    expect(status.listening).toBe(false);
  });

  it('turns the API off when a credential change cannot restart the listener', async () => {
    const setCreds = harness.invoke.get('localApi:setCredentials');
    await setCreds!({}, { userId: 'bot', password: 'hunter2-long-enough' });
    const setEnabled = harness.invoke.get('localApi:setEnabled');
    expect(((await setEnabled!({}, true)) as LocalApiStatus).listening).toBe(true);
    // The saved port moves to one another program holds; the restart on rotation fails.
    settings.set(HOBBYIST_SETTING_KEYS.localApiPort, String(await occupiedPort()));
    await expect(setCreds!({}, { userId: 'bot', password: 'another-long-secret' })).rejects.toThrow(
      /is in use/,
    );
    expect(settings.get(HOBBYIST_SETTING_KEYS.localApiEnabled)).toBe('false');
    const status = await callStatus();
    expect(status.enabled).toBe(false);
    expect(status.listening).toBe(false);
  });

  it('enables without credentials when authentication is off', async () => {
    const setEnabled = harness.invoke.get('localApi:setEnabled');
    const status = (await setEnabled!({}, true)) as LocalApiStatus;
    expect(status.enabled).toBe(true);
    expect(status.listening).toBe(true);
    expect(status.authEnabled).toBe(false);
    expect(settings.get(HOBBYIST_SETTING_KEYS.localApiEnabled)).toBe('true');
  });

  it('refuses to enable without credentials when authentication is on', async () => {
    const setAuth = harness.invoke.get('localApi:setAuthEnabled');
    await setAuth!({}, true);
    const setEnabled = harness.invoke.get('localApi:setEnabled');
    await expect(setEnabled!({}, true)).rejects.toThrow(/credentials required/);
    expect(settings.get(HOBBYIST_SETTING_KEYS.localApiEnabled)).toBeUndefined();
  });

  it('persists enabled and auth flags when both are turned on with credentials', async () => {
    const setCreds = harness.invoke.get('localApi:setCredentials');
    await setCreds!({}, { userId: 'bot', password: 'hunter2-long-enough' });
    const setAuth = harness.invoke.get('localApi:setAuthEnabled');
    await setAuth!({}, true);
    const setEnabled = harness.invoke.get('localApi:setEnabled');
    await setEnabled!({}, true);
    expect(settings.get(HOBBYIST_SETTING_KEYS.localApiEnabled)).toBe('true');
    expect(settings.get(HOBBYIST_SETTING_KEYS.localApiAuthEnabled)).toBe('true');
  });
});

describe('localApi reads against a real schema', () => {
  const PASSWORD = 'hunter2-long-enough';
  let db: NodeSqliteDB;
  let dispose: (() => void) | null = null;
  let port = 0;
  const secrets = new Map<string, string>();
  const onListeners = new Map<string, (...args: unknown[]) => void>();

  const secureSecrets = {
    get: vi.fn((key: string) => Promise.resolve(secrets.get(key) ?? null)),
    set: vi.fn((key: string, value: string) => {
      secrets.set(key, value);
      return Promise.resolve({ available: true, persistent: true, verified: true });
    }),
    remove: vi.fn((key: string) => {
      secrets.delete(key);
      return Promise.resolve();
    }),
  } as unknown as SecureSecretStore;

  async function get(path: string): Promise<Record<string, unknown>> {
    const res = await fetch(`http://127.0.0.1:${String(port)}${path}`, {
      headers: { Authorization: `Basic ${Buffer.from(`bot:${PASSWORD}`).toString('base64')}` },
    });
    expect(res.status).toBe(200);
    return (await res.json()) as Record<string, unknown>;
  }

  function focus(payload: unknown): void {
    const listener = onListeners.get('localApi:bridgeFocus');
    expect(listener).toBeDefined();
    listener!({}, payload);
  }

  function payloads(rows: unknown): string[] {
    return (rows as { payload?: string; text?: string }[]).map((r) => r.payload ?? r.text ?? '');
  }

  beforeEach(async () => {
    db = new NodeSqliteDB(':memory:');
    runSchemaUpgrade(db);
    const ins = (sql: string, ...params: unknown[]) => {
      db.prepareOnce(sql).run(...(params as never[]));
    };
    ins('INSERT INTO nodes (node_id, long_name, last_heard) VALUES (1, ?, 100)', 'mt node');
    ins(
      'INSERT INTO messages (identity_id, sender_id, payload, channel, timestamp) VALUES (?, 1, ?, 0, 100)',
      'mt-a',
      'mt-a msg',
    );
    ins(
      'INSERT INTO messages (identity_id, sender_id, payload, channel, timestamp) VALUES (?, 1, ?, 0, 200)',
      'mt-b',
      'mt-b msg',
    );
    ins(
      'INSERT INTO meshcore_contacts (identity_id, node_id, public_key, adv_name, last_advert) VALUES (?, 10, ?, ?, 100)',
      'mc-a',
      'aa',
      'mc-a contact',
    );
    ins(
      'INSERT INTO meshcore_contacts (identity_id, node_id, public_key, adv_name, last_advert) VALUES (?, 11, ?, ?, 100)',
      'mc-b',
      'bb',
      'mc-b contact',
    );
    ins(
      'INSERT INTO meshcore_messages (identity_id, sender_id, payload, channel_idx, timestamp) VALUES (?, 10, ?, 0, 100)',
      'mc-a',
      'mc-a msg',
    );
    ins(
      'INSERT INTO meshcore_messages (identity_id, sender_id, payload, channel_idx, timestamp) VALUES (?, 11, ?, 0, 100)',
      'mc-b',
      'mc-b msg',
    );

    const probe = net.createServer();
    await new Promise<void>((resolve) => {
      probe.listen(0, '127.0.0.1', resolve);
    });
    port = (probe.address() as net.AddressInfo).port;
    await new Promise<void>((resolve) => {
      probe.close(() => {
        resolve();
      });
    });
    db.prepareOnce('INSERT OR REPLACE INTO app_settings(key, value) VALUES (?, ?)').run(
      HOBBYIST_SETTING_KEYS.localApiPort,
      String(port),
    );

    secrets.clear();
    onListeners.clear();
    harness.invoke.clear();
    const ipcMain = {
      handle: vi.fn((channel: string, fn: (...args: unknown[]) => unknown) => {
        harness.invoke.set(channel, fn);
      }),
      on: vi.fn((channel: string, fn: (...args: unknown[]) => void) => {
        onListeners.set(channel, fn);
      }),
    };
    dispose = registerLocalApiIpcHandlers({
      ipcMain: ipcMain as never,
      assertIpcSender: vi.fn(),
      validateIpcSender: vi.fn(() => true),
      getDatabase: () => db,
      secureSecrets,
      getMainWindow: () => null,
      getAppVersion: () => '0.0.0-test',
      isRadioConnected: () => false,
    });
    await harness.invoke.get('localApi:setCredentials')!({}, { userId: 'bot', password: PASSWORD });
    await harness.invoke.get('localApi:setEnabled')!({}, true);
  });

  afterEach(() => {
    dispose?.();
    dispose = null;
    db.close();
  });

  it('scopes nodes and messages to the focused MeshCore identity', async () => {
    focus({ identityId: 'mc-a', protocol: 'meshcore' });
    const nodes = await get(LOCAL_API_ROUTES.nodes);
    expect(nodes.identityId).toBe('mc-a');
    expect(nodes.protocol).toBe('meshcore');
    expect((nodes.nodes as { adv_name: string }[]).map((n) => n.adv_name)).toEqual([
      'mc-a contact',
    ]);
    const messages = await get(LOCAL_API_ROUTES.messages);
    expect(payloads(messages.messages)).toEqual(['mc-a msg']);
  });

  it('scopes Meshtastic messages to the focused identity', async () => {
    focus({ identityId: 'mt-b', protocol: 'meshtastic' });
    const messages = await get(LOCAL_API_ROUTES.messages);
    expect(payloads(messages.messages)).toEqual(['mt-b msg']);
  });

  it('returns nothing, not every identity, before the renderer reports a focus', async () => {
    const nodes = await get(LOCAL_API_ROUTES.nodes);
    const messages = await get(LOCAL_API_ROUTES.messages);
    expect(nodes.nodes).toEqual([]);
    expect(messages.messages).toEqual([]);
    expect(nodes.identityId).toBeNull();
  });

  it('ignores a focus report with an unknown protocol', async () => {
    focus({ identityId: 'mc-a', protocol: 'meshcore' });
    focus({ identityId: 'x', protocol: 'carrier-pigeon' });
    const messages = await get(LOCAL_API_ROUTES.messages);
    expect(messages.messages).toEqual([]);
  });

  it('dispose() during pending boot autostart stops the server without wiping persisted enabled setting (MAIN-12)', async () => {
    dispose?.();
    dispose = null;
    const bootPort = await (async () => {
      const s = net.createServer();
      await new Promise<void>((r) => {
        s.listen(0, '127.0.0.1', r);
      });
      const p = (s.address() as net.AddressInfo).port;
      await new Promise<void>((r) => {
        s.close(() => {
          r();
        });
      });
      return p;
    })();

    const bootSettings = new Map<string, string>([
      [HOBBYIST_SETTING_KEYS.localApiEnabled, '1'],
      [HOBBYIST_SETTING_KEYS.localApiAuthEnabled, '0'],
      [HOBBYIST_SETTING_KEYS.localApiPort, String(bootPort)],
    ]);
    let resolveSecret!: (val: string | null) => void;
    const slowSecrets = {
      get: vi.fn(
        () =>
          new Promise<string | null>((resolve) => {
            resolveSecret = resolve;
          }),
      ),
      set: vi.fn(),
      remove: vi.fn(),
    } as unknown as SecureSecretStore;
    const bootDb = {
      prepareOnce: (sql: string) => {
        if (sql.includes('SELECT value FROM app_settings')) {
          return {
            get: (key: string) => {
              const value = bootSettings.get(key);
              return value === undefined ? undefined : { value };
            },
          };
        }
        if (sql.includes('INSERT OR REPLACE INTO app_settings')) {
          return {
            run: (key: string, value: string) => {
              bootSettings.set(key, value);
              return { changes: 1 };
            },
          };
        }
        return { all: () => [] };
      },
    } as unknown as NodeSqliteDB;

    const bootDispose = registerLocalApiIpcHandlers({
      ipcMain: { handle: vi.fn(), on: vi.fn() },
      assertIpcSender: vi.fn(),
      validateIpcSender: vi.fn(() => true),
      getDatabase: () => bootDb,
      secureSecrets: slowSecrets,
      getMainWindow: () => null,
      getAppVersion: () => '0.0.0-test',
      isRadioConnected: () => false,
    });
    // Quit/dispose fires while boot autostart loadSettings() is still pending.
    bootDispose();
    resolveSecret(null);
    await new Promise((r) => setTimeout(r, 30));

    // Port must remain free (not bound after dispose) and persisted setting stays '1'.
    const probe = net.createServer();
    await new Promise<void>((resolve, reject) => {
      probe.once('error', reject);
      probe.listen(bootPort, '127.0.0.1', () => {
        resolve();
      });
    });
    await new Promise<void>((resolve) => {
      probe.close(() => {
        resolve();
      });
    });
    expect(bootSettings.get(HOBBYIST_SETTING_KEYS.localApiEnabled)).toBe('1');
  });
});
