import type { BrowserWindow } from 'electron';
import { app } from 'electron';
import fs from 'fs';
import path from 'path';

import { formatBuildInfoLogFragment } from '../shared/buildInfo';
import {
  type ConnectionDebugCaptureStatus,
  isConnectionDebugCaptureActive,
  isConnectionLogLine,
} from '../shared/connectionDebugCapture';
import type { LogEntry } from '../shared/electron-api.types';
import { formatLogFileTimestamp } from '../shared/formatLogTimestamp';
import { resolveLogProtocolFromChannel } from '../shared/logProtocolChannelResolve';
import { redactMeshcoreCliSecretsInText } from '../shared/meshcoreCliSecrets';
import { isMeshProtocol, type MeshProtocol } from '../shared/meshProtocol';
import { getLogLineInterest } from './logLineInterest';
import { resolveOsReleaseTag } from './osReleaseTag';
import {
  sanitizeForConsoleEcho,
  sanitizeForLogSink,
  sanitizeLogMessage,
  sanitizeLogPayloadForDisk,
} from './sanitize-log-message';

export { sanitizeLogMessage };

/** Compact OS/runtime fields for startup and per-device connection lines (main process). */
export function formatRuntimeLogTag(): string {
  const appVersion =
    typeof app !== 'undefined' && typeof app.getVersion === 'function'
      ? app.getVersion()
      : 'unknown';
  const packaged =
    typeof app !== 'undefined' && typeof app.isPackaged === 'boolean' ? app.isPackaged : false;
  return `platform=${process.platform} arch=${process.arch} os=${resolveOsReleaseTag()} electron=${process.versions.electron} node=${process.versions.node} app=${appVersion} packaged=${packaged} ${formatBuildInfoLogFragment()}`;
}

/**
 * One line per device connect: `[Connection] …` plus {@link formatRuntimeLogTag}.
 * Pass only trusted or pre-sanitized fragments in `detail`; the full line is sanitized again in {@link appendLine}.
 * When `protocol` is omitted, ownership is resolved from `stack=` in `detail` (shared if absent).
 */
export function logDeviceConnection(detail: string, protocol?: MeshProtocol): void {
  const message = `[Connection] ${sanitizeLogMessage(detail)} ${formatRuntimeLogTag()}`;
  const resolved = protocol ?? resolveLogProtocolFromChannel({ source: 'main', message });
  appendLine('debug', 'main', message, resolved);
}

const LOG_FILENAME = 'mesh-client.log';
const LOG_BACKUP_FILENAME = 'mesh-client.log.1';
const LOG_MAX_BYTES = 100 * 1024 * 1024; // 100 MB
const MAX_LINE_LENGTH = 8192;
const MAX_IPC_MESSAGE_LENGTH = 4096;
const RECENT_MAX = 1500;
/** Tail cap for the previous-session log read (one launch's evidence, never the whole file). */
const PREVIOUS_SESSION_MAX_BYTES = 512 * 1024;
const LOG_LEVELS: readonly LogLevel[] = ['log', 'info', 'warn', 'error', 'debug'];

/**
 * Strip console %c style directives and their trailing CSS argument strings from messages
 * captured via Electron's console-message event. tslog (used by @meshtastic/core) emits
 * styled logs with %c markers; Chrome appends each CSS argument space-separated at the end
 * of the message string when it is serialized by the console-message event.
 */
function stripConsoleStyles(msg: string): string {
  if (!msg.includes('%c')) return msg;
  // Remove inline %c format specifiers
  const withoutMarkers = msg.replace(/%c/g, '');
  // Strip trailing CSS property declarations appended by Chrome's console-message serialization.
  // tslog uses: font-weight, color, background, padding, border-radius, font-style, text-decoration.
  return withoutMarkers
    .replace(
      /\s+(?:font-weight|font-style|color|background(?:-color)?|padding|border-radius|text-decoration)\s*:.*$/,
      '',
    )
    .trim();
}

