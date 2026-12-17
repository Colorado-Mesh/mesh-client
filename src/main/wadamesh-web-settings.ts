import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import WebSocket from 'ws';

import {
  WADAMESH_WEB_SETTINGS_VALUE_MAX_LENGTH,
  type WadameshWebSettingsAuthResult,
  type WadameshWebSettingsAuthStatus,
  type WadameshWebSettingsCategory,
  type WadameshWebSettingsCats,
  type WadameshWebSettingsChange,
  type WadameshWebSettingsGroup,
  type WadameshWebSettingsItem,
  type WadameshWebSettingsRequest,
  type WadameshWebSettingsResponse,
  type WadameshWebSettingsRunResponse,
  type WadameshWebSettingsViewInfo,
} from '../shared/wadameshWebSettings';
import { sanitizeLogMessage } from './log-service';
import { normalizeWadameshConsoleUrl } from './wadamesh-console';

const CONNECT_AUTH_TIMEOUT_MS = 6_000;
const CODE_AUTH_TIMEOUT_MS = 8_000;
const REQUEST_TIMEOUT_MS = 20_000;
const APPROVAL_WAIT_TIMEOUT_MS = 45_000;
const MAX_SETTINGS_CHANGES = 64;
const MAX_SETTINGS_ITEMS = 2_000;
const MAX_SETTINGS_ITEMS_BYTES = 512 * 1024;
const MAX_SETTINGS_MESSAGE_BYTES = 1024 * 1024;
const MAX_SETTINGS_ITEM_STRING_LENGTH = 64 * 1024;
const STALE_SETTINGS_PAGE_RE =
  /page changed|settings? changed|changed on the device|reloading|stale page|layout changed|invalid (?:settings )?page/i;
const CLIENT_ID_RE = /^[0-9a-f]{32}$/i;
const CLIENT_CODE_RE = /^\d{6}$/;

interface PendingRequest {
  q: number;
  onMessage: (msg: Record<string, unknown>) => void;
  fail: (err: Error) => void;
}

interface CodeWait {
  resolve: (result: WadameshWebSettingsAuthResult) => void;
  timer: NodeJS.Timeout;
}

interface Connection {
  url: string;
  termUrl: string;
  clientId: string;
  ws: WebSocket;
  status: WadameshWebSettingsAuthStatus | 'connecting';
  error?: string;
  authed: boolean;
  initialSettled: boolean;
  initial: Promise<WadameshWebSettingsAuthResult>;
  resolveInitial: (result: WadameshWebSettingsAuthResult) => void;
  initialTimer: NodeJS.Timeout | null;
  codeWait: CodeWait | null;
  pending: PendingRequest | null;
  queue: Promise<void>;
  q: number;
}

let activeConnection: Connection | null = null;

function isValidSettingsPath(path: string): boolean {
  if (path.length > 48) return false;
  if (path === '' || path === '-') return true;
  return path.split('.').every((part) => /^\d+$/.test(part));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function toBuffer(data: unknown): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) {
    return Buffer.concat(data.map((part) => Buffer.from(part as Uint8Array)));
  }
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  if (ArrayBuffer.isView(data)) {
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  }
  return Buffer.from(String(data), 'utf8');
}

function normalizeClientId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  return CLIENT_ID_RE.test(trimmed) ? trimmed : null;
}

function termUrlForConsole(consoleUrl: string): string | null {
  try {
    const parsed = new URL(consoleUrl);
    parsed.protocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
    parsed.pathname = '/term';
    parsed.search = '';
    parsed.hash = '';
    return parsed.toString();
  } catch (error: unknown) {
    console.debug(
      '[wadamesh-web-settings] invalid console URL: ' + sanitizeLogMessage(errorMessage(error)),
    );
    return null;
  }
}

function isSecureConsoleUrl(consoleUrl: string): boolean {
  return consoleUrl.startsWith('https://');
}

function authResultFor(conn: Connection): WadameshWebSettingsAuthResult {
  if (conn.status === 'ok') return { ok: true, status: 'ok', url: conn.url };
  if (conn.status === 'waiting') return { ok: false, status: 'waiting', url: conn.url };
  if (conn.status === 'denied') {
    return {
      ok: false,
      status: 'denied',
      url: conn.url,
      error: conn.error ?? 'The device denied this browser.',
    };
  }
  return {
    ok: false,
    status: 'error',
    url: conn.url,
    error: conn.error ?? 'Could not connect to the WADAMESH settings console.',
  };
}

