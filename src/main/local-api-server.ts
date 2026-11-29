import { timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

import { type WebSocket, WebSocketServer } from 'ws';

import {
  LOCAL_API_AUTH_FAILURE_LIMIT_PER_MIN,
  LOCAL_API_BIND_HOST,
  LOCAL_API_HTTP_RATE_LIMIT_PER_MIN,
  LOCAL_API_MAX_BODY_BYTES,
  LOCAL_API_MESSAGES_DEFAULT_LIMIT,
  LOCAL_API_MESSAGES_MAX_LIMIT,
  LOCAL_API_ROUTES,
  type LocalApiSendBody,
  type LocalApiSendResult,
  type LocalApiStoredCredentials,
} from '../shared/hobbyistGapsContracts';
import { MS_PER_MINUTE } from '../shared/timeConstants';
import { logCaughtDebug } from './caughtErrorPolicy';
import { sanitizeLogMessage } from './sanitize-log-message';

export interface LocalApiServerConfig {
  port: number;
  authEnabled: boolean;
  credentials: LocalApiStoredCredentials | null;
  appVersion: string;
  isRadioConnected: () => boolean;
  getNodes: () => unknown[];
  getMessages: (limit: number) => unknown[];
  requestSend: (body: LocalApiSendBody) => Promise<LocalApiSendResult>;
}

export interface LocalApiServerHandle {
  stop: () => Promise<void>;
  broadcastEvent: (payload: unknown) => void;
}

function writeJson(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
  });
  res.end(text);
}

function parseBasicAuth(header: string | undefined): { userId: string; password: string } | null {
  if (!header?.startsWith('Basic ')) return null;
  const encoded = header.slice('Basic '.length).trim();
  if (!encoded) return null;
  let decoded: string;
  try {
    decoded = Buffer.from(encoded, 'base64').toString('utf8');
  } catch {
    // catch-no-log-ok invalid Base64 in Authorization header
    return null;
  }
  const colon = decoded.indexOf(':');
  if (colon < 0) return null;
  const userId = decoded.slice(0, colon);
  const password = decoded.slice(colon + 1);
  if (!userId || !password) return null;
  return { userId, password };
}

function credentialsMatch(
  provided: { userId: string; password: string },
  stored: LocalApiStoredCredentials,
): boolean {
  const userBuf = Buffer.from(provided.userId);
  const storedUserBuf = Buffer.from(stored.userId);
  const passBuf = Buffer.from(provided.password);
  const storedPassBuf = Buffer.from(stored.password);
  if (userBuf.length !== storedUserBuf.length || passBuf.length !== storedPassBuf.length) {
    return false;
  }
  return timingSafeEqual(userBuf, storedUserBuf) && timingSafeEqual(passBuf, storedPassBuf);
}

async function readBody(req: IncomingMessage, maxBytes: number): Promise<string> {
  return await new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy();
        reject(new Error('body_too_large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', reject);
  });
}

function parseSendBody(raw: string): LocalApiSendBody | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    // catch-no-log-ok malformed send JSON body
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const o = parsed as Record<string, unknown>;
  if (typeof o.text !== 'string' || o.text.length === 0 || o.text.length > 32_768) return null;
  const channel =
    o.channel === undefined
      ? 0
      : typeof o.channel === 'number' && Number.isInteger(o.channel) && o.channel >= 0
        ? o.channel
        : null;
  if (channel === null) return null;
  let toNode: number | null | undefined = undefined;
  if (o.toNode !== undefined && o.toNode !== null) {
    if (typeof o.toNode !== 'number' || !Number.isInteger(o.toNode)) return null;
    toNode = o.toNode;
  } else if (o.toNode === null) {
    toNode = null;
  }
  return { text: o.text, channel, toNode };
}