const recentEntries: LogEntry[] = [];

export type LogLevel = 'log' | 'info' | 'warn' | 'error' | 'debug';

/** `app_settings` key: `'1'` includes debug/info/log on disk + Log panel; default off. */
export const VERBOSE_LOGGING_SETTING_KEY = 'verboseLogging';

let logFilePath: string | null = null;
let mainWindowRef: BrowserWindow | null = null;
const pendingBuffer: string[] = [];
let appendChain: Promise<void> = Promise.resolve();
/** When false, debug/info/log are not persisted or broadcast (warn/error always are). */
let verboseLoggingEnabled = process.env.MESH_CLIENT_VERBOSE_LOG === '1';

export function isVerboseLoggingEnabled(): boolean {
  return verboseLoggingEnabled;
}

/** Apply verbose gate and notify the renderer Log panel. */
export function setVerboseLoggingEnabled(enabled: boolean): void {
  verboseLoggingEnabled = enabled;
  const win = mainWindowRef;
  if (!win || win.isDestroyed()) return;
  try {
    win.webContents.send('log:verboseChanged', { enabled });
  } catch (e: unknown) {
    console.debug(
      '[main/log-service] catch:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
  }
}

function isVerboseOnlyLevel(level: LogLevel): boolean {
  return level === 'debug' || level === 'info' || level === 'log';
}

/**
 * Connection-only debug capture window (see `src/shared/connectionDebugCapture.ts`). While open,
 * debug/info lines from connection sources are persisted even though `verboseLogging` is off.
 * Auto-reverts when the deadline passes; nothing is changed for other lines.
 */
let connectionDebugCaptureUntilMs = 0;
let connectionDebugCaptureStartedMs = 0;
let connectionDebugLinesCaptured = 0;

/** Opens (or extends) the capture window. Returns the deadline in epoch ms. */
export function startConnectionDebugCapture(durationMs: number, nowMs = Date.now()): number {
  connectionDebugCaptureStartedMs = nowMs;
  connectionDebugCaptureUntilMs = nowMs + durationMs;
  connectionDebugLinesCaptured = 0;
  return connectionDebugCaptureUntilMs;
}

export function getConnectionDebugCaptureStatus(nowMs = Date.now()): ConnectionDebugCaptureStatus {
  const active = isConnectionDebugCaptureActive(connectionDebugCaptureUntilMs, nowMs);
  return {
    active,
    startedAtMs: connectionDebugCaptureStartedMs > 0 ? connectionDebugCaptureStartedMs : null,
    untilMs: connectionDebugCaptureStartedMs > 0 ? connectionDebugCaptureUntilMs : null,
    linesCaptured: connectionDebugLinesCaptured,
  };
}

/** Packaged launch smokes read these from mesh-client.log even when verbose logging is off. */
function isAlwaysPersistedLogMessage(message: string): boolean {
  return message.includes('[Startup] renderer loaded:');
}

function getLogFilePath(): string {
  if (!logFilePath) {
    logFilePath = path.join(app.getPath('userData'), LOG_FILENAME);
  }
  return logFilePath;
}

/**
 * Start a fresh session log. If the previous run left a non-empty `mesh-client.log`,
 * rename it to {@link LOG_BACKUP_FILENAME} first so restart-then-export still keeps
 * the hung/prior session (size rotation alone only kicks in at {@link LOG_MAX_BYTES}).
 * Call from app.whenReady before other heavy init.
 * Env `MESH_CLIENT_VERBOSE_LOG=1` enables debug/info/log persistence for this process.
 */
export function initLogFile(): void {
  if (process.env.MESH_CLIENT_VERBOSE_LOG === '1') {
    verboseLoggingEnabled = true;
  }
  recentEntries.length = 0;
  const p = getLogFilePath();
  const backup = path.join(path.dirname(p), LOG_BACKUP_FILENAME);
  /** When true, prior session bytes remain on `p` after a failed promote+restore — do not wipe. */
  let skipFreshTruncate = false;
  try {
    const stat = fs.statSync(p, { throwIfNoEntry: false });
    if (stat) {
      const { size } = stat;
      if (size > 0) {
        // Rename current → temp first so a failed replace cannot leave us with neither
        // current nor prior backup.
        const staging = `${backup}.staging-${process.pid}-${Date.now()}`;
        fs.renameSync(p, staging);
        try {
          // force:true ignores ENOENT, avoiding an existsSync-then-unlink race.
          fs.rmSync(backup, { force: true });
          fs.renameSync(staging, backup);
        } catch (e) {
          debugLogService('[log-service] initLogFile promote staging backup failed', e);
          try {
            if (!fs.existsSync(p) && fs.existsSync(staging)) {
              fs.renameSync(staging, p);
              skipFreshTruncate = true;
            }
          } catch (restoreErr) {
            debugLogService('[log-service] initLogFile restore staging failed', restoreErr);
          }
        }
      }
    }
  } catch (e) {
    debugLogService('[log-service] initLogFile preserve previous session failed', e);
  }
  if (!skipFreshTruncate) {
    try {
      fs.writeFileSync(p, '', { encoding: 'utf8' });
    } catch (e) {
      debugLogService('[log-service] initLogFile truncate failed', e);
    }
  } else {
    console.debug(
      '[log-service] initLogFile skipped truncate; prior session log restored on current path',
    );
  }
  flushPendingBuffer();
}

function flushPendingBuffer(): void {
  if (pendingBuffer.length === 0) return;
  const lines = pendingBuffer.splice(0, pendingBuffer.length);
  const p = getLogFilePath();
  appendChain = appendChain.then(() =>
    fs.promises
      .appendFile(p, sanitizeLogPayloadForDisk(lines.join('')), 'utf8') // codeql[js/http-to-file-access] -- skip; sanitizeLogPayloadForDisk
      .catch((e: unknown) => {
        debugLogService('[log-service] flushPendingBuffer appendFile failed', e);
      }),
  );
}

/** Await pending log writes before process exit. Failure point: disk I/O; fallback: best-effort drain. */
export async function flushLogBeforeQuit(): Promise<void> {
  flushPendingBuffer();
  await appendChain;
}

function formatLine(
  ts: number,
  level: LogLevel,
  source: string,
  message: string,
  protocol?: MeshProtocol,
): string {
  const safe = message.length > MAX_LINE_LENGTH ? message.slice(0, MAX_LINE_LENGTH) + '…' : message;
  const protoSeg = protocol ? ` [proto=${protocol}]` : '';
  return `${formatLogFileTimestamp(ts)} [${level}] [${source}]${protoSeg} ${safe}\n`;
}

/**
 * Append a line to the log file and broadcast to renderer.
 * All levels are recorded; UI filters by level.
 */
function pushRecent(
  ts: number,
  level: LogLevel,
  source: string,
  message: string,
  protocol?: MeshProtocol,
): void {
  let msg = message;
  if (msg.length > MAX_IPC_MESSAGE_LENGTH) {
    msg = msg.slice(0, MAX_IPC_MESSAGE_LENGTH) + '…';
  }
  recentEntries.push({
    ts,
    level,
    source,
    message: msg,
    ...(protocol ? { protocol } : {}),
  });
  if (recentEntries.length > RECENT_MAX) {
    recentEntries.splice(0, recentEntries.length - RECENT_MAX);
  }
}

/**
 * Return buffered lines for UI replay (subscriber missed fire-and-forget sends).
 */
export function getRecentLines(): LogEntry[] {
  return recentEntries.slice();
}

/** Parse one on-disk log line produced by {@link formatLine}; malformed lines return null. */
export function parseLogFileLine(line: string): LogEntry | null {
  const firstSpace = line.indexOf(' ');
  if (firstSpace <= 0) return null;
  const tsToken = line.slice(0, firstSpace);
  if (tsToken.length !== 23 || tsToken[10] !== 'T') return null;
  const ts = Date.parse(tsToken);
  if (!Number.isFinite(ts)) return null;
  let pos = firstSpace + 1;
  if (line[pos] !== '[') return null;
  const levelEnd = line.indexOf(']', pos + 1);
  if (levelEnd < 0) return null;
  const level = line.slice(pos + 1, levelEnd) as LogLevel;
  if (!LOG_LEVELS.includes(level)) return null;
  pos = levelEnd + 1;
  if (line[pos] !== ' ') return null;
  pos += 1;
  if (line[pos] !== '[') return null;
  const sourceClose = line.indexOf(']', pos + 1);
  if (sourceClose < 0) return null;
  const source = sanitizeLogMessage(line.slice(pos + 1, sourceClose));
  pos = sourceClose + 1;
  let protocol: MeshProtocol | undefined;
  if (line.startsWith(' [proto=', pos)) {
    const protoStart = pos + ' [proto='.length;
    const protoClose = line.indexOf(']', protoStart);
    if (protoClose < 0) return null;
    const rawProtocol = line.slice(protoStart, protoClose);
    if (isMeshProtocol(rawProtocol)) protocol = rawProtocol;
    pos = protoClose + 1;
  }
  if (line[pos] !== ' ') return null;
  const rawMessage = line.slice(pos + 1);
  let message = sanitizeLogMessage(redactMeshcoreCliSecretsInText(rawMessage));
  if (message.length > MAX_IPC_MESSAGE_LENGTH) {
    message = message.slice(0, MAX_IPC_MESSAGE_LENGTH) + '…';
  }
  return { ts, level, source, message, ...(protocol ? { protocol } : {}) };
}

/**
 * Read a bounded tail of the previous launch's log (`mesh-client.log.1`) as parsed entries.
 * Used by the troubleshooter summary so evidence from a failed launch survives restart; raw
 * debug/info lines are not included beyond the analyzed tail cap, and secrets are redacted.
 */
export async function getPreviousSessionLines(): Promise<LogEntry[]> {
  const dir = path.dirname(getLogFilePath());
  const backupPath = path.join(dir, LOG_BACKUP_FILENAME);
  let handle: fs.promises.FileHandle | null = null;
  try {
    handle = await fs.promises.open(
      backupPath,
      fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0),
    );
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size === 0) return [];
    const readSize = Math.min(stat.size, PREVIOUS_SESSION_MAX_BYTES);
    const offset = stat.size - readSize;
    const buf = Buffer.alloc(readSize);
    const { bytesRead } = await handle.read(buf, 0, readSize, offset);
    let text = buf.subarray(0, bytesRead).toString('utf8');
    if (offset > 0) {
      const firstNewline = text.indexOf('\n');
      text = firstNewline >= 0 ? text.slice(firstNewline + 1) : '';
    }
    const lines = text.split(/\r?\n/);
    const parsed: LogEntry[] = [];
    for (const line of lines) {
      if (!line) continue;
      const entry = parseLogFileLine(line);
      if (entry) parsed.push(entry);
    }
    return parsed.length > RECENT_MAX ? parsed.slice(-RECENT_MAX) : parsed;
  } catch (e: unknown) {
    if ((e as NodeJS.ErrnoException | null)?.code !== 'ENOENT') {
      debugLogService('[log-service] getPreviousSessionLines failed', e);
    }
    return [];
  } finally {
    if (handle) await handle.close().catch(() => undefined);
  }
}