function settleInitial(conn: Connection, result: WadameshWebSettingsAuthResult): void {
  if (conn.initialSettled) return;
  conn.initialSettled = true;
  if (conn.initialTimer) {
    clearTimeout(conn.initialTimer);
    conn.initialTimer = null;
  }
  conn.resolveInitial({ ...result, url: conn.url });
}

function finishCodeWait(conn: Connection, result: WadameshWebSettingsAuthResult): void {
  const wait = conn.codeWait;
  if (!wait) return;
  conn.codeWait = null;
  clearTimeout(wait.timer);
  wait.resolve({ ...result, url: conn.url });
}

function setSessionReady(conn: Connection): void {
  conn.authed = true;
  conn.status = 'ok';
  conn.error = undefined;
}

function dispatchCfg(conn: Connection, msg: Record<string, unknown>): void {
  const pending = conn.pending;
  if (!pending) return;
  const q = typeof msg.q === 'number' ? msg.q : null;
  if (q !== null && q !== pending.q) return;
  pending.onMessage(msg);
}

function handleAuthText(conn: Connection, text: string): void {
  if (conn.codeWait) {
    if (text === 'AUTH OK') {
      setSessionReady(conn);
      finishCodeWait(conn, { ok: true, status: 'ok' });
      return;
    }
    if (text === 'WAIT') return;
    if (text.startsWith('ERR')) {
      finishCodeWait(conn, { ok: false, status: 'error', error: text.trim() });
      return;
    }
  }
  if (text === 'AUTH OK') {
    setSessionReady(conn);
    settleInitial(conn, { ok: true, status: 'ok' });
    return;
  }
  if (text === 'WAIT') {
    conn.status = 'waiting';
    settleInitial(conn, { ok: false, status: 'waiting' });
    return;
  }
  if (text.startsWith('ERR')) {
    const denied = /denied/i.test(text);
    conn.status = denied ? 'denied' : 'error';
    conn.error = text.trim();
    settleInitial(conn, { ok: false, status: conn.status, error: conn.error });
    return;
  }
}

function handleSocketMessage(conn: Connection, data: unknown): void {
  const buf = toBuffer(data);
  if (buf.length > MAX_SETTINGS_MESSAGE_BYTES) {
    handleSocketFailure(conn, new Error('The device sent an oversized settings reply.'));
    try {
      conn.ws.terminate();
    } catch (error: unknown) {
      console.debug(
        '[wadamesh-web-settings] oversized reply terminate failed: ' +
          sanitizeLogMessage(errorMessage(error)),
      );
    }
    return;
  }
  if (!conn.authed) {
    const text = buf.toString('utf8').replace(/\0+$/g, '').trim();
    handleAuthText(conn, text);
    return;
  }
  if (buf.length === 0 || buf[0] !== 0x01) return;
  try {
    const parsed: unknown = JSON.parse(buf.subarray(1).toString('utf8'));
    if (!isRecord(parsed)) return;
    dispatchCfg(conn, parsed);
  } catch (error: unknown) {
    console.debug(
      '[wadamesh-web-settings] invalid settings reply: ' + sanitizeLogMessage(errorMessage(error)),
    );
  }
}

function failConnectionWork(conn: Connection, error: Error): void {
  settleInitial(conn, { ok: false, status: 'error', error: error.message });
  if (conn.pending) {
    const pending = conn.pending;
    conn.pending = null;
    pending.fail(error);
  }
  if (conn.codeWait) {
    finishCodeWait(conn, { ok: false, status: 'error', error: error.message });
  }
}

function handleSocketFailure(conn: Connection, error: Error): void {
  if (activeConnection === conn) {
    conn.status = 'error';
    conn.error = error.message;
  }
  failConnectionWork(conn, error);
}

