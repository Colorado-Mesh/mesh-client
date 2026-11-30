// @vitest-environment node
import net from 'node:net';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  HOBBYIST_SETTING_KEYS,
  LOCAL_API_SECRET_KEY,
  type LocalApiStatus,
} from '../../shared/hobbyistGapsContracts';
import type { NodeSqliteDB } from '../db-compat';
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

  it('refuses to enable without credentials', async () => {
    const setEnabled = harness.invoke.get('localApi:setEnabled');
    await expect(setEnabled!({}, true)).rejects.toThrow(/credentials required/);
    expect(settings.get(HOBBYIST_SETTING_KEYS.localApiEnabled)).toBeUndefined();
  });

  it('persists enabled flag after credentials are saved', async () => {
    const setCreds = harness.invoke.get('localApi:setCredentials');
    await setCreds!({}, { userId: 'bot', password: 'hunter2-long-enough' });
    const setEnabled = harness.invoke.get('localApi:setEnabled');
    await setEnabled!({}, true);
    expect(settings.get(HOBBYIST_SETTING_KEYS.localApiEnabled)).toBe('true');
    expect(settings.get(HOBBYIST_SETTING_KEYS.localApiAuthEnabled)).toBe('true');
  });
});