/** Re-entrancy guard preventing recursive appendLine calls from internal rotation/error paths. */
let internalLogInProgress = false;

/**
 * Append one log line to the on-disk log and to the renderer. Every message is passed through
 * {@link sanitizeLogMessage} first so renderer IPC, stdout/stderr hooks, and main console
 * all persist single-line, control-char-free entries (GitHub/CodeQL untrusted-to-file guidance).
 * Debug/info/log are dropped when verbose logging is off (warn/error always persist).
 */
export function appendLine(
  level: LogLevel,
  source: string,
  message: string,
  protocol?: MeshProtocol,
): void {
  if (internalLogInProgress) return;
  const ts = Date.now();
  // Decide on the raw text before sanitizing, so dropped debug/info lines cost nothing extra.
  let inConnectionCapture = false;
  if (isVerboseOnlyLevel(level) && !verboseLoggingEnabled) {
    inConnectionCapture =
      isConnectionDebugCaptureActive(connectionDebugCaptureUntilMs, ts) &&
      isConnectionLogLine(source, message);
    if (!inConnectionCapture && !isAlwaysPersistedLogMessage(message)) return;
  }
  if (inConnectionCapture) connectionDebugLinesCaptured += 1;
  message = sanitizeLogMessage(message);
  // Source is embedded in the log line; sanitize so the whole line is control-char-free.
  source = sanitizeLogMessage(source);
  const resolved = protocol ?? resolveLogProtocolFromChannel({ source, message });
  pushRecent(ts, level, source, message, resolved);
  const line = formatLine(ts, level, source, message, resolved);

  if (!logFilePath) {
    pendingBuffer.push(line);
    if (pendingBuffer.length > RECENT_MAX) {
      pendingBuffer.splice(0, pendingBuffer.length - RECENT_MAX);
    }
    broadcastLine(ts, level, source, message, resolved);
    return;
  }

  appendChain = appendChain
    .then(() => rotateLogIfNeeded())
    .then(
      () => fs.promises.appendFile(getLogFilePath(), sanitizeLogPayloadForDisk(line), 'utf8'), // codeql[js/http-to-file-access] -- skip; sanitizeLogPayloadForDisk
    )
    .catch((e: unknown) => {
      internalLogInProgress = true;
      try {
        debugLogService('[log-service] appendFile failed, retry appendFileSync', e);
        try {
          fs.appendFileSync(getLogFilePath(), sanitizeLogPayloadForDisk(line), {
            // codeql[js/http-to-file-access] -- skip; sanitizeLogPayloadForDisk
            encoding: 'utf8',
          });
        } catch (e2) {
          debugLogService('[log-service] appendFileSync retry failed', e2);
        }
      } finally {
        internalLogInProgress = false;
      }
    });

  broadcastLine(ts, level, source, message, resolved);
}