function closeConnection(conn: Connection): void {
  const ws = conn.ws;
  failConnectionWork(conn, new Error('The WADAMESH settings session closed.'));
  try {
    ws.removeAllListeners();
    // Keep an error listener so an in-progress handshake error cannot go unhandled after close.
    ws.on('error', () => {});
    ws.close();
  } catch (error: unknown) {
    console.debug(
      '[wadamesh-web-settings] close failed: ' + sanitizeLogMessage(errorMessage(error)),
    );
  }
}

function createConnection(url: string, termUrl: string, clientId: string): Connection {
  let resolveInitial!: (result: WadameshWebSettingsAuthResult) => void;
  const initial = new Promise<WadameshWebSettingsAuthResult>((resolve) => {
    resolveInitial = resolve;
  });
  const ws = new WebSocket(termUrl, {
    handshakeTimeout: 5_000,
    maxPayload: MAX_SETTINGS_MESSAGE_BYTES,
  });
  const conn: Connection = {
    url,
    termUrl,
    clientId,
    ws,
    status: 'connecting',
    authed: false,
    initialSettled: false,
    initial,
    resolveInitial,
    initialTimer: null,
    codeWait: null,
    pending: null,
    queue: Promise.resolve(),
    q: 0,
  };
  conn.initialTimer = setTimeout(() => {
    if (conn.initialSettled) return;
    conn.status = 'error';
    conn.error = 'The WADAMESH settings console did not answer.';
    settleInitial(conn, { ok: false, status: 'error', error: conn.error });
    if (activeConnection === conn) activeConnection = null;
    closeConnection(conn);
  }, CONNECT_AUTH_TIMEOUT_MS);
  ws.on('open', () => {
    try {
      ws.send(`HELLO ${clientId} Mesh Client`);
    } catch (error: unknown) {
      handleSocketFailure(
        conn,
        new Error('Could not authenticate with the WADAMESH settings console.'),
      );
      console.debug(
        '[wadamesh-web-settings] HELLO send failed: ' + sanitizeLogMessage(errorMessage(error)),
      );
    }
  });
  ws.on('message', (data: unknown) => {
    handleSocketMessage(conn, data);
  });
  ws.on('error', (error: Error) => {
    handleSocketFailure(conn, new Error(`WADAMESH settings connection failed: ${error.message}`));
  });
  ws.on('close', () => {
    handleSocketFailure(conn, new Error('WADAMESH settings connection closed.'));
  });
  return conn;
}

async function connectWadameshWebSettings(
  rawUrl: unknown,
  rawClientId: unknown,
): Promise<WadameshWebSettingsAuthResult> {
  const consoleUrl = normalizeWadameshConsoleUrl(rawUrl);
  if (!consoleUrl) {
    return {
      ok: false,
      status: 'error',
      error: 'Enter an http:// or https:// WADAMESH console address.',
    };
  }
  const clientId = normalizeClientId(rawClientId);
  if (!clientId) {
    return { ok: false, status: 'error', error: 'Invalid settings browser id.' };
  }
  if (!isSecureConsoleUrl(consoleUrl)) {
    return {
      ok: false,
      status: 'error',
      url: consoleUrl,
      error: 'WADAMESH device settings require a TLS proxy (https://) address.',
    };
  }
  const termUrl = termUrlForConsole(consoleUrl);
  if (!termUrl) {
    return { ok: false, status: 'error', error: 'Invalid WADAMESH console address.' };
  }
  if (
    activeConnection?.url === consoleUrl &&
    activeConnection.clientId === clientId &&
    (activeConnection.ws.readyState === WebSocket.OPEN ||
      activeConnection.ws.readyState === WebSocket.CONNECTING)
  ) {
    if (activeConnection.status === 'error' || activeConnection.status === 'denied') {
      closeConnection(activeConnection);
      activeConnection = null;
    } else if (activeConnection.status === 'connecting') {
      return activeConnection.initial;
    } else {
      return authResultFor(activeConnection);
    }
  } else if (activeConnection) {
    closeConnection(activeConnection);
    activeConnection = null;
  }
  const conn = createConnection(consoleUrl, termUrl, clientId);
  activeConnection = conn;
  return conn.initial;
}

