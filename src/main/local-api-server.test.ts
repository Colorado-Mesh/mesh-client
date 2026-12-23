// @vitest-environment node
import http from 'node:http';
import net from 'node:net';

import { afterEach, describe, expect, it, vi } from 'vitest';
import { type RawData, WebSocket } from 'ws';

import {
  LOCAL_API_AUTH_FAILURE_LIMIT_PER_MIN,
  LOCAL_API_BIND_HOST,
  LOCAL_API_HTTP_RATE_LIMIT_PER_MIN,
  LOCAL_API_MAX_BODY_BYTES,
  LOCAL_API_ROUTES,
  LOCAL_API_SEND_RATE_LIMIT_PER_MIN,
  type LocalApiIdentityDescriptor,
} from '../shared/hobbyistGapsContracts';
import { createLocalApiServer } from './local-api-server';

const TEST_PASSWORD = 'secret-long-enough';
const GOOD_AUTH_HEADER = `Basic ${Buffer.from(`alice:${TEST_PASSWORD}`).toString('base64')}`;

function wsText(data: RawData): string {
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf8');
  return data.toString('utf8');
}

describe('local-api-server', () => {
  const stops: (() => Promise<void>)[] = [];

  afterEach(async () => {
    while (stops.length) {
      const stop = stops.pop();
      if (stop) await stop();
    }
  });

  async function getFreePort(): Promise<number> {
    return new Promise((resolve, reject) => {
      const probe = net.createServer();
      probe.once('error', reject);
      probe.listen(0, LOCAL_API_BIND_HOST, () => {
        const addr = probe.address();
        const port = typeof addr === 'object' && addr ? addr.port : 0;
        probe.close((err) => {
          if (err) reject(err);
          else resolve(port);
        });
      });
    });
  }

  async function startServer(
    overrides: Partial<Parameters<typeof createLocalApiServer>[0]> = {},
  ): Promise<number> {
    const port = await getFreePort();
    const factory = createLocalApiServer({
      port,
      authEnabled: true,
      credentials: { userId: 'alice', password: TEST_PASSWORD },
      appVersion: 'test',
      isRadioConnected: () => true,
      getFocus: () => ({ identityId: 'mt-1', protocol: 'meshtastic' }),
      getIdentities: () => [],
      getNodes: () => [{ node_id: 1 }],
      getMessages: () => ({
        ok: true,
        page: { messages: [{ id: 1, payload: 'hi' }], nextCursor: null },
      }),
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
          agent: false,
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

  it('refuses to listen without credentials when auth is required', async () => {
    const port = await getFreePort();
    const factory = createLocalApiServer({
      port,
      authEnabled: true,
      credentials: null,
      appVersion: 'test',
      isRadioConnected: () => true,
      getFocus: () => null,
      getIdentities: () => [],
      getNodes: () => [],
      getMessages: () => ({ ok: true, page: { messages: [], nextCursor: null } }),
      requestSend: vi.fn().mockResolvedValue({ ok: true, messageId: 'm1' }),
    });
    await expect(factory.start()).rejects.toThrow(/credentials required/);
  });

  it('listens without credentials when auth is off', async () => {
    const port = await getFreePort();
    const factory = createLocalApiServer({
      port,
      authEnabled: false,
      credentials: null,
      appVersion: 'test',
      isRadioConnected: () => true,
      getFocus: () => null,
      getIdentities: () => [],
      getNodes: () => [],
      getMessages: () => ({ ok: true, page: { messages: [], nextCursor: null } }),
      requestSend: vi.fn().mockResolvedValue({ ok: true, messageId: 'm1' }),
    });
    const handle = await factory.start();
    try {
      const res = await httpGet(port, LOCAL_API_ROUTES.health);
      expect(res.status).toBe(200);
      const json = JSON.parse(res.body) as { ok: boolean; authEnabled: boolean };
      expect(json.ok).toBe(true);
      expect(json.authEnabled).toBe(false);
    } finally {
      await handle.stop();
    }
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

  it('names the focused identity beside nodes and messages', async () => {
    const port = await startServer();
    const nodes = JSON.parse(
      (await httpGet(port, LOCAL_API_ROUTES.nodes, GOOD_AUTH_HEADER)).body,
    ) as Record<string, unknown>;
    expect(nodes).toEqual({
      ok: true,
      identityId: 'mt-1',
      protocol: 'meshtastic',
      nodes: [{ node_id: 1 }],
    });
    const messages = JSON.parse(
      (await httpGet(port, `${LOCAL_API_ROUTES.messages}?limit=5`, GOOD_AUTH_HEADER)).body,
    ) as Record<string, unknown>;
    expect(messages.identityId).toBe('mt-1');
    expect(messages.messages).toEqual([{ id: 1, payload: 'hi' }]);
    expect(messages.nextCursor).toBeNull();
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

  const GOOD_AUTH = `Basic ${Buffer.from(`alice:${TEST_PASSWORD}`).toString('base64')}`;
  const BAD_AUTH = `Basic ${Buffer.from('alice:wrong').toString('base64')}`;
  const JSON_HEADERS = { Authorization: GOOD_AUTH, 'Content-Type': 'application/json' };

  function httpRequest(
    port: number,
    opts: {
      method: string;
      path: string;
      headers?: Record<string, string>;
      body?: string | Buffer;
    },
  ): Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }> {
    return new Promise((resolve, reject) => {
      const req = http.request(
        {
          host: LOCAL_API_BIND_HOST,
          port,
          path: opts.path,
          method: opts.method,
          headers: opts.headers ?? {},
          agent: false,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => {
            resolve({
              status: res.statusCode ?? 0,
              body: Buffer.concat(chunks).toString('utf8'),
              headers: res.headers,
            });
          });
        },
      );
      req.on('error', reject);
      if (opts.body !== undefined) req.write(opts.body);
      req.end();
    });
  }

  function upgradeStatus(port: number, headers: Record<string, string>): Promise<number> {
    return new Promise((resolve, reject) => {
      const req = http.request({
        host: LOCAL_API_BIND_HOST,
        port,
        path: LOCAL_API_ROUTES.events,
        method: 'GET',
        headers: {
          Connection: 'Upgrade',
          Upgrade: 'websocket',
          'Sec-WebSocket-Version': '13',
          // A real handshake key is 16 random bytes, base64-encoded.
          'Sec-WebSocket-Key': Buffer.from('test-key-1234567').toString('base64'),
          ...headers,
        },
      });
      req.on('upgrade', (res, socket) => {
        socket.destroy();
        resolve(res.statusCode ?? 0);
      });
      req.on('response', (res) => {
        resolve(res.statusCode ?? 0);
        res.resume();
      });
      req.on('error', reject);
      req.end();
    });
  }

  describe('browser-borne requests', () => {
    it('refuses a send that carries an Origin header, even with valid credentials', async () => {
      const requestSend = vi.fn().mockResolvedValue({ ok: true, messageId: 'm1' });
      const port = await startServer({ requestSend });
      const res = await httpRequest(port, {
        method: 'POST',
        path: LOCAL_API_ROUTES.send,
        headers: { ...JSON_HEADERS, Origin: 'https://evil.example' },
        body: JSON.stringify({ text: 'hi' }),
      });
      expect(res.status).toBe(403);
      expect(JSON.parse(res.body)).toEqual({ ok: false, error: 'browser_request_refused' });
      expect(requestSend).not.toHaveBeenCalled();
    });

    it('refuses Origin: null (sandboxed frames and file pages)', async () => {
      const port = await startServer();
      const res = await httpRequest(port, {
        method: 'GET',
        path: LOCAL_API_ROUTES.health,
        headers: { Authorization: GOOD_AUTH, Origin: 'null' },
      });
      expect(res.status).toBe(403);
    });

    it('refuses a no-cors GET that carries Sec-Fetch-Site but no Origin', async () => {
      const port = await startServer();
      const res = await httpRequest(port, {
        method: 'GET',
        path: LOCAL_API_ROUTES.nodes,
        headers: { Authorization: GOOD_AUTH, 'Sec-Fetch-Site': 'same-site' },
      });
      expect(res.status).toBe(403);
    });

    it('refuses a WebSocket upgrade that carries an Origin header', async () => {
      const port = await startServer();
      expect(await upgradeStatus(port, { Authorization: GOOD_AUTH })).toBe(101);
      expect(
        await upgradeStatus(port, { Authorization: GOOD_AUTH, Origin: 'https://evil.example' }),
      ).toBe(403);
    });

    it('refuses a text/plain send body that is valid JSON', async () => {
      const requestSend = vi.fn().mockResolvedValue({ ok: true, messageId: 'm1' });
      const port = await startServer({ requestSend });
      const res = await httpRequest(port, {
        method: 'POST',
        path: LOCAL_API_ROUTES.send,
        headers: { Authorization: GOOD_AUTH, 'Content-Type': 'text/plain' },
        body: JSON.stringify({ text: 'hi' }),
      });
      expect(res.status).toBe(415);
      expect(requestSend).not.toHaveBeenCalled();
    });

    it('accepts application/json with a charset parameter', async () => {
      const port = await startServer();
      const res = await httpRequest(port, {
        method: 'POST',
        path: LOCAL_API_ROUTES.send,
        headers: { Authorization: GOOD_AUTH, 'Content-Type': 'Application/JSON; charset=utf-8' },
        body: JSON.stringify({ text: 'hi' }),
      });
      expect(res.status).toBe(200);
    });

    it('does not let a browser flood use up the request or auth-failure budgets', async () => {
      const port = await startServer();
      const flood = LOCAL_API_HTTP_RATE_LIMIT_PER_MIN + 10;
      for (let i = 0; i < flood; i++) {
        await httpRequest(port, {
          method: 'GET',
          path: LOCAL_API_ROUTES.health,
          headers: { Authorization: BAD_AUTH, Origin: 'https://evil.example' },
        });
      }
      const ok = await httpRequest(port, {
        method: 'GET',
        path: LOCAL_API_ROUTES.health,
        headers: { Authorization: GOOD_AUTH },
      });
      expect(ok.status).toBe(200);
    }, 30_000);
  });

  describe('POST send', () => {
    it('hands a valid send to the bridge and returns its message id', async () => {
      const requestSend = vi.fn().mockResolvedValue({ ok: true, messageId: 'm1' });
      const port = await startServer({ requestSend });
      const res = await httpRequest(port, {
        method: 'POST',
        path: LOCAL_API_ROUTES.send,
        headers: JSON_HEADERS,
        body: JSON.stringify({ text: 'hello', channel: 2, toNode: 7 }),
      });
      expect(res.status).toBe(200);
      expect(JSON.parse(res.body)).toEqual({
        ok: true,
        messageId: 'm1',
        identityId: 'mt-1',
        protocol: 'meshtastic',
      });
      expect(requestSend).toHaveBeenCalledWith({
        text: 'hello',
        channel: 2,
        toNode: 7,
        identityId: 'mt-1',
      });
    });

    it('lets the bridge decide when main sees no radio link (MQTT-only)', async () => {
      const requestSend = vi.fn().mockResolvedValue({ ok: true, messageId: 'mqtt-1' });
      const port = await startServer({ requestSend, isRadioConnected: () => false });
      const res = await httpRequest(port, {
        method: 'POST',
        path: LOCAL_API_ROUTES.send,
        headers: JSON_HEADERS,
        body: JSON.stringify({ text: 'via mqtt' }),
      });
      expect(res.status).toBe(200);
      expect(requestSend).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['disconnected', 503],
      ['send_failed', 502],
      ['no_renderer', 502],
    ] as const)('maps a bridge %s answer to %i', async (error, status) => {
      const port = await startServer({
        requestSend: vi.fn().mockResolvedValue({ ok: false, error }),
      });
      const res = await httpRequest(port, {
        method: 'POST',
        path: LOCAL_API_ROUTES.send,
        headers: JSON_HEADERS,
        body: JSON.stringify({ text: 'x' }),
      });
      expect(res.status).toBe(status);
      expect(JSON.parse(res.body)).toEqual({ ok: false, error });
    });

    it.each([
      ['malformed JSON', '{"text":'],
      ['an empty text', JSON.stringify({ text: '' })],
      ['a negative channel', JSON.stringify({ text: 'x', channel: -1 })],
      ['a fractional toNode', JSON.stringify({ text: 'x', toNode: 1.5 })],
    ])('answers 400 for %s', async (_label, body) => {
      const requestSend = vi.fn().mockResolvedValue({ ok: true, messageId: 'm1' });
      const port = await startServer({ requestSend });
      const res = await httpRequest(port, {
        method: 'POST',
        path: LOCAL_API_ROUTES.send,
        headers: JSON_HEADERS,
        body,
      });
      expect(res.status).toBe(400);
      expect(JSON.parse(res.body)).toEqual({ ok: false, error: 'invalid_body' });
      expect(requestSend).not.toHaveBeenCalled();
    });

    it.each([
      ['just over the cap', LOCAL_API_MAX_BODY_BYTES + 1024],
      ['several megabytes', 5 * 1024 * 1024],
    ])(
      'delivers a 413 for a body %s instead of resetting',
      async (_label, size) => {
        const requestSend = vi.fn().mockResolvedValue({ ok: true, messageId: 'm1' });
        const port = await startServer({ requestSend });
        const body = JSON.stringify({ text: 'x'.repeat(size) });
        const res = await httpRequest(port, {
          method: 'POST',
          path: LOCAL_API_ROUTES.send,
          headers: JSON_HEADERS,
          body,
        });
        expect(res.status).toBe(413);
        expect(JSON.parse(res.body)).toEqual({ ok: false, error: 'body_too_large' });
        expect(requestSend).not.toHaveBeenCalled();
      },
      20_000,
    );
  });

  it('stops promptly while a send is still waiting for the bridge', async () => {
    let calledResolve: () => void = () => {};
    const called = new Promise<void>((resolve) => {
      calledResolve = resolve;
    });
    const requestSend = vi.fn(() => {
      calledResolve();
      return new Promise<never>(() => {});
    });
    const port = await getFreePort();
    const handle = await createLocalApiServer({
      port,
      authEnabled: true,
      credentials: { userId: 'alice', password: TEST_PASSWORD },
      appVersion: 'test',
      isRadioConnected: () => true,
      getFocus: () => ({ identityId: 'mt-1', protocol: 'meshtastic' }),
      getIdentities: () => [],
      getNodes: () => [],
      getMessages: () => ({ ok: true, page: { messages: [], nextCursor: null } }),
      requestSend,
    }).start();
    const inFlight = httpRequest(port, {
      method: 'POST',
      path: LOCAL_API_ROUTES.send,
      headers: JSON_HEADERS,
      body: JSON.stringify({ text: 'x' }),
    }).catch(() => 'closed');
    await called;
    const outcome = await Promise.race([
      handle.stop().then(() => 'stopped'),
      new Promise((resolve) => {
        setTimeout(() => {
          resolve('still waiting');
        }, 2000);
      }),
    ]);
    expect(outcome).toBe('stopped');
    await inFlight;
  });

  it('keeps throttling a local client after 30 failed attempts (known limitation)', async () => {
    const port = await startServer();
    for (let i = 0; i < LOCAL_API_AUTH_FAILURE_LIMIT_PER_MIN; i++) {
      const res = await httpGet(port, LOCAL_API_ROUTES.health, BAD_AUTH);
      expect(res.status).toBe(401);
    }
    // A correct password during lockout must not answer differently from a wrong one,
    // or the lockout would tell a guesser which attempt was right.
    const valid = await httpGet(port, LOCAL_API_ROUTES.health, GOOD_AUTH);
    expect(valid.status).toBe(429);
  });

  it('returns the health document, including version and radio state', async () => {
    const port = await startServer({ appVersion: '9.9.9', isRadioConnected: () => false });
    const res = await httpGet(port, LOCAL_API_ROUTES.health, GOOD_AUTH_HEADER);
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toEqual({
      ok: true,
      apiVersion: 1,
      version: '9.9.9',
      connected: false,
      authEnabled: true,
    });
  });

  it('names a null focus while the renderer has not reported an identity', async () => {
    const port = await startServer({
      getFocus: () => null,
      getIdentities: () => [],
      getNodes: () => [],
      getMessages: () => ({ ok: true, page: { messages: [], nextCursor: null } }),
    });
    const nodes = JSON.parse(
      (await httpGet(port, LOCAL_API_ROUTES.nodes, GOOD_AUTH_HEADER)).body,
    ) as Record<string, unknown>;
    expect(nodes).toEqual({ ok: true, identityId: null, protocol: null, nodes: [] });
    const messages = JSON.parse(
      (await httpGet(port, LOCAL_API_ROUTES.messages, GOOD_AUTH_HEADER)).body,
    ) as Record<string, unknown>;
    expect(messages).toEqual({
      ok: true,
      identityId: null,
      protocol: null,
      messages: [],
      nextCursor: null,
    });
  });

  it('clamps and defaults the messages limit', async () => {
    const getMessages = vi.fn().mockReturnValue({
      ok: true,
      page: { messages: [], nextCursor: null },
    });
    const port = await startServer({ getMessages });
    for (const query of ['', '?limit=0', '?limit=99999', '?limit=not-a-number', '?limit=2.9']) {
      const res = await httpGet(port, `${LOCAL_API_ROUTES.messages}${query}`, GOOD_AUTH_HEADER);
      expect(res.status).toBe(200);
    }
    expect(getMessages.mock.calls.map((call) => call[1].limit)).toEqual([200, 1, 2000, 200, 2]);
  });

  it.each(['/api/v1/unknown', LOCAL_API_ROUTES.health])(
    'returns 404 for an unrouted request (%s with POST)',
    async (path) => {
      const port = await startServer();
      const res = await httpRequest(port, {
        method: 'POST',
        path,
        headers: JSON_HEADERS,
        body: '{}',
      });
      expect(res.status).toBe(404);
      expect(JSON.parse(res.body)).toEqual({ ok: false, error: 'not_found' });
    },
  );

  it('rejects an oversized text field before calling the bridge', async () => {
    const requestSend = vi.fn().mockResolvedValue({ ok: true, messageId: 'm1' });
    const port = await startServer({ requestSend });
    const res = await httpRequest(port, {
      method: 'POST',
      path: LOCAL_API_ROUTES.send,
      headers: JSON_HEADERS,
      body: JSON.stringify({ text: 'x'.repeat(32_769) }),
    });
    expect(res.status).toBe(400);
    expect(JSON.parse(res.body)).toEqual({ ok: false, error: 'invalid_body' });
    expect(requestSend).not.toHaveBeenCalled();
  });

  it('requires JSON content type for send', async () => {
    const requestSend = vi.fn().mockResolvedValue({ ok: true, messageId: 'm1' });
    const port = await startServer({ requestSend });
    const res = await httpRequest(port, {
      method: 'POST',
      path: LOCAL_API_ROUTES.send,
      headers: { Authorization: GOOD_AUTH },
      body: JSON.stringify({ text: 'hi' }),
    });
    expect(res.status).toBe(415);
    expect(JSON.parse(res.body)).toEqual({ ok: false, error: 'unsupported_media_type' });
    expect(requestSend).not.toHaveBeenCalled();
  });

  it('defaults channel to 0 and accepts an explicit null toNode', async () => {
    const requestSend = vi.fn().mockResolvedValue({ ok: true, messageId: 'm1' });
    const port = await startServer({ requestSend });
    const res = await httpRequest(port, {
      method: 'POST',
      path: LOCAL_API_ROUTES.send,
      headers: JSON_HEADERS,
      body: JSON.stringify({ text: 'hi', toNode: null }),
    });
    expect(res.status).toBe(200);
    expect(requestSend).toHaveBeenCalledWith({
      text: 'hi',
      channel: 0,
      toNode: null,
      identityId: 'mt-1',
    });
  });

  it('returns 500 internal_error when the bridge promise rejects', async () => {
    const requestSend = vi.fn().mockRejectedValue(new Error('bridge exploded'));
    const port = await startServer({ requestSend });
    const res = await httpRequest(port, {
      method: 'POST',
      path: LOCAL_API_ROUTES.send,
      headers: JSON_HEADERS,
      body: JSON.stringify({ text: 'hi' }),
    });
    expect(res.status).toBe(500);
    expect(JSON.parse(res.body)).toEqual({ ok: false, error: 'internal_error' });
  });

  it('sends a WebSocket greeting and pushes broadcast events', async () => {
    const port = await getFreePort();
    const handle = await createLocalApiServer({
      port,
      authEnabled: true,
      credentials: { userId: 'alice', password: TEST_PASSWORD },
      appVersion: 'test',
      isRadioConnected: () => true,
      getFocus: () => null,
      getIdentities: () => [],
      getNodes: () => [],
      getMessages: () => ({ ok: true, page: { messages: [], nextCursor: null } }),
      requestSend: vi.fn().mockResolvedValue({ ok: true, messageId: 'm1' }),
    }).start();
    stops.push(handle.stop);

    const ws = new WebSocket(`ws://${LOCAL_API_BIND_HOST}:${port}${LOCAL_API_ROUTES.events}`, {
      headers: { Authorization: GOOD_AUTH_HEADER },
    });
    try {
      const first = await new Promise<unknown>((resolve, reject) => {
        ws.once('message', (data) => {
          resolve(JSON.parse(wsText(data)) as unknown);
        });
        ws.once('error', reject);
      });
      expect(first).toEqual({ type: 'hello', ok: true, apiVersion: 1, seq: 0 });

      handle.publishEvent({
        event: 'focus.changed',
        identityId: null,
        protocol: null,
        data: { identityId: null, protocol: null },
      });
      const pushed = await new Promise<unknown>((resolve, reject) => {
        ws.once('message', (data) => {
          resolve(JSON.parse(wsText(data)) as unknown);
        });
        ws.once('error', reject);
      });
      expect(pushed).toMatchObject({
        type: 'event',
        event: 'focus.changed',
        seq: 1,
        identityId: null,
        protocol: null,
        data: { identityId: null, protocol: null },
      });
    } finally {
      ws.close();
    }
  }, 10_000);

  it('enforces the overall request budget', async () => {
    const port = await startServer({ authEnabled: false, credentials: null });
    for (let i = 0; i < LOCAL_API_HTTP_RATE_LIMIT_PER_MIN; i++) {
      const res = await httpGet(port, LOCAL_API_ROUTES.health);
      expect(res.status).toBe(200);
    }
    const limited = await httpGet(port, LOCAL_API_ROUTES.health);
    expect(limited.status).toBe(429);
    expect(JSON.parse(limited.body)).toEqual({ ok: false, error: 'rate_limited' });
  }, 30_000);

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

  it('responds 400 Bad Request on malformed WS upgrade URL without uncaughtException (MAIN-12)', async () => {
    const port = await startServer({ authEnabled: false, credentials: null });
    const uncaught: unknown[] = [];
    const onUncaught = (err: unknown) => {
      uncaught.push(err);
    };
    process.on('uncaughtException', onUncaught);
    try {
      const response = await new Promise<string>((resolve, reject) => {
        const sock = net.connect(port, LOCAL_API_BIND_HOST, () => {
          sock.write(
            'GET http://[::1 HTTP/1.1\r\n' +
              `Host: ${LOCAL_API_BIND_HOST}:${port}\r\n` +
              'Connection: Upgrade\r\n' +
              'Upgrade: websocket\r\n' +
              'Sec-WebSocket-Version: 13\r\n' +
              `Sec-WebSocket-Key: ${Buffer.from('test-key-123456').toString('base64')}\r\n\r\n`,
          );
        });
        const chunks: Buffer[] = [];
        sock.on('data', (c) => chunks.push(typeof c === 'string' ? Buffer.from(c) : c));
        sock.on('end', () => {
          resolve(Buffer.concat(chunks).toString('utf8'));
        });
        sock.on('close', () => {
          resolve(Buffer.concat(chunks).toString('utf8'));
        });
        sock.on('error', reject);
      });
      expect(response).toContain('HTTP/1.1 400 Bad Request');
      expect(uncaught).toEqual([]);
    } finally {
      process.off('uncaughtException', onUncaught);
    }
  });

  it('enforces maxWsClients cap and frees slots on client close/error (MAIN-12)', async () => {
    const port = await startServer({
      authEnabled: false,
      credentials: null,
      maxWsClients: 2,
    });
    const openWs = () =>
      new Promise<WebSocket>((resolve, reject) => {
        const ws = new WebSocket(`ws://${LOCAL_API_BIND_HOST}:${port}${LOCAL_API_ROUTES.events}`);
        ws.once('open', () => {
          resolve(ws);
        });
        ws.once('error', reject);
      });

    const ws1 = await openWs();
    const ws2 = await openWs();
    try {
      const thirdStatus = await new Promise<number>((resolve, reject) => {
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
              'Sec-WebSocket-Key': Buffer.from('test-key-cap123').toString('base64'),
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
      expect(thirdStatus).toBe(503);

      // Closing one client frees a slot.
      await new Promise<void>((resolve) => {
        ws1.once('close', () => {
          resolve();
        });
        ws1.close();
      });
      const ws3 = await openWs();
      ws3.close();
    } finally {
      ws1.close();
      ws2.close();
    }
  });

  describe('identities and explicit targeting', () => {
    const identities: LocalApiIdentityDescriptor[] = [
      {
        identityId: 'mt-1',
        protocol: 'meshtastic',
        displayName: 'Home',
        selfNodeNum: 1,
        focused: true,
        connection: { status: 'connected', mqttStatus: 'disconnected', connectionType: 'ble' },
      },
      {
        identityId: 'rc-1',
        protocol: 'reticulum',
        displayName: 'Reticulum',
        selfNodeNum: 2,
        focused: false,
        connection: { status: 'connected', mqttStatus: 'disconnected', connectionType: 'tcp' },
      },
    ];

    it('lists identities after authentication', async () => {
      const port = await startServer({ getIdentities: () => identities });
      const denied = await httpGet(port, LOCAL_API_ROUTES.identities);
      expect(denied.status).toBe(401);
      const res = await httpGet(port, LOCAL_API_ROUTES.identities, GOOD_AUTH_HEADER);
      expect(res.status).toBe(200);
      expect(JSON.parse(res.body)).toEqual({ ok: true, identities });
    });

    it('reads nodes and messages for an explicit identity, not only the focused one', async () => {
      const getNodes = vi.fn((focus: { identityId: string; protocol: string } | null) =>
        focus ? [{ focus: focus.identityId }] : [],
      );
      const getMessages = vi.fn((focus: { identityId: string; protocol: string } | null) => ({
        ok: true as const,
        page: { messages: focus ? [{ focus: focus.identityId }] : [], nextCursor: null },
      }));
      const port = await startServer({ getIdentities: () => identities, getNodes, getMessages });
      const nodes = await httpGet(
        port,
        `${LOCAL_API_ROUTES.nodes}?identityId=rc-1`,
        GOOD_AUTH_HEADER,
      );
      expect(nodes.status).toBe(200);
      expect(JSON.parse(nodes.body)).toEqual({
        ok: true,
        identityId: 'rc-1',
        protocol: 'reticulum',
        nodes: [{ focus: 'rc-1' }],
      });
      const messages = await httpGet(
        port,
        `${LOCAL_API_ROUTES.messages}?identityId=rc-1`,
        GOOD_AUTH_HEADER,
      );
      expect(messages.status).toBe(200);
      expect(JSON.parse(messages.body)).toEqual({
        ok: true,
        identityId: 'rc-1',
        protocol: 'reticulum',
        messages: [{ focus: 'rc-1' }],
        nextCursor: null,
      });
      expect(getNodes).toHaveBeenLastCalledWith({ identityId: 'rc-1', protocol: 'reticulum' });
      expect(getMessages).toHaveBeenLastCalledWith(
        { identityId: 'rc-1', protocol: 'reticulum' },
        { limit: 200, cursor: null },
      );
    });

    it('rejects unknown and malformed identity parameters', async () => {
      const port = await startServer({ getIdentities: () => identities });
      const unknown = await httpGet(
        port,
        `${LOCAL_API_ROUTES.nodes}?identityId=missing`,
        GOOD_AUTH_HEADER,
      );
      expect(unknown.status).toBe(404);
      expect(JSON.parse(unknown.body)).toEqual({ ok: false, error: 'identity_not_found' });
      const blank = await httpGet(
        port,
        `${LOCAL_API_ROUTES.messages}?identityId=%20`,
        GOOD_AUTH_HEADER,
      );
      expect(blank.status).toBe(400);
      expect(JSON.parse(blank.body)).toEqual({ ok: false, error: 'invalid_identity' });
    });

    it('returns invalid_cursor and nextCursor from the messages route', async () => {
      const getMessages = vi.fn(() => ({ ok: false, error: 'invalid_cursor' }) as const);
      const port = await startServer({ getMessages });
      const bad = await httpGet(port, `${LOCAL_API_ROUTES.messages}?cursor=bad`, GOOD_AUTH_HEADER);
      expect(bad.status).toBe(400);
      expect(JSON.parse(bad.body)).toEqual({ ok: false, error: 'invalid_cursor' });
      expect(getMessages).toHaveBeenLastCalledWith(
        { identityId: 'mt-1', protocol: 'meshtastic' },
        { limit: 200, cursor: 'bad' },
      );

      const paged = vi.fn(() => ({
        ok: true as const,
        page: { messages: [{ id: 1 }], nextCursor: 'cursor-2' },
      }));
      const port2 = await startServer({ getMessages: paged });
      const res = await httpGet(port2, LOCAL_API_ROUTES.messages, GOOD_AUTH_HEADER);
      expect(JSON.parse(res.body)).toMatchObject({ nextCursor: 'cursor-2' });
    });

    it('sends to an explicit identity and validates protocol-specific targets', async () => {
      const requestSend = vi.fn().mockResolvedValue({ ok: true, messageId: 'm1' });
      const port = await startServer({ getIdentities: () => identities, requestSend });
      const hash = 'ab'.repeat(16);
      const ok = await httpRequest(port, {
        method: 'POST',
        path: LOCAL_API_ROUTES.send,
        headers: JSON_HEADERS,
        body: JSON.stringify({ text: 'hi', identityId: 'rc-1', toDestination: hash.toUpperCase() }),
      });
      expect(ok.status).toBe(200);
      expect(requestSend).toHaveBeenLastCalledWith({
        text: 'hi',
        channel: 0,
        toNode: undefined,
        identityId: 'rc-1',
        toDestination: hash,
      });

      const numericReticulum = await httpRequest(port, {
        method: 'POST',
        path: LOCAL_API_ROUTES.send,
        headers: JSON_HEADERS,
        body: JSON.stringify({ text: 'hi', identityId: 'rc-1', toNode: 5 }),
      });
      expect(numericReticulum.status).toBe(200);
      expect(requestSend).toHaveBeenLastCalledWith({
        text: 'hi',
        channel: 0,
        toNode: 5,
        identityId: 'rc-1',
      });

      for (const body of [
        { text: 'hi', identityId: 'rc-1' },
        { text: 'hi', identityId: 'rc-1', toNode: 5, toDestination: hash },
        { text: 'hi', identityId: 'rc-1', channel: 1, toDestination: hash },
        { text: 'hi', identityId: 'mt-1', toDestination: hash },
      ]) {
        const res = await httpRequest(port, {
          method: 'POST',
          path: LOCAL_API_ROUTES.send,
          headers: JSON_HEADERS,
          body: JSON.stringify(body),
        });
        expect(res.status).toBe(400);
        expect(JSON.parse(res.body)).toEqual({ ok: false, error: 'unsupported_target' });
      }

      for (const body of [
        { text: 'hi', identityId: 'missing' },
        { text: 'hi', identityId: '' },
        { text: 'hi', toDestination: 'not-hex' },
      ]) {
        const res = await httpRequest(port, {
          method: 'POST',
          path: LOCAL_API_ROUTES.send,
          headers: JSON_HEADERS,
          body: JSON.stringify(body),
        });
        expect(res.status).toBe(body.identityId === 'missing' ? 404 : 400);
      }
    });

    it('rate-limits accepted sends separately from the request budget', async () => {
      const requestSend = vi.fn().mockResolvedValue({ ok: true, messageId: 'm1' });
      const port = await startServer({
        authEnabled: false,
        credentials: null,
        requestSend,
      });
      for (let i = 0; i < LOCAL_API_SEND_RATE_LIMIT_PER_MIN; i++) {
        const res = await httpRequest(port, {
          method: 'POST',
          path: LOCAL_API_ROUTES.send,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: 'hi' }),
        });
        expect(res.status).toBe(200);
      }
      const limited = await httpRequest(port, {
        method: 'POST',
        path: LOCAL_API_ROUTES.send,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'hi' }),
      });
      expect(limited.status).toBe(429);
      expect(JSON.parse(limited.body)).toEqual({ ok: false, error: 'send_rate_limited' });
      expect(requestSend).toHaveBeenCalledTimes(LOCAL_API_SEND_RATE_LIMIT_PER_MIN);
    });

    it('rejects sends when no focus identity is known and no identityId was given', async () => {
      const requestSend = vi.fn().mockResolvedValue({ ok: true, messageId: 'm1' });
      const port = await startServer({
        getFocus: () => null,
        getIdentities: () => identities,
        requestSend,
      });
      for (const body of [{ text: 'hi' }, { text: 'hi', toDestination: 'ab'.repeat(16) }]) {
        const res = await httpRequest(port, {
          method: 'POST',
          path: LOCAL_API_ROUTES.send,
          headers: JSON_HEADERS,
          body: JSON.stringify(body),
        });
        expect(res.status).toBe(503);
        expect(JSON.parse(res.body)).toEqual({ ok: false, error: 'disconnected' });
      }
      expect(requestSend).not.toHaveBeenCalled();
    });

    it('pins the resolved implicit-focus identity into the body sent to the renderer', async () => {
      const requestSend = vi.fn().mockResolvedValue({ ok: true, messageId: 'm1' });
      const port = await startServer({ getIdentities: () => identities, requestSend });
      const res = await httpRequest(port, {
        method: 'POST',
        path: LOCAL_API_ROUTES.send,
        headers: JSON_HEADERS,
        body: JSON.stringify({ text: 'implicit', channel: 0 }),
      });
      expect(res.status).toBe(200);
      expect(requestSend).toHaveBeenCalledWith(
        expect.objectContaining({ text: 'implicit', identityId: 'mt-1' }),
      );
    });
  });

  it('stamps sequential sequence numbers on published events and drops oversized payloads', async () => {
    const port = await getFreePort();
    const handle = await createLocalApiServer({
      port,
      authEnabled: false,
      credentials: null,
      appVersion: 'test',
      isRadioConnected: () => false,
      getFocus: () => null,
      getIdentities: () => [],
      getNodes: () => [],
      getMessages: () => ({ ok: true, page: { messages: [], nextCursor: null } }),
      requestSend: vi.fn().mockResolvedValue({ ok: true, messageId: 'm1' }),
    }).start();
    stops.push(handle.stop);
    const ws = new WebSocket(`ws://${LOCAL_API_BIND_HOST}:${port}${LOCAL_API_ROUTES.events}`);
    try {
      const hello = await new Promise<Record<string, unknown>>((resolve, reject) => {
        ws.once('message', (data) => {
          resolve(JSON.parse(wsText(data)) as Record<string, unknown>);
        });
        ws.once('error', reject);
      });
      expect(hello).toEqual({ type: 'hello', ok: true, apiVersion: 1, seq: 0 });

      const messages: Record<string, unknown>[] = [];
      ws.on('message', (data) => {
        messages.push(JSON.parse(wsText(data)) as Record<string, unknown>);
      });
      handle.publishEvent({
        event: 'focus.changed',
        identityId: null,
        protocol: null,
        data: { identityId: null, protocol: null },
      });
      handle.publishEvent({
        event: 'focus.changed',
        identityId: null,
        protocol: null,
        data: { identityId: null, protocol: null },
      });
      await vi.waitFor(() => {
        expect(messages).toHaveLength(2);
      });
      expect(messages.map((m) => m.seq)).toEqual([1, 2]);

      // Oversized event is dropped but still consumes a sequence number; no frame is sent.
      handle.publishEvent({
        event: 'focus.changed',
        identityId: 'x'.repeat(70_000),
        protocol: null,
        data: { identityId: 'x'.repeat(70_000), protocol: null },
      });
      handle.publishEvent({
        event: 'focus.changed',
        identityId: null,
        protocol: null,
        data: { identityId: null, protocol: null },
      });
      await vi.waitFor(() => {
        expect(messages).toHaveLength(3);
      });
      expect(messages[2].seq).toBe(4);
    } finally {
      ws.close();
    }
  }, 10_000);

  it('consumes a sequence number for dropped events', async () => {
    const port = await getFreePort();
    const handle = await createLocalApiServer({
      port,
      authEnabled: false,
      credentials: null,
      appVersion: 'test',
      isRadioConnected: () => false,
      getFocus: () => null,
      getIdentities: () => [],
      getNodes: () => [],
      getMessages: () => ({ ok: true, page: { messages: [], nextCursor: null } }),
      requestSend: vi.fn().mockResolvedValue({ ok: true, messageId: 'm1' }),
    }).start();
    stops.push(handle.stop);
    const ws = new WebSocket(`ws://${LOCAL_API_BIND_HOST}:${port}${LOCAL_API_ROUTES.events}`);
    try {
      await new Promise<void>((resolve, reject) => {
        ws.once('message', () => {
          resolve();
        });
        ws.once('error', reject);
      });
      handle.noteDroppedEvent();
      handle.publishEvent({
        event: 'focus.changed',
        identityId: null,
        protocol: null,
        data: { identityId: null, protocol: null },
      });
      const frame = await new Promise<Record<string, unknown>>((resolve, reject) => {
        ws.once('message', (data) => {
          resolve(JSON.parse(wsText(data)) as Record<string, unknown>);
        });
        ws.once('error', reject);
      });
      expect(frame.seq).toBe(2);
    } finally {
      ws.close();
    }
  }, 10_000);
});
