// @vitest-environment node
import http from 'node:http';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  LOCAL_API_AUTH_FAILURE_LIMIT_PER_MIN,
  LOCAL_API_BIND_HOST,
  LOCAL_API_DEFAULT_PORT,
  LOCAL_API_ROUTES,
} from '../shared/hobbyistGapsContracts';
import { createLocalApiServer } from './local-api-server';

const TEST_PASSWORD = 'secret-long-enough';

describe('local-api-server', () => {
  const stops: (() => Promise<void>)[] = [];

  afterEach(async () => {
    while (stops.length) {
      const stop = stops.pop();
      if (stop) await stop();
    }
  });

  async function startServer(
    overrides: Partial<Parameters<typeof createLocalApiServer>[0]> = {},
  ): Promise<number> {
    const port = LOCAL_API_DEFAULT_PORT + Math.floor(Math.random() * 1000);
    const factory = createLocalApiServer({
      port,
      authEnabled: true,
      credentials: { userId: 'alice', password: TEST_PASSWORD },
      appVersion: 'test',
      isRadioConnected: () => true,
      getNodes: () => [{ node_id: 1 }],
      getMessages: () => [{ id: 1, payload: 'hi' }],
      requestSend: vi.fn().mockResolvedValue({ ok: true, messageId: 'm1' }),
      ...overrides,
    });
    const handle = await factory.start();
    stops.push(handle.stop);
    return port;
  }

  function httpGet(
    port: number,
    path: string,
    auth?: string,
  ): Promise<{ status: number; body: string }> {
    return new Promise((resolve, reject) => {
      const req = http.request(
        {
          host: LOCAL_API_BIND_HOST,
          port,
          path,
          method: 'GET',
          headers: auth ? { Authorization: auth } : {},
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            resolve({
              status: res.statusCode ?? 0,
              body: Buffer.concat(chunks).toString('utf8'),
            });
          });
        },
      );
      req.on('error', reject);
      req.end();
    });
  }

  it('refuses to listen without credentials', async () => {
    const port = LOCAL_API_DEFAULT_PORT + Math.floor(Math.random() * 1000);
    const factory = createLocalApiServer({
      port,
      authEnabled: false,
      credentials: null,
      appVersion: 'test',
      isRadioConnected: () => true,
      getNodes: () => [],
      getMessages: () => [],
      requestSend: vi.fn().mockResolvedValue({ ok: true, messageId: 'm1' }),
    });
    await expect(factory.start()).rejects.toThrow(/credentials required/);
  });

  it('binds to localhost and requires Basic auth for health', async () => {
    const port = await startServer();
    const denied = await httpGet(port, LOCAL_API_ROUTES.health);
    expect(denied.status).toBe(401);
    const auth = `Basic ${Buffer.from(`alice:${TEST_PASSWORD}`).toString('base64')}`;
    const res = await httpGet(port, LOCAL_API_ROUTES.health, auth);
    expect(res.status).toBe(200);
    const json = JSON.parse(res.body) as { ok: boolean; authEnabled: boolean };
    expect(json.ok).toBe(true);
    expect(json.authEnabled).toBe(true);
  });

  it('returns 401 when Authorization is missing', async () => {
    const port = await startServer();
    const res = await httpGet(port, LOCAL_API_ROUTES.health);
    expect(res.status).toBe(401);
  });

  it('accepts HTTP Basic with configured credentials', async () => {
    const port = await startServer();
    const auth = `Basic ${Buffer.from(`alice:${TEST_PASSWORD}`).toString('base64')}`;
    const res = await httpGet(port, LOCAL_API_ROUTES.health, auth);
    expect(res.status).toBe(200);
  });

  it('rejects wrong password with 401', async () => {
    const port = await startServer();
    const auth = `Basic ${Buffer.from('alice:wrong').toString('base64')}`;
    const res = await httpGet(port, LOCAL_API_ROUTES.health, auth);
    expect(res.status).toBe(401);
  });

  it('rate-limits repeated HTTP auth failures then WS upgrades on the same budget', async () => {
    const port = await startServer();
    const badAuth = `Basic ${Buffer.from('alice:wrong').toString('base64')}`;
    for (let i = 0; i < LOCAL_API_AUTH_FAILURE_LIMIT_PER_MIN; i++) {
      const res = await httpGet(port, LOCAL_API_ROUTES.health, badAuth);
      expect(res.status).toBe(401);
    }
    const limited = await httpGet(port, LOCAL_API_ROUTES.health, badAuth);
    expect(limited.status).toBe(429);

    const upgradeStatus = await new Promise<number>((resolve, reject) => {
      const req = http.request(
        {
          host: LOCAL_API_BIND_HOST,
          port,
          path: LOCAL_API_ROUTES.events,
          method: 'GET',
          headers: {
            Connection: 'Upgrade',
            Upgrade: 'websocket',
            'Sec-WebSocket-Version': '13',
            'Sec-WebSocket-Key': Buffer.from('test-key-123456').toString('base64'),
            Authorization: badAuth,
          },
        },
        (res) => {
          resolve(res.statusCode ?? 0);
          res.resume();
        },
      );
      req.on('error', reject);
      req.end();
    });
    expect(upgradeStatus).toBe(429);
  });
});