async function submitWadameshWebSettingsCode(
  rawUrl: unknown,
  rawClientId: unknown,
  rawCode: unknown,
): Promise<WadameshWebSettingsAuthResult> {
  const consoleUrl = normalizeWadameshConsoleUrl(rawUrl);
  if (!consoleUrl) {
    return { ok: false, status: 'error', error: 'Invalid WADAMESH console address.' };
  }
  if (!isSecureConsoleUrl(consoleUrl)) {
    return {
      ok: false,
      status: 'error',
      url: consoleUrl,
      error: 'WADAMESH device settings require a TLS proxy (https://) address.',
    };
  }
  const clientId = normalizeClientId(rawClientId);
  if (!clientId) {
    return { ok: false, status: 'error', error: 'Invalid settings browser id.' };
  }
  const code = typeof rawCode === 'string' ? rawCode.trim() : '';
  if (!CLIENT_CODE_RE.test(code)) {
    return { ok: false, status: 'error', error: 'Enter the 6-digit code shown on the device.' };
  }
  const conn = activeConnection;
  if (conn?.url !== consoleUrl || conn.clientId !== clientId) {
    return { ok: false, status: 'error', error: 'Connect to the WADAMESH console first.' };
  }
  if (conn.authed) return authResultFor(conn);
  if (conn.ws.readyState !== WebSocket.OPEN) {
    return { ok: false, status: 'error', error: 'The WADAMESH settings connection is closed.' };
  }
  if (conn.codeWait) {
    return { ok: false, status: 'error', error: 'A code is already being checked.' };
  }
  return new Promise<WadameshWebSettingsAuthResult>((resolve) => {
    const wait: CodeWait = {
      resolve,
      timer: setTimeout(() => {
        if (conn.codeWait === wait) conn.codeWait = null;
        resolve({
          ok: false,
          status: 'error',
          url: conn.url,
          error: 'The device did not answer the code.',
        });
      }, CODE_AUTH_TIMEOUT_MS),
    };
    conn.codeWait = wait;
    try {
      conn.ws.send(`CODE ${conn.clientId} ${code}`);
    } catch (error: unknown) {
      console.debug(
        '[wadamesh-web-settings] CODE send failed: ' + sanitizeLogMessage(errorMessage(error)),
      );
      finishCodeWait(conn, {
        ok: false,
        status: 'error',
        error: 'Could not send the code to the device.',
      });
    }
  });
}

function nextQuestion(conn: Connection): number {
  conn.q += 1;
  if (conn.q > 2_000_000_000) conn.q = 1;
  return conn.q;
}

interface CfgControls<T> {
  complete: (value: T) => void;
  fail: (err: Error) => void;
  extend: (timeoutMs: number) => void;
}

function sendCfgCommand<T>(
  conn: Connection,
  build: (q: number) => string,
  timeoutMs: number,
  onMessage: (msg: Record<string, unknown>, controls: CfgControls<T>) => void,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (!conn.authed || conn.ws.readyState !== WebSocket.OPEN) {
      reject(new Error('The WADAMESH settings connection is not ready.'));
      return;
    }
    if (conn.pending) {
      reject(new Error('Another WADAMESH settings request is still running.'));
      return;
    }
    const q = nextQuestion(conn);
    let settled = false;
    let timer: NodeJS.Timeout | null = null;
    const clearTimer = (): void => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    };
    const complete = (value: T): void => {
      if (settled) return;
      settled = true;
      clearTimer();
      if (conn.pending?.q === q) conn.pending = null;
      resolve(value);
    };
    const fail = (error: Error): void => {
      if (settled) return;
      settled = true;
      clearTimer();
      if (conn.pending?.q === q) conn.pending = null;
      reject(error);
    };
    const extend = (nextTimeoutMs: number): void => {
      clearTimer();
      timer = setTimeout(() => {
        fail(new Error('The WADAMESH settings request timed out.'));
      }, nextTimeoutMs);
    };
    const pending: PendingRequest = {
      q,
      onMessage: (msg) => {
        onMessage(msg, { complete, fail, extend });
      },
      fail,
    };
    conn.pending = pending;
    extend(timeoutMs);
    try {
      conn.ws.send(build(q));
    } catch (error: unknown) {
      console.debug(
        '[wadamesh-web-settings] command send failed: ' + sanitizeLogMessage(errorMessage(error)),
      );
      fail(new Error('Could not send the WADAMESH settings request.'));
    }
  });
}