export function createLocalApiServer(config: LocalApiServerConfig): {
  start: () => Promise<LocalApiServerHandle>;
} {
  let httpServer: Server | null = null;
  let wss: WebSocketServer | null = null;
  const wsClients = new Set<WebSocket>();
  let requestTimestamps: number[] = [];
  let authFailureTimestamps: number[] = [];

  const pruneWindow = (timestamps: number[], now: number): number[] => {
    const windowStart = now - MS_PER_MINUTE;
    return timestamps.filter((t) => t >= windowStart);
  };

  /** Overall HTTP/upgrade request budget (successful or not). */
  const checkRateLimit = (): boolean => {
    const now = Date.now();
    requestTimestamps = pruneWindow(requestTimestamps, now);
    if (requestTimestamps.length >= LOCAL_API_HTTP_RATE_LIMIT_PER_MIN) return false;
    requestTimestamps.push(now);
    return true;
  };

  /** Failed Basic-auth budget shared by HTTP handlers and WebSocket upgrades. */
  const authFailuresRemaining = (): boolean => {
    const now = Date.now();
    authFailureTimestamps = pruneWindow(authFailureTimestamps, now);
    return authFailureTimestamps.length < LOCAL_API_AUTH_FAILURE_LIMIT_PER_MIN;
  };

  const recordAuthFailure = (): void => {
    authFailureTimestamps = pruneWindow(authFailureTimestamps, Date.now());
    authFailureTimestamps.push(Date.now());
  };

  const authorize = (req: IncomingMessage, res: ServerResponse): boolean => {
    // Auth is mandatory whenever the listener is up (loopback is not an OS-user boundary).
    if (!config.credentials) {
      res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Mesh Client Local API"' });
      res.end();
      return false;
    }
    if (!authFailuresRemaining()) {
      writeJson(res, 429, { ok: false, error: 'rate_limited' });
      return false;
    }
    const creds = parseBasicAuth(req.headers.authorization);
    if (!creds || !credentialsMatch(creds, config.credentials)) {
      recordAuthFailure();
      res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Mesh Client Local API"' });
      res.end();
      return false;
    }
    return true;
  };

  /** WebSocket upgrade auth — same failure budget as HTTP (no distinguishable unthrottled 401). */
  const authorizeUpgrade = (
    req: IncomingMessage,
    socket: { write: (s: string) => void; destroy: () => void },
  ): boolean => {
    if (!config.credentials) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return false;
    }
    if (!authFailuresRemaining()) {
      socket.write('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return false;
    }
    const creds = parseBasicAuth(req.headers.authorization);
    if (!creds || !credentialsMatch(creds, config.credentials)) {
      recordAuthFailure();
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return false;
    }
    return true;
  };

  const handleRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (!checkRateLimit()) {
      writeJson(res, 429, { ok: false, error: 'rate_limited' });
      return;
    }
    const url = new URL(req.url ?? '/', `http://${LOCAL_API_BIND_HOST}`);
    const path = url.pathname;

    if (path === LOCAL_API_ROUTES.health && req.method === 'GET') {
      if (!authorize(req, res)) return;
      writeJson(res, 200, {
        ok: true,
        version: config.appVersion,
        connected: config.isRadioConnected(),
        authEnabled: true,
      });
      return;
    }

    if (path === LOCAL_API_ROUTES.nodes && req.method === 'GET') {
      if (!authorize(req, res)) return;
      writeJson(res, 200, { ok: true, nodes: config.getNodes() });
      return;
    }

    if (path === LOCAL_API_ROUTES.messages && req.method === 'GET') {
      if (!authorize(req, res)) return;
      const limitRaw = url.searchParams.get('limit');
      const parsedLimit = limitRaw ? parseInt(limitRaw, 10) : LOCAL_API_MESSAGES_DEFAULT_LIMIT;
      const limit = Number.isInteger(parsedLimit)
        ? Math.min(Math.max(1, parsedLimit), LOCAL_API_MESSAGES_MAX_LIMIT)
        : LOCAL_API_MESSAGES_DEFAULT_LIMIT;
      writeJson(res, 200, { ok: true, messages: config.getMessages(limit) });
      return;
    }

    if (path === LOCAL_API_ROUTES.send && req.method === 'POST') {
      if (!authorize(req, res)) return;
      if (!config.isRadioConnected()) {
        writeJson(res, 503, { ok: false, error: 'disconnected' });
        return;
      }
      let raw: string;
      try {
        raw = await readBody(req, LOCAL_API_MAX_BODY_BYTES);
      } catch (e: unknown) {
        logCaughtDebug('[local-api-server] readBody', e);
        const msg = e instanceof Error ? e.message : String(e);
        if (msg === 'body_too_large') {
          writeJson(res, 413, { ok: false, error: 'body_too_large' });
          return;
        }
        writeJson(res, 400, { ok: false, error: 'invalid_body' });
        return;
      }
      const body = parseSendBody(raw);
      if (!body) {
        writeJson(res, 400, { ok: false, error: 'invalid_body' });
        return;
      }
      const result = await config.requestSend(body);
      if (!result.ok) {
        const status = result.error === 'disconnected' ? 503 : 502;
        writeJson(res, status, result);
        return;
      }
      writeJson(res, 200, result);
      return;
    }

    writeJson(res, 404, { ok: false, error: 'not_found' });
  };

  const start = async (): Promise<LocalApiServerHandle> => {
    if (!config.credentials?.userId || !config.credentials.password) {
      throw new Error('localApi: credentials required before listen');
    }
    if (httpServer) {
      throw new Error('localApi: server already started');
    }
    httpServer = createServer((req, res) => {
      void handleRequest(req, res).catch((e: unknown) => {
        console.error(
          'mcL1520 [localApi] request failed ' +
            sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
        );
        if (!res.headersSent) writeJson(res, 500, { ok: false, error: 'internal_error' });
      });
    });
    wss = new WebSocketServer({ noServer: true });
    httpServer.on('upgrade', (req, socket, head) => {
      if (!checkRateLimit()) {
        socket.write('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
      const url = new URL(req.url ?? '/', `http://${LOCAL_API_BIND_HOST}`);
      if (url.pathname !== LOCAL_API_ROUTES.events) {
        socket.destroy();
        return;
      }
      if (!authorizeUpgrade(req, socket)) return;
      wss?.handleUpgrade(req, socket, head, (ws) => {
        wsClients.add(ws);
        ws.on('close', () => {
          wsClients.delete(ws);
        });
        ws.send(JSON.stringify({ type: 'hello', ok: true }));
      });
    });

    await new Promise<void>((resolve, reject) => {
      httpServer!.once('error', reject);
      httpServer!.listen(config.port, LOCAL_API_BIND_HOST, () => {
        resolve();
      });
    });

    return {
      stop: async () => {
        for (const ws of wsClients) ws.close();
        wsClients.clear();
        await new Promise<void>((resolve) => {
          wss?.close(() => {
            resolve();
          });
        });
        wss = null;
        await new Promise<void>((resolve, reject) => {
          if (!httpServer) {
            resolve();
            return;
          }
          httpServer.close((err) => {
            if (err) reject(err);
            else resolve();
          });
        });
        httpServer = null;
      },
      broadcastEvent: (payload: unknown) => {
        const text = JSON.stringify(payload);
        for (const ws of wsClients) {
          if (ws.readyState === ws.OPEN) ws.send(text);
        }
      },
    };
  };

  return { start };
}