async function rotateLogIfNeeded(): Promise<void> {
  const p = getLogFilePath();
  try {
    const stat = await fs.promises.stat(p);
    if (stat.size >= LOG_MAX_BYTES) {
      const backup = path.join(path.dirname(p), LOG_BACKUP_FILENAME);
      await fs.promises.rename(p, backup);
    }
  } catch (e: unknown) {
    if ((e as NodeJS.ErrnoException | null)?.code !== 'ENOENT') {
      debugLogService('[log-service] rotateLogIfNeeded failed', e);
    }
  }
}

function shouldBroadcastLogLineToRenderer(level: LogLevel): boolean {
  if (getLogLineInterest() <= 0) return false;
  if (isVerboseOnlyLevel(level) && !verboseLoggingEnabled) return false;
  return true;
}

function broadcastLine(
  ts: number,
  level: LogLevel,
  source: string,
  message: string,
  protocol?: MeshProtocol,
): void {
  if (!shouldBroadcastLogLineToRenderer(level)) return;
  const win = mainWindowRef;
  if (!win || win.isDestroyed()) return;
  let msg = message;
  if (msg.length > MAX_IPC_MESSAGE_LENGTH) {
    msg = msg.slice(0, MAX_IPC_MESSAGE_LENGTH) + '…';
  }
  try {
    win.webContents.send('log:line', {
      ts,
      level,
      source,
      message: msg,
      ...(protocol ? { protocol } : {}),
    });
  } catch (e) {
    debugLogService('[log-service] broadcastLine send failed', e);
  }
}