function enqueueCfg<T>(conn: Connection, task: () => Promise<T>): Promise<T> {
  const run = conn.queue.then(task, task);
  conn.queue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

function messageError(msg: Record<string, unknown>): string {
  return typeof msg.m === 'string' && msg.m.trim()
    ? msg.m.trim()
    : 'The device rejected the settings request.';
}

function parseCategories(raw: unknown): WadameshWebSettingsCats {
  const groupsRaw = Array.isArray(raw) ? raw : [];
  const g: WadameshWebSettingsGroup[] = [];
  for (const group of groupsRaw) {
    if (!isRecord(group)) continue;
    const categories: WadameshWebSettingsCategory[] = [];
    const catsRaw = Array.isArray(group.c) ? group.c : [];
    for (const cat of catsRaw) {
      if (!isRecord(cat)) continue;
      if (typeof cat.id !== 'number' && typeof cat.id !== 'string') continue;
      categories.push({
        id: cat.id,
        l: typeof cat.l === 'string' ? cat.l : String(cat.id),
        ...(typeof cat.e === 'string' ? { e: cat.e } : {}),
        ...(typeof cat.v === 'string' ? { v: cat.v } : {}),
      });
    }
    g.push({ t: typeof group.t === 'string' ? group.t : '', c: categories });
  }
  return { dev: '', g };
}

function parseViewInfo(
  msg: Record<string, unknown>,
  fallbackPath: string,
): WadameshWebSettingsViewInfo {
  return {
    ti: typeof msg.ti === 'string' ? msg.ti : '',
    p: typeof msg.p === 'string' ? msg.p : fallbackPath,
    n: typeof msg.n === 'number' && Number.isFinite(msg.n) ? Math.max(0, Math.trunc(msg.n)) : 0,
    ...(msg.more === 1 ? { more: 1 } : {}),
  };
}

const ITEM_KINDS = new Set<string>([
  'card',
  'switch',
  'choice',
  'drop',
  'slider',
  'field',
  'step',
  'swatch',
  'action',
  'button',
  'info',
  'note',
  'tile',
  'dot',
]);

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isBoundedString(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_SETTINGS_ITEM_STRING_LENGTH;
}

function parseItems(raw: unknown): WadameshWebSettingsItem[] | null {
  if (!Array.isArray(raw)) return [];
  const items: WadameshWebSettingsItem[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) return null;
    if (!isFiniteNumber(entry.i) || !Number.isInteger(entry.i) || entry.i < 0) return null;
    if (typeof entry.k !== 'string' || !ITEM_KINDS.has(entry.k)) return null;
    for (const key of ['t', 'h', 's', 'lo', 'hi', 'ph', 'm', 'p'] as const) {
      if (entry[key] !== undefined && !isBoundedString(entry[key])) return null;
    }
    if (
      entry.v !== undefined &&
      !(typeof entry.v === 'string' ? isBoundedString(entry.v) : isFiniteNumber(entry.v))
    ) {
      return null;
    }
    for (const key of [
      'd',
      'mn',
      'mx',
      'pw',
      'set',
      'ml',
      'num',
      'kd',
      'ch',
      'sv',
      'g',
      'on',
      'tn',
    ] as const) {
      if (entry[key] !== undefined && !isFiniteNumber(entry[key])) return null;
    }
    for (const key of ['bw', 'en'] as const) {
      if (entry[key] === undefined) continue;
      const value = entry[key];
      if (!Array.isArray(value) || !value.every(isFiniteNumber)) return null;
    }
    if (
      entry.o !== undefined &&
      !isBoundedString(entry.o) &&
      (!Array.isArray(entry.o) || !entry.o.every((part) => isBoundedString(part)))
    ) {
      return null;
    }
    if (
      entry.c !== undefined &&
      !isBoundedString(entry.c) &&
      (!Array.isArray(entry.c) || !entry.c.every((part) => isBoundedString(part)))
    ) {
      return null;
    }
    items.push(entry as unknown as WadameshWebSettingsItem);
  }
  return items;
}

function appendSettingsItems(
  items: WadameshWebSettingsItem[],
  budget: { items: number; bytes: number },
  raw: unknown,
  fail: (err: Error) => void,
): void {
  if (!Array.isArray(raw)) {
    fail(new Error('The device sent an invalid settings page.'));
    return;
  }
  if (raw.length > MAX_SETTINGS_ITEMS - budget.items) {
    fail(new Error('The device sent too many settings items.'));
    return;
  }
  const parsedItems = parseItems(raw);
  if (parsedItems === null) {
    fail(new Error('The device sent an invalid settings page.'));
    return;
  }
  const chunkBytes = Buffer.byteLength(JSON.stringify(raw), 'utf8');
  if (chunkBytes > MAX_SETTINGS_ITEMS_BYTES - budget.bytes) {
    fail(new Error('The device sent too many settings items.'));
    return;
  }
  budget.items += parsedItems.length;
  budget.bytes += chunkBytes;
  for (const item of parsedItems) items.push(item);
}

async function sendSimpleOk(conn: Connection, build: (q: number) => string): Promise<void> {
  await sendCfgCommand<undefined>(conn, build, REQUEST_TIMEOUT_MS, (msg, controls) => {
    if (msg.k === 'ok') {
      controls.complete(undefined);
      return;
    }
    if (msg.k === 'err') {
      controls.fail(new Error(messageError(msg)));
    }
  });
}

function sanitizeChangeValue(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  if (value.length > WADAMESH_WEB_SETTINGS_VALUE_MAX_LENGTH) return null;
  if (/[\0\r\n]/.test(value)) return null;
  return value;
}

function validateRunRequest(request: Extract<WadameshWebSettingsRequest, { op: 'run' }>): {
  catId: number;
  path: string;
  index: number;
  itemCount: number;
  changes: { index: number; value: string }[];
} | null {
  if (!Number.isInteger(request.catId) || request.catId < 0 || request.catId > 1000) return null;
  if (typeof request.path !== 'string' || !isValidSettingsPath(request.path)) {
    return null;
  }
  if (!Number.isInteger(request.index) || request.index < -1 || request.index > 10_000) return null;
  if (!Number.isInteger(request.itemCount) || request.itemCount < 0 || request.itemCount > 10_000) {
    return null;
  }
  if (!Array.isArray(request.changes) || request.changes.length > MAX_SETTINGS_CHANGES) return null;
  const changes: WadameshWebSettingsChange[] = [];
  for (const change of request.changes) {
    if (
      !isRecord(change) ||
      !Number.isInteger(change.index) ||
      change.index < 0 ||
      change.index > 10_000
    ) {
      return null;
    }
    const value = sanitizeChangeValue(change.value);
    if (value === null) return null;
    changes.push({ index: change.index, value });
  }
  const seen = new Set<number>();
  const deduped = changes.filter((change) => {
    if (seen.has(change.index)) return false;
    seen.add(change.index);
    return true;
  });
  return {
    catId: request.catId,
    path: request.path || '-',
    index: request.index,
    itemCount: request.itemCount,
    changes: deduped,
  };
}

async function fetchCategories(conn: Connection): Promise<WadameshWebSettingsCats> {
  return sendCfgCommand<WadameshWebSettingsCats>(
    conn,
    (q) => `@cfg cats ${q}`,
    REQUEST_TIMEOUT_MS,
    (msg, controls) => {
      if (msg.k === 'err') {
        controls.fail(new Error(messageError(msg)));
        return;
      }
      if (msg.k !== 'cats') return;
      const parsed = parseCategories(msg.g);
      controls.complete({ dev: typeof msg.dev === 'string' ? msg.dev : '', g: parsed.g });
    },
  );
}

async function fetchView(
  conn: Connection,
  catId: number,
  path: string,
): Promise<{ view: WadameshWebSettingsViewInfo; items: WadameshWebSettingsItem[] }> {
  let view: WadameshWebSettingsViewInfo | null = null;
  const items: WadameshWebSettingsItem[] = [];
  const itemBudget = { items: 0, bytes: 0 };
  return sendCfgCommand(
    conn,
    (q) => `@cfg view ${q} ${catId} ${path}`,
    REQUEST_TIMEOUT_MS,
    (msg, controls) => {
      if (msg.k === 'err') {
        controls.fail(new Error(messageError(msg)));
        return;
      }
      if (msg.k === 'view') {
        view = parseViewInfo(msg, path);
        return;
      }
      if (msg.k === 'items') {
        appendSettingsItems(items, itemBudget, msg.a, controls.fail);
        return;
      }
      if (msg.k === 'end') {
        controls.complete({
          view: view ?? { ti: '', p: path, n: items.length },
          items,
        });
      }
    },
  );
}