export function setMainWindow(win: BrowserWindow | null): void {
  mainWindowRef = win;
}

export function getLogPath(): string {
  return getLogFilePath();
}

export async function exportLogTo(destPath: string): Promise<void> {
  const job = appendChain.then(async () => {
    const src = getLogFilePath();
    try {
      await fs.promises.copyFile(src, destPath);
    } catch (e: unknown) {
      if ((e as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
        await fs.promises.writeFile(destPath, '', { encoding: 'utf8', mode: 0o600 });
        return;
      }
      throw e;
    }
  });
  appendChain = job.catch((e: unknown) => {
    debugLogService('[log-service] exportLogTo failed', e);
  });
  await job;
}

export function clearLogFile(): void {
  recentEntries.length = 0;
  pendingBuffer.length = 0;
  const p = getLogFilePath();
  appendChain = appendChain
    .then(() => {
      try {
        // force:true ignores ENOENT, avoiding an existsSync-then-unlink race.
        fs.rmSync(p, { force: true });
      } catch (e) {
        debugLogService('[log-service] clearLogFile unlink failed', e);
      }
    })
    .catch((e: unknown) => {
      debugLogService('[log-service] clearLogFile chain failed', e);
    });
}

// ─── Console patching (main process) ───────────────────────────────
const original = {
  log: console.log.bind(console),
  info: console.info.bind(console),
  warn: console.warn.bind(console),
  error: console.error.bind(console),
  debug: console.debug.bind(console),
};

/** Single-line debug echo with CodeQL-visible sanitization (js/log-injection). */
function debugLogService(context: string, err: unknown): void {
  const detailRaw = err instanceof Error ? (err.stack ?? err.message) : String(err);
  const detail = sanitizeForLogSink(detailRaw);
  const prev = internalLogInProgress;
  internalLogInProgress = true;
  try {
    original.debug(sanitizeForConsoleEcho(`${context} ${detail}`));
  } finally {
    internalLogInProgress = prev;
  }
}

function stringifyArg(a: unknown): string {
  let piece: string;
  if (a instanceof Error) piece = a.stack ?? a.message;
  else if (typeof a === 'object' && a !== null) {
    try {
      piece = JSON.stringify(a);
    } catch (e) {
      debugLogService('[log-service] stringifyArgs JSON.stringify failed', e);
      piece = '[unserializable]';
    }
  } else {
    piece = String(a);
  }
  return sanitizeForLogSink(piece);
}

const CONSOLE_FORMAT_TOKEN_RE = /%[sdifjoOc%]/g;

/**
 * Expand one console format token the way Node's `util.format` does, using the same
 * stringification as plain arguments. `%c` (CSS) consumes its argument and prints nothing.
 */
function formatConsoleToken(token: string, value: unknown): string {
  switch (token) {
    case '%d':
      if (typeof value === 'bigint') return `${value}n`;
      // Number(symbol) throws; util.format prints NaN.
      if (typeof value === 'symbol') return 'NaN';
      return String(Number(value));
    case '%i':
      return typeof value === 'bigint' ? `${value}n` : String(parseInt(String(value), 10));
    case '%f':
      return String(parseFloat(String(value)));
    case '%c':
      return '';
    default:
      return stringifyArg(value);
  }
}

/**
 * Join console arguments for the disk log / Log panel. When the first argument is a string,
 * `%s` / `%d` / `%i` / `%f` / `%j` / `%o` / `%O` / `%c` / `%%` are expanded from the following
 * arguments (AGENTS.md asks for literal format strings in main); leftovers are appended.
 */
function stringifyArgs(args: unknown[]): string {
  const [first, ...rest] = args;
  // Like util.format: a lone string (no arguments to substitute) is left exactly as written.
  if (typeof first !== 'string' || rest.length === 0 || !first.includes('%')) {
    return args.map(stringifyArg).join(' ');
  }
  let next = 0;
  const formatted = first.replace(CONSOLE_FORMAT_TOKEN_RE, (token) => {
    // `%%` is the only token ending in `%`; it is an escaped percent sign and takes no argument.
    if (token.endsWith('%')) return '%';
    if (next >= rest.length) return token;
    const value = rest[next];
    next += 1;
    return formatConsoleToken(token, value);
  });
  return [sanitizeForLogSink(formatted), ...rest.slice(next).map(stringifyArg)].join(' ');
}

let consolePatched = false;
/** True while patched console.* echoes to the terminal, so the stream hook skips re-capturing. */
let echoingConsole = false;

function echoToOriginal(fn: (msg: string) => void, msg: string): void {
  echoingConsole = true;
  try {
    fn(msg);
  } finally {
    echoingConsole = false;
  }
}

/** Closed stdout/stderr pipe (#1492 AppImage). */
function isStdioEpipe(err: unknown): boolean {
  return err instanceof Error && (err as NodeJS.ErrnoException).code === 'EPIPE';
}

function resolveMainSource(): 'sdk' | 'main' {
  const stack = new Error().stack ?? '';
  return stack.includes('node_modules/@meshtastic') ? 'sdk' : 'main';
}

/** Stamp console lines via tag/message resolution (no broad stack filename map). */
function appendConsoleLine(level: LogLevel, message: string): void {
  const source = resolveMainSource();
  appendLine(level, source, message, resolveLogProtocolFromChannel({ source, message }));
}

/**
 * Route main-process console.* through appendLine and still echo to original console
 * so terminal/devtools behavior is preserved.
 * Disk / UI lines use {@link sanitizeForLogSink}; terminal echo uses {@link sanitizeForConsoleEcho}
 * so CodeQL's newline StringReplaceSanitizer applies at console sinks.
 */
export function patchMainConsole(): void {
  if (consolePatched) return;
  consolePatched = true;

  console.log = (...args: unknown[]) => {
    const joined = stringifyArgs(args);
    const safe = sanitizeForLogSink(joined);
    appendConsoleLine('log', safe);
    echoToOriginal(original.log, sanitizeForConsoleEcho(joined));
  };
  console.info = (...args: unknown[]) => {
    const joined = stringifyArgs(args);
    const safe = sanitizeForLogSink(joined);
    appendConsoleLine('info', safe);
    echoToOriginal(original.info, sanitizeForConsoleEcho(joined));
  };
  console.warn = (...args: unknown[]) => {
    const joined = stringifyArgs(args);
    const safe = sanitizeForLogSink(joined);
    appendConsoleLine('warn', safe);
    const ts = formatLogFileTimestamp(Date.now());
    echoToOriginal(original.warn, sanitizeForConsoleEcho(`[${ts}] ${safe}`));
  };
  console.error = (...args: unknown[]) => {
    const joined = stringifyArgs(args);
    const safe = sanitizeForLogSink(joined);
    appendConsoleLine('error', safe);
    const ts = formatLogFileTimestamp(Date.now());
    echoToOriginal(original.error, sanitizeForConsoleEcho(`[${ts}] ${safe}`));
  };
  console.debug = (...args: unknown[]) => {
    const joined = stringifyArgs(args);
    const safe = sanitizeForLogSink(joined);
    appendConsoleLine('debug', safe);
  };

  // Capture process.stdout/stderr text writes (some deps log without console.*)
  const patchStream = (stream: NodeJS.WriteStream, level: LogLevel, source: string) => {
    const origWrite = stream.write.bind(stream);
    stream.write = function (this: NodeJS.WriteStream, ...args: unknown[]): boolean {
      try {
        const chunk = args[0];
        if (!echoingConsole && typeof chunk === 'string') {
          const trimmed = chunk.replace(/\r?\n$/, '');
          if (trimmed) appendLine(level, source, sanitizeLogMessage(trimmed));
        }
      } catch (e) {
        debugLogService('[log-service] patchStream write hook', e);
      }
      try {
        return origWrite.apply(this, args as Parameters<typeof origWrite>);
      } catch (e) {
        if (isStdioEpipe(e)) return false;
        throw e;
      }
    };
    // Electron 45.3.x / Node 24.22.x: no default stdio 'error' listeners, so any
    // 'error' (EPIPE or otherwise) with zero listeners → uncaughtException.
    // A no-op listener suppresses that; disk logging remains the source of truth.
    stream.on('error', (err) => {
      if (isStdioEpipe(err)) return;
      debugLogService(`[log-service] ${source} stream error`, err);
    });
  };
  patchStream(process.stdout, 'log', 'stdout');
  patchStream(process.stderr, 'warn', 'stderr');
}

/**
 * Failure-context markers used by Foreign LoRa detection (see
 * `src/renderer/lib/foreignLoraDetection.ts`). A TRACE line containing any of these
 * is preserved so overheard decode-failure frames still reach the renderer.
 */
const SDK_FAILURE_CONTEXT_REGEX =
  /packet.?dropped|crc.?err|crc.?fail|crc.?bad|bad.?crc|decode.?fail|decode.?error|corrupt.?packet|bad.?packet|invalid.?packet|preamble|rx.?error|lora.?err/i;

/**
 * True for high-volume `@meshtastic/core` console noise with no triage value:
 * routine `TRACE [iMeshDevice]` chatter, periodic `DEBUG [iMeshDevice] Ping`
 * heartbeats, DEBUG encrypted-packet ignores (other channel / PKI we cannot
 * decrypt; no RSSI/SNR/hex for Foreign LoRa), and the per-node INFO
 * `Received Node Info packet for node:` burst (one line per NodeDB entry on every
 * configure). Other INFO/WARN/ERROR and decode-failure TRACE lines are kept.
 */
export function isDroppableMeshtasticSdkLogLine(message: string): boolean {
  if (/\bDEBUG \[iMeshDevice\] Ping\b/.test(message)) return true;
  if (/\bINFO \[iMeshDevice\].*Received Node Info packet for node:/.test(message)) return true;
  if (
    /\bDEBUG \[iMeshDevice\]/.test(message) &&
    /encrypted data packet/i.test(message) &&
    /ignor/i.test(message)
  ) {
    return true;
  }
  if (/\bTRACE \[iMeshDevice\]/.test(message) && !SDK_FAILURE_CONTEXT_REGEX.test(message)) {
    return true;
  }
  return false;
}

/**
 * Chromium ResizeObserver loop warnings — harmless, logged as error by the renderer.
 * Keep real application errors.
 */
export function isDroppableRendererConsoleNoise(message: string): boolean {
  let text = message.trim();
  const violationPrefix = '[violation] ';
  if (text.toLowerCase().startsWith(violationPrefix)) {
    text = text.slice(violationPrefix.length).trim();
  }
  const body = (text.endsWith('.') ? text.slice(0, -1) : text).toLowerCase();
  return (
    body === 'resizeobserver loop completed with undelivered notifications' ||
    body === 'resizeobserver loop limit exceeded'
  );
}

/**
 * Renderer console-message (Electron 40+): single event object with message, level, lineNumber, sourceId.
 * level is 'info' | 'warning' | 'error' | 'debug'.
 */
export function forwardRendererConsoleMessage(details: {
  message: string;
  level: 'info' | 'warning' | 'error' | 'debug';
  lineNumber: number;
  sourceId: string;
}): void {
  const levelMap: Record<string, LogLevel> = {
    info: 'log',
    warning: 'warn',
    error: 'error',
    debug: 'debug',
  };
  const mapped: LogLevel = levelMap[details.level] ?? 'log';
  const line = details.lineNumber;
  const src = details.sourceId
    ? sanitizeLogMessage(`renderer:${path.basename(details.sourceId)}:${line}`)
    : 'renderer';
  const msg = sanitizeLogMessage(stripConsoleStyles(details.message));
  if (isDroppableMeshtasticSdkLogLine(msg)) return;
  if (isDroppableRendererConsoleNoise(msg)) return;
  appendLine(mapped, src, msg, resolveLogProtocolFromChannel({ source: src, message: msg }));
}