async function runAction(
  conn: Connection,
  request: Extract<WadameshWebSettingsRequest, { op: 'run' }>,
): Promise<WadameshWebSettingsRunResponse> {
  const validated = validateRunRequest(request);
  if (!validated) throw new Error('Invalid WADAMESH settings request.');
  await sendSimpleOk(conn, (q) => `@cfg clr ${q}`);
  for (const change of validated.changes) {
    await sendSimpleOk(conn, (q) => `@cfg set ${q} ${change.index} ${change.value}`);
  }
  let view: WadameshWebSettingsViewInfo | null = null;
  const items: WadameshWebSettingsItem[] = [];
  const itemBudget = { items: 0, bytes: 0 };
  let askMessage: string | null = null;
  let askApplied = false;
  return sendCfgCommand<WadameshWebSettingsRunResponse>(
    conn,
    (q) =>
      `@cfg run ${q} ${validated.catId} ${validated.path} ${validated.index} ${validated.itemCount} ${request.confirm ? 1 : 0}`,
    REQUEST_TIMEOUT_MS,
    (msg, controls) => {
      const kind = msg.k;
      if (kind === 'err') {
        controls.fail(new Error(messageError(msg)));
        return;
      }
      if (kind === 'view') {
        view = parseViewInfo(msg, validated.path);
        return;
      }
      if (kind === 'items') {
        appendSettingsItems(items, itemBudget, msg.a, controls.fail);
        return;
      }
      if (kind === 'end') {
        controls.complete({
          kind: 'view',
          view: view ?? { ti: '', p: validated.path, n: items.length },
          items,
        });
        return;
      }
      if (kind === 'confirm') {
        controls.complete({
          kind: 'confirm',
          message: typeof msg.m === 'string' ? msg.m : 'Confirm this change?',
          applied: msg.ap === 1,
        });
        return;
      }
      if (kind === 'ask') {
        askMessage = typeof msg.m === 'string' ? msg.m : 'Approve this change on the device.';
        askApplied = msg.ap === 1;
        controls.extend(APPROVAL_WAIT_TIMEOUT_MS);
        return;
      }
      if (kind === 'grant') {
        if (askMessage === null) return;
        controls.complete({
          kind: 'ask',
          message: askMessage,
          granted: msg.g === 1,
          applied: askApplied,
        });
        return;
      }
      if (kind === 'done') {
        controls.complete({
          kind: 'done',
          ...(typeof msg.al === 'string' && msg.al ? { alert: msg.al } : {}),
          ...(msg.pt === 1 ? { partial: true } : {}),
          ...(msg.cl === 1 ? { closed: true } : {}),
          ...(msg.op === 1 ? { opened: true } : {}),
        });
      }
    },
  );
}

async function handleWebSettingsRequest(
  rawUrl: unknown,
  rawClientId: unknown,
  rawRequest: unknown,
): Promise<WadameshWebSettingsResponse> {
  const consoleUrl = normalizeWadameshConsoleUrl(rawUrl);
  if (!consoleUrl) return { ok: false, error: 'Invalid WADAMESH console address.' };
  if (!isSecureConsoleUrl(consoleUrl)) {
    return {
      ok: false,
      error: 'WADAMESH device settings require a TLS proxy (https://) address.',
    };
  }
  const clientId = normalizeClientId(rawClientId);
  if (!clientId) return { ok: false, error: 'Invalid settings browser id.' };
  if (!isRecord(rawRequest) || typeof rawRequest.op !== 'string') {
    return { ok: false, error: 'Invalid WADAMESH settings request.' };
  }
  const op = rawRequest.op;
  if (op === 'close') {
    if (activeConnection?.url === consoleUrl && activeConnection.clientId === clientId) {
      closeConnection(activeConnection);
      activeConnection = null;
    }
    return { ok: true, kind: 'close' };
  }
  const conn = activeConnection;
  if (
    conn?.url !== consoleUrl ||
    conn.clientId !== clientId ||
    !conn.authed ||
    conn.ws.readyState !== WebSocket.OPEN
  ) {
    return {
      ok: false,
      error: 'The WADAMESH settings session ended. Reconnect to continue.',
      sessionLost: true,
    };
  }
  try {
    if (op === 'cats') {
      const data = await enqueueCfg(conn, () => fetchCategories(conn));
      return { ok: true, kind: 'cats', data };
    }
    if (op === 'view') {
      const catId = rawRequest.catId;
      const path = rawRequest.path;
      if (!Number.isInteger(catId) || (catId as number) < 0 || (catId as number) > 1000) {
        return { ok: false, error: 'Invalid WADAMESH settings page.' };
      }
      if (typeof path !== 'string' || !isValidSettingsPath(path)) {
        return { ok: false, error: 'Invalid WADAMESH settings path.' };
      }
      const data = await enqueueCfg(conn, () => fetchView(conn, catId as number, path || '-'));
      return { ok: true, kind: 'view', data };
    }
    if (op === 'clr') {
      await enqueueCfg(conn, () => sendSimpleOk(conn, (q) => `@cfg clr ${q}`));
      return { ok: true, kind: 'clr' };
    }
    if (op === 'run') {
      if (
        typeof rawRequest.catId !== 'number' ||
        typeof rawRequest.path !== 'string' ||
        typeof rawRequest.index !== 'number' ||
        typeof rawRequest.itemCount !== 'number' ||
        typeof rawRequest.confirm !== 'boolean' ||
        !Array.isArray(rawRequest.changes)
      ) {
        return { ok: false, error: 'Invalid WADAMESH settings request.' };
      }
      const runRequest: Extract<WadameshWebSettingsRequest, { op: 'run' }> = {
        op: 'run',
        catId: rawRequest.catId,
        path: rawRequest.path,
        index: rawRequest.index,
        itemCount: rawRequest.itemCount,
        confirm: rawRequest.confirm,
        changes: rawRequest.changes as WadameshWebSettingsChange[],
      };
      const data = await enqueueCfg(conn, () => runAction(conn, runRequest));
      return { ok: true, kind: 'run', data };
    }
    return { ok: false, error: 'Unknown WADAMESH settings request.' };
  } catch (error: unknown) {
    const message = errorMessage(error);
    console.debug(
      '[wadamesh-web-settings] settings request failed: ' + sanitizeLogMessage(message),
    );
    const sessionLost =
      activeConnection !== conn || !conn.authed || conn.ws.readyState !== WebSocket.OPEN;
    return {
      ok: false,
      error: message,
      ...(sessionLost ? { sessionLost: true } : {}),
      ...(STALE_SETTINGS_PAGE_RE.test(message) ? { stalePage: true } : {}),
    };
  }
}

export function registerWadameshWebSettingsHandlers(
  ipcMain: Pick<IpcMain, 'handle'>,
  assertIpcSender: (event: IpcMainInvokeEvent, channel: string) => void,
): void {
  ipcMain.handle(
    'wadamesh:webSettingsConnect',
    async (event, rawUrl: unknown, rawClientId: unknown) => {
      assertIpcSender(event, 'wadamesh:webSettingsConnect');
      return connectWadameshWebSettings(rawUrl, rawClientId);
    },
  );
  ipcMain.handle(
    'wadamesh:webSettingsCode',
    async (event, rawUrl: unknown, rawClientId: unknown, rawCode: unknown) => {
      assertIpcSender(event, 'wadamesh:webSettingsCode');
      return submitWadameshWebSettingsCode(rawUrl, rawClientId, rawCode);
    },
  );
  ipcMain.handle(
    'wadamesh:webSettingsRequest',
    async (event, rawUrl: unknown, rawClientId: unknown, request: unknown) => {
      assertIpcSender(event, 'wadamesh:webSettingsRequest');
      return handleWebSettingsRequest(rawUrl, rawClientId, request);
    },
  );
}

/** Close any open WADAMESH settings WebSocket (used on data reset and app quit). */
export function closeWadameshWebSettingsSession(): void {
  if (activeConnection) {
    closeConnection(activeConnection);
    activeConnection = null;
  }
}

/** @internal test hook */
export function resetWadameshWebSettingsForTests(): void {
  closeWadameshWebSettingsSession();
}
