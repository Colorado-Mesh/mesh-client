import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { strToU8, zipSync } from 'fflate';

import { buildInfoForManifest } from '../shared/buildInfo';
import type { LogEntry } from '../shared/electron-api.types';
import { formatLogFileTimestamp } from '../shared/formatLogTimestamp';
import { joinUnderRoot } from '../shared/pathUnderRoot';
import { redactCredentialsInText, redactSensitiveForReport } from './crash-report-redaction';
import type {
  CrashContext,
  CrashDumpMetadata,
  CrashErrorCauseInfo,
  CrashErrorInfo,
  CrashReportBundleInputs,
  CrashReportBundleResult,
  CrashReportUrlOptions,
  CrashRuntimeFacts,
  CrashRuntimeSnapshot,
} from './crash-report-types';
import { sanitizeLogMessage } from './sanitize-log-message';

/**
 * Public-safe crash bundle zip builder and GitHub issue formatter.
 *
 * Built as sibling `crash-report-bundle.js` so fflate zipSync, log-tail merging,
 * native crash dump metadata scanning, and Markdown/JSON report serialization stay
 * outside the measured main `index.js` bundle budget.
 *
 * Strictly pure Node (no Electron / singleton DB / singleton log-service imports):
 * callers pass live runtime state via {@link CrashReportBundleInputs}.
 */

const REPO_OWNER = 'Colorado-Mesh';
const REPO_NAME = 'mesh-client';
const ISSUE_TEMPLATE = 'crash_report.md';

export const CRASH_REPORTS_DIR_NAME = 'crash-reports';
export const CRASH_BUNDLE_PREFIX = 'mesh-client-crash-report-';
export const MAX_CRASH_BUNDLE_LOG_BYTES = 2 * 1024 * 1024;
export const MAX_RETAINED_CRASH_BUNDLES = 10;

const LOG_BACKUP_FILENAME = 'mesh-client.log.1';
const MAX_URL_LENGTH = 2000;
const MAX_TITLE_MESSAGE_LENGTH = 80;
/** Max error message chars shown in the crash notice dialog detail. */
const MAX_DETAIL_MESSAGE_LENGTH = 500;
const MAX_ERROR_CAUSE_DEPTH = 5;
const MAX_CRASH_DUMPS_LISTED = 10;
const MAX_MARKDOWN_LOG_LINES = 100;
const MAX_URL_LOG_LINES = 12;
const MAX_URL_LOG_LINE_CHARS = 180;
const MAX_MARKDOWN_LOG_LINE_CHARS = 500;
const CRASH_DUMP_SUBDIRS = ['completed', 'pending', 'new'] as const;

const CRASH_BUNDLE_ALLOWLIST = new Set([
  'crash-report.json',
  'crash-report.md',
  'mesh-client.log',
  LOG_BACKUP_FILENAME,
  'manifest.json',
  'README.txt',
]);

function getPlatformLabel(platform: NodeJS.Platform): string {
  const labels: Record<string, string> = {
    darwin: 'macOS',
    linux: 'Linux',
    win32: 'Windows',
  };
  return labels[platform] ?? platform;
}

function formatMegabytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return 'n/a';
  return `${Math.round(bytes / (1024 * 1024))} MB`;
}

function redactAndSanitizeLine(text: string): string {
  return redactSensitiveForReport(sanitizeLogMessage(text));
}

/** One record per line: use for log text. For stacks use {@link redactStack}. */
function redactMultilinePreservingNewlines(text: string): string {
  return text
    .split(/\r?\n/)
    .map((line) => redactAndSanitizeLine(line))
    .join('\n');
}

/** Redact credentials that wrap onto the next line first, then redact line by line. */
function redactStack(stack: string): string {
  return redactMultilinePreservingNewlines(redactCredentialsInText(stack));
}

function formatBuildSummary(runtime: CrashRuntimeSnapshot): string {
  const { buildInfo } = runtime;
  const parts: string[] = [buildInfo.buildChannel];
  if (buildInfo.tag) parts.push(buildInfo.tag);
  if (buildInfo.runNumber !== undefined) parts.push(`run #${buildInfo.runNumber}`);
  if (buildInfo.sha) parts.push(buildInfo.sha.slice(0, 8));
  return `${runtime.appVersion} (${parts.join(', ')})`;
}

function formatCrashDetailsLine(details: CrashContext['details']): string | null {
  if (!details) return null;
  const parts: string[] = [];
  for (const [key, value] of Object.entries(details)) {
    if (value === undefined || value === null) continue;
    parts.push(`${sanitizeLogMessage(key)}=${redactAndSanitizeLine(String(value))}`);
  }
  return parts.length > 0 ? parts.join(', ') : null;
}

/** `process.memoryUsage()` throws when the process has run out of file descriptors. */
function readProcessMemory(): CrashRuntimeSnapshot['processMemory'] {
  try {
    const { rss, heapTotal, heapUsed, external, arrayBuffers } = process.memoryUsage();
    return { rss, heapTotal, heapUsed, external, arrayBuffers };
  } catch (e: unknown) {
    console.debug(
      '[main/crash-report-bundle] process.memoryUsage:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
    return null;
  }
}

function formatProcessMemory(memory: CrashRuntimeSnapshot['processMemory']): string {
  if (!memory) return 'process memory unavailable';
  return `RSS ${formatMegabytes(memory.rss)}, heap ${formatMegabytes(memory.heapUsed)}`;
}

/** Complete the runtime snapshot with what plain Node can read. */
export function collectRuntimeSnapshot(facts: CrashRuntimeFacts): CrashRuntimeSnapshot {
  const { electron, chrome, node, v8 } = process.versions;
  let cpuCount = 0;
  try {
    cpuCount = os.cpus().length;
  } catch (e: unknown) {
    console.debug(
      '[main/crash-report-bundle] os.cpus:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
  }
  return {
    ...facts,
    platform: process.platform,
    arch: process.arch,
    flatpakId: process.env.FLATPAK_ID || null,
    versions: { electron, chrome, node, v8 },
    uptimeSec: Math.floor(process.uptime()),
    processMemory: readProcessMemory(),
    systemMemory: { totalBytes: os.totalmem(), freeBytes: os.freemem() },
    cpuCount,
  };
}

/** Detail text of the first crash dialog. Names the folder in case the file manager does not open. */
export function describeCrashNotice(ctx: CrashContext, userDataDir: string | null): string {
  const message = ctx.error instanceof Error ? ctx.error.message : ctx.error;
  return [
    `Source: ${sanitizeLogMessage(ctx.source)}`,
    '',
    redactAndSanitizeLine(message).slice(0, MAX_DETAIL_MESSAGE_LENGTH),
    '',
    'Report on GitHub opens a pre-filled issue and saves a redacted crash log bundle',
    '(opened in your file manager) so you can drag and drop it onto the issue.',
    'Save Crash Logs… saves the redacted bundle locally without opening GitHub.',
    ...(userDataDir
      ? ['', `Bundles are saved in: ${joinUnderRoot(userDataDir, CRASH_REPORTS_DIR_NAME)}`]
      : []),
  ].join('\n');
}

/** Exactly what the report and zip will include, for the consent dialog. */
export function describeReportContents(ctx: CrashContext, runtime: CrashRuntimeSnapshot): string {
  const packaged = runtime.packaged ? 'yes' : 'no (dev)';
  return [
    'Reporting opens your web browser on a new GitHub issue and saves a local',
    'public-safe crash bundle zip (opened in your file manager for drag-and-drop):',
    '',
    `• Crash source: ${sanitizeLogMessage(ctx.source)}`,
    `• Operating system: ${getPlatformLabel(runtime.platform)} ${runtime.osObservation.tag} (${runtime.arch})`,
    `• App version: ${runtime.appVersion} (${runtime.buildInfo.buildChannel}, packaged: ${packaged})`,
    '• Runtime & memory summary (Electron/Node versions, uptime, memory, liveness)',
    '• Redacted error message, stack trace, and recent log excerpt',
    '• Local crash bundle zip with redacted logs (mesh-client.log, mesh-client.log.1)',
    '  and structured crash diagnostics',
    '',
    'No database (mesh-client.db), saved passwords, mnemonics, MECP audit logs,',
    'or raw memory minidumps are included. Home-directory paths, embedded URL',
    'credentials, long identity/key hashes, MeshCore/MeshCom CLI secrets, and',
    'obvious secrets are redacted.',
    '',
    'Opening the page sends the pre-filled text to GitHub, even if you do not submit',
    'the issue. The zip stays on this computer until you attach it.',
  ].join('\n');
}

/** Extract sanitized & redacted error fields including optional code and recursive `cause` chain. */
export function extractErrorInfo(ctx: CrashContext): CrashErrorInfo {
  const raw = ctx.error;
  const syntheticStack = ctx.omitSyntheticStack === true;
  if (!(raw instanceof Error)) {
    return {
      name: 'StringError',
      message: redactAndSanitizeLine(raw),
      stack: null,
      syntheticStack,
      causes: [],
    };
  }

  const errnoErr = raw as NodeJS.ErrnoException & { cause?: unknown };
  const errnoCode = (raw as { code?: unknown }).code;
  const info: CrashErrorInfo = {
    name: sanitizeLogMessage(raw.name || 'Error'),
    message: redactAndSanitizeLine(raw.message || String(raw)),
    stack: raw.stack ? redactStack(raw.stack) : null,
    syntheticStack,
    causes: [],
  };
  if (typeof errnoCode === 'string') {
    info.code = sanitizeLogMessage(errnoCode);
  } else if (typeof errnoCode === 'number' && Number.isFinite(errnoCode)) {
    info.code = errnoCode;
  }
  if (typeof errnoErr.errno === 'number' && Number.isFinite(errnoErr.errno)) {
    info.errno = errnoErr.errno;
  }
  if (typeof errnoErr.syscall === 'string' && errnoErr.syscall.length > 0) {
    info.syscall = sanitizeLogMessage(errnoErr.syscall);
  }

  const seen = new WeakSet<object>([raw]);
  let current: unknown = errnoErr.cause;
  while (current !== undefined && current !== null && info.causes.length < MAX_ERROR_CAUSE_DEPTH) {
    if (typeof current === 'object') {
      if (seen.has(current)) break;
      seen.add(current);
    }
    if (current instanceof Error) {
      const causeErrno = current as NodeJS.ErrnoException & { cause?: unknown };
      const causeCode = (current as { code?: unknown }).code;
      const entry: CrashErrorCauseInfo = {
        name: sanitizeLogMessage(current.name || 'Error'),
        message: redactAndSanitizeLine(current.message || String(current)),
      };
      if (typeof causeCode === 'string') {
        entry.code = sanitizeLogMessage(causeCode);
      } else if (typeof causeCode === 'number' && Number.isFinite(causeCode)) {
        entry.code = causeCode;
      }
      if (current.stack) {
        entry.stack = redactStack(current.stack);
      }
      info.causes.push(entry);
      current = causeErrno.cause;
    } else {
      let detail: string;
      if (typeof current === 'string') {
        detail = current;
      } else if (
        typeof current === 'number' ||
        typeof current === 'boolean' ||
        typeof current === 'bigint'
      ) {
        detail = String(current);
      } else {
        try {
          detail = JSON.stringify(current) ?? '[unknown]';
        } catch (e: unknown) {
          console.debug(
            '[main/crash-report-bundle] extractErrorInfo cause stringify:',
            sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
          );
          detail = '[unserializable]';
        }
      }
      info.causes.push({
        name: typeof current,
        message: redactAndSanitizeLine(detail),
      });
      break;
    }
  }

  return info;
}

/**
 * Synchronously read the last `maxBytes` of a log file using one file descriptor
 * (avoids TOCTOU stat-then-open races). Drops a partial first line on truncation so
 * redaction always sees complete lines.
 */
export function readFileTailSyncOrEmpty(filePath: string, maxBytes: number): Buffer {
  let fd: number | null = null;
  try {
    fd = fs.openSync(filePath, 'r');
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.size === 0) return Buffer.alloc(0);
    if (st.size <= maxBytes) {
      const buf = Buffer.alloc(st.size);
      let totalRead = 0;
      while (totalRead < st.size) {
        const n = fs.readSync(fd, buf, totalRead, st.size - totalRead, totalRead);
        if (n <= 0) break;
        totalRead += n;
      }
      return buf.subarray(0, totalRead);
    }
    const windowStart = st.size - maxBytes;
    const buf = Buffer.alloc(maxBytes);
    let totalRead = 0;
    while (totalRead < maxBytes) {
      const n = fs.readSync(fd, buf, totalRead, maxBytes - totalRead, windowStart + totalRead);
      if (n <= 0) break;
      totalRead += n;
    }
    const slice = buf.subarray(0, totalRead);
    let beginsAtLineBoundary = windowStart === 0;
    if (windowStart > 0) {
      const prev = Buffer.alloc(1);
      const prevRead = fs.readSync(fd, prev, 0, 1, windowStart - 1);
      beginsAtLineBoundary = prevRead === 1 && prev[0] === 0x0a;
    }
    if (beginsAtLineBoundary) return slice;
    const nl = slice.indexOf(0x0a);
    if (nl < 0) return Buffer.alloc(0);
    return slice.subarray(nl + 1);
  } catch (e: unknown) {
    console.debug(
      '[main/crash-report-bundle] readFileTailSyncOrEmpty:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
    return Buffer.alloc(0);
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch (e: unknown) {
        console.debug(
          '[main/crash-report-bundle] readFileTailSyncOrEmpty closeSync:',
          sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
        );
      }
    }
  }
}

function formatRecentLogEntries(entries: readonly LogEntry[]): string {
  if (entries.length === 0) return '';
  return entries
    .map((entry) => {
      const protoSeg = entry.protocol ? ` [proto=${entry.protocol}]` : '';
      return `${formatLogFileTimestamp(entry.ts)} [${entry.level}] [${entry.source}]${protoSeg} ${entry.message}\n`;
    })
    .join('');
}

function capUtf8TailByLine(text: string, maxBytes: number): string {
  const buf = Buffer.from(text, 'utf8');
  if (buf.length <= maxBytes) return text;
  const start = buf.length - maxBytes;
  const beginsAtLineBoundary = start > 0 && buf[start - 1] === 0x0a;
  const slice = buf.subarray(start);
  if (beginsAtLineBoundary) return slice.toString('utf8');
  const nl = slice.indexOf(0x0a);
  if (nl < 0) return '';
  return slice.subarray(nl + 1).toString('utf8');
}

function logLineTimestamp(line: string): string {
  return /^\d{4}-\d{2}-\d{2}T[\d:.]+/.exec(line)?.[0] ?? '';
}

/**
 * Merge the on-disk `mesh-client.log` tail with the lines `log-service` could not confirm as
 * written. Lines that did reach disk are not repeated. Queued lines go last: they are the newest,
 * whatever the clock did. A failed line can be old, so it goes in by timestamp instead of
 * landing after the crash.
 */
export function mergeDiskAndUnflushedLog(
  diskText: string,
  unflushedLines: readonly string[],
  maxBytes: number = MAX_CRASH_BUNDLE_LOG_BYTES,
  failedLines: readonly string[] = [],
): string {
  if (unflushedLines.length === 0 && failedLines.length === 0) {
    return capUtf8TailByLine(diskText, maxBytes);
  }
  const diskLines = diskText.split('\n');
  if (diskLines.at(-1) === '') diskLines.pop();

  // Count copies rather than using a Set, so a repeated line is only skipped as often as it is on disk.
  const copiesOnDisk = new Map<string, number>();
  for (const line of diskLines) {
    copiesOnDisk.set(line, (copiesOnDisk.get(line) ?? 0) + 1);
  }
  const notOnDisk = (raw: string): string[] => {
    const line = raw.trimEnd();
    const copies = copiesOnDisk.get(line) ?? 0;
    if (copies === 0) return [line];
    copiesOnDisk.set(line, copies - 1);
    return [];
  };
  const failed = failedLines.flatMap(notOnDisk);
  const queued = unflushedLines.flatMap(notOnDisk);

  // Place failed lines from the newest back; disk lines keep their order.
  const newestFirst: string[] = [];
  for (const line of failed.reverse()) {
    const ts = logLineTimestamp(line);
    while (ts !== '' && logLineTimestamp(diskLines.at(-1) ?? '') > ts) {
      newestFirst.push(diskLines.pop() ?? '');
    }
    newestFirst.push(line);
  }
  const merged = [...diskLines, ...newestFirst.reverse(), ...queued];
  return capUtf8TailByLine(`${merged.join('\n')}\n`, maxBytes);
}

/** Count records by the level in their header (`<timestamp> [level] …`), not by message text. */
function countLogLevels(text: string): Record<'error' | 'warn' | 'info' | 'debug', number> {
  const counts = { error: 0, warn: 0, info: 0, debug: 0 };
  for (const match of text.matchAll(/^\S+ \[(error|warn|info|debug)\] /gm)) {
    counts[match[1] as keyof typeof counts] += 1;
  }
  return counts;
}

function compactLogLineForExcerpt(
  line: string,
  maxChars: number,
  compactTimestamp: boolean,
): string {
  let out = line.trim();
  if (compactTimestamp && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(out)) {
    // `2026-12-08T22:09:14.123Z [...]` → `22:09:14.123Z [...]`
    out = out.slice(11);
  }
  if (out.length > maxChars) {
    return `${out.slice(0, Math.max(1, maxChars - 1))}…`;
  }
  return out;
}

/**
 * Extract the tail of redacted log lines for inline inclusion in Markdown / GitHub URLs.
 */
export function extractRecentLogExcerpt(
  redactedLogText: string,
  maxLines: number = MAX_URL_LOG_LINES,
  maxLineChars: number = MAX_URL_LOG_LINE_CHARS,
  compactTimestamp = true,
): string[] {
  if (!redactedLogText || maxLines <= 0) return [];
  const nonEmpty = redactedLogText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (nonEmpty.length === 0) return [];
  return nonEmpty
    .slice(-maxLines)
    .map((line) => compactLogLineForExcerpt(line, maxLineChars, compactTimestamp));
}

/**
 * Scan `app.getPath('crashDumps')` for recent native minidump metadata ONLY.
 * Never reads or bundles `.dmp` bytes (raw process memory can contain secrets).
 */
export function listRecentCrashDumpsSync(crashDumpsDir: string | null): CrashDumpMetadata[] {
  if (!crashDumpsDir) return [];
  const found: (CrashDumpMetadata & { mtimeMs: number })[] = [];

  const scanDir = (dirPath: string, prefix: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dirPath, { withFileTypes: true });
    } catch (e: unknown) {
      console.debug(
        '[main/crash-report-bundle] listRecentCrashDumpsSync readdirSync:',
        sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );
      return;
    }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.dmp')) continue;
      try {
        const full = joinUnderRoot(dirPath, entry.name);
        const st = fs.statSync(full);
        if (!st.isFile()) continue;
        const safeName = redactAndSanitizeLine(prefix ? `${prefix}/${entry.name}` : entry.name);
        found.push({
          name: safeName,
          bytes: st.size,
          mtimeIso: new Date(st.mtimeMs).toISOString(),
          mtimeMs: st.mtimeMs,
        });
      } catch (e: unknown) {
        console.debug(
          '[main/crash-report-bundle] listRecentCrashDumpsSync statSync:',
          sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
        );
      }
    }
  };

  scanDir(crashDumpsDir, '');
  for (const sub of CRASH_DUMP_SUBDIRS) {
    try {
      const subPath = joinUnderRoot(crashDumpsDir, sub);
      if (fs.existsSync(subPath)) {
        scanDir(subPath, sub);
      }
    } catch (e: unknown) {
      console.debug(
        '[main/crash-report-bundle] listRecentCrashDumpsSync subdir:',
        sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );
    }
  }

  found.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return found.slice(0, MAX_CRASH_DUMPS_LISTED).map(({ name, bytes, mtimeIso }) => ({
    name,
    bytes,
    mtimeIso,
  }));
}

function assertCrashBundleAllowlist(entryNames: readonly string[]): void {
  for (const name of entryNames) {
    if (!CRASH_BUNDLE_ALLOWLIST.has(name)) {
      throw new Error(`Crash bundle contains non-public entry: ${name}`);
    }
  }
}

function buildCrashBundleReadme(
  runtime: CrashRuntimeSnapshot,
  fileName: string,
  hasBackupLog: boolean,
  dumpCount: number,
): string {
  const stamped = buildInfoForManifest(runtime.buildInfo);
  const runUrl =
    stamped.buildInfo && typeof stamped.buildInfo.runUrl === 'string'
      ? stamped.buildInfo.runUrl
      : undefined;
  const channelLine = runUrl
    ? `Build channel: ${stamped.buildChannel} — CI run: ${runUrl}`
    : `Build channel: ${stamped.buildChannel}`;

  const backupLine = hasBackupLog
    ? '  mesh-client.log.1   — Prior session / size-rotated log (redacted, tail-capped)\n'
    : '';
  const dumpNote =
    dumpCount > 0
      ? `\nNative crash dumps detected (${dumpCount}): only filenames/timestamps/sizes are listed in\ncrash-report.json. Raw .dmp files are NOT included because process memory may contain secrets.\n`
      : '';

  return `mesh-client crash report bundle (${fileName})

This zip is public-safe and designed to be dragged and dropped onto a GitHub crash issue.

${channelLine}

Contents:
  crash-report.md     — Complete untruncated crash summary, stack trace, and recent log excerpt
  crash-report.json   — Structured crash, runtime, memory, liveness, and logging diagnostics
  mesh-client.log     — Current session application log (redacted, tail-capped)
${backupLine}  manifest.json       — App version, buildChannel, and platform metadata
  README.txt          — This file

Redactions applied:
  Home-directory paths, embedded URL credentials, Authorization headers, key/value and
  JSON secrets, TAK account names, MeshCore/MeshCom CLI secrets, and long (32+ char) hex hashes are redacted.
${dumpNote}
Not included:
  mesh-client.db, saved passwords/mnemonics, Reticulum config/stack state, MECP audit logs,
  and raw native .dmp minidumps are NEVER included in this zip.
  Do not attach "Export for Developer" or mesh-client.db to a public GitHub issue.
`;
}

function buildFullCrashMarkdown(opts: {
  capturedAtIso: string;
  ctx: CrashContext;
  errorInfo: CrashErrorInfo;
  runtime: CrashRuntimeSnapshot;
  recentLogLines: readonly string[];
  nativeCrashDumps: readonly CrashDumpMetadata[];
  verboseLogging: boolean;
}): string {
  const {
    capturedAtIso,
    ctx,
    errorInfo,
    runtime,
    recentLogLines,
    nativeCrashDumps,
    verboseLogging,
  } = opts;
  const platform = getPlatformLabel(runtime.platform);
  const packaged = runtime.packaged ? 'yes' : 'no (dev)';
  const detailsLine = formatCrashDetailsLine(ctx.details);
  const lines: string[] = [
    `**Crash source:** \`${sanitizeLogMessage(ctx.source)}\``,
    `**Captured at:** ${capturedAtIso}`,
    '',
    '**Desktop & Runtime:**',
    `- OS: ${platform} ${runtime.osObservation.tag} (${runtime.arch})`,
    `- App version: ${formatBuildSummary(runtime)}`,
    `- Packaged: ${packaged}${runtime.flatpakId ? ` (Flatpak: ${sanitizeLogMessage(runtime.flatpakId)})` : ''}`,
    `- Electron / Chromium / Node: ${runtime.versions.electron ?? 'n/a'} / ${runtime.versions.chrome ?? 'n/a'} / ${runtime.versions.node ?? 'n/a'}`,
    `- Process: uptime ${runtime.uptimeSec}s, ${formatProcessMemory(runtime.processMemory)}${runtime.processMemory ? ` / ${formatMegabytes(runtime.processMemory.heapTotal)}` : ''}`,
    `- System memory: ${formatMegabytes(runtime.systemMemory.freeBytes)} free / ${formatMegabytes(runtime.systemMemory.totalBytes)} total (${runtime.cpuCount} CPUs)`,
    `- Verbose logging: ${verboseLogging ? 'enabled' : 'off (warn/error only)'}`,
  ];

  if (runtime.mainLiveness) {
    const hbAge =
      runtime.mainLiveness.lastRendererHeartbeatAgeMs === null
        ? 'none'
        : `${runtime.mainLiveness.lastRendererHeartbeatAgeMs}ms ago`;
    lines.push(
      `- Main liveness: last renderer heartbeat ${hbAge}, unresponsive seen: ${runtime.mainLiveness.rendererUnresponsiveSeen ? 'yes' : 'no'}`,
    );
  }
  if (detailsLine) {
    lines.push(`- Crash details: ${detailsLine}`);
  }
  if (runtime.buildInfo.runUrl) {
    lines.push(`- CI run: ${runtime.buildInfo.runUrl}`);
  }

  lines.push('', '**Error message:**', '```');
  const codeSuffix = errorInfo.code !== undefined ? ` (code=${errorInfo.code})` : '';
  lines.push(escapeTripleBackticks(`${errorInfo.name}: ${errorInfo.message}${codeSuffix}`));
  for (const cause of errorInfo.causes) {
    const causeCode = cause.code !== undefined ? ` (code=${cause.code})` : '';
    lines.push(escapeTripleBackticks(`Caused by ${cause.name}: ${cause.message}${causeCode}`));
  }
  lines.push('```');

  lines.push('', '**Stack trace:**', '```');
  if (errorInfo.stack && !errorInfo.syntheticStack) {
    lines.push(escapeTripleBackticks(errorInfo.stack));
  } else if (errorInfo.syntheticStack) {
    lines.push(
      '(synthetic handler error — no renderer/native JS stack available; see recent logs)',
    );
  } else {
    lines.push('(no stack trace)');
  }
  lines.push('```');

  if (nativeCrashDumps.length > 0) {
    lines.push('', '**Native crash dumps (metadata only — files remain local):**');
    for (const dump of nativeCrashDumps) {
      lines.push(`- \`${dump.name}\` (${dump.bytes} bytes, ${dump.mtimeIso})`);
    }
  }

  if (recentLogLines.length > 0) {
    lines.push('', `**Recent redacted logs (last ${recentLogLines.length} lines):**`, '```');
    lines.push(...recentLogLines.map(escapeTripleBackticks));
    lines.push('```');
  } else {
    lines.push('', '**Recent redacted logs:**', '_(no log lines captured yet)_');
  }

  lines.push('');
  return lines.join('\n');
}

function buildCrashBundleFilename(now: Date, dir: string): string {
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  const base = `${CRASH_BUNDLE_PREFIX}${stamp}.zip`;
  const candidate = joinUnderRoot(dir, base);
  if (!fs.existsSync(candidate)) {
    return base;
  }
  const suffix = crypto.randomBytes(3).toString('hex');
  return `${CRASH_BUNDLE_PREFIX}${stamp}-${suffix}.zip`;
}

function writeAtomicSync(destPath: string, data: Uint8Array, platform: NodeJS.Platform): void {
  const tmpPath = `${destPath}.tmp-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
  try {
    // Inside the try: a full disk can leave a partial temp file behind.
    fs.writeFileSync(tmpPath, data, { mode: 0o600 });
    // OS-specific: win32 renameSync does not overwrite an existing target.
    if (platform === 'win32' && fs.existsSync(destPath)) {
      fs.rmSync(destPath, { force: true });
    }
    fs.renameSync(tmpPath, destPath);
  } catch (err) {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch (cleanupErr: unknown) {
      console.debug(
        '[main/crash-report-bundle] writeAtomicSync cleanup:',
        sanitizeLogMessage(cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr)),
      );
    }
    throw err;
  }
}

/** Keep `savedName` plus the newest others, up to {@link MAX_RETAINED_CRASH_BUNDLES} in all. */
function pruneOldCrashBundlesSync(dir: string, savedName: string): void {
  // The new bundle holds its own slot: after a clock change, older ones can look newer than it.
  const keepCount = MAX_RETAINED_CRASH_BUNDLES - 1;
  try {
    const entries = fs
      .readdirSync(dir, { withFileTypes: true })
      .filter(
        (e) =>
          e.isFile() &&
          e.name !== savedName &&
          e.name.startsWith(CRASH_BUNDLE_PREFIX) &&
          e.name.endsWith('.zip'),
      )
      .map((e) => {
        const full = joinUnderRoot(dir, e.name);
        let mtimeMs = 0;
        try {
          mtimeMs = fs.statSync(full).mtimeMs;
        } catch (statErr: unknown) {
          console.debug(
            '[main/crash-report-bundle] pruneOldCrashBundlesSync statSync:',
            sanitizeLogMessage(statErr instanceof Error ? statErr.message : String(statErr)),
          );
        }
        return { name: e.name, full, mtimeMs };
      });
    if (entries.length <= keepCount) return;
    entries.sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name));
    for (const stale of entries.slice(keepCount)) {
      try {
        fs.rmSync(stale.full, { force: true });
      } catch (rmErr: unknown) {
        console.debug(
          '[main/crash-report-bundle] pruneOldCrashBundlesSync rmSync:',
          sanitizeLogMessage(rmErr instanceof Error ? rmErr.message : String(rmErr)),
        );
      }
    }
  } catch (e: unknown) {
    console.debug(
      '[main/crash-report-bundle] pruneOldCrashBundlesSync:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
  }
}

/**
 * Synchronously read, redact, and package crash diagnostics + session logs into a
 * public-safe zip under `<userData>/crash-reports/`.
 */
export function createCrashReportBundleSync(
  inputs: CrashReportBundleInputs,
): CrashReportBundleResult {
  const now = inputs.capturedAt ?? new Date();
  const capturedAtIso = now.toISOString();
  const errorInfo = extractErrorInfo(inputs.ctx);

  const rawDiskLog = inputs.logPath
    ? readFileTailSyncOrEmpty(inputs.logPath, MAX_CRASH_BUNDLE_LOG_BYTES).toString('utf8')
    : '';
  let mergedCurrentLog = mergeDiskAndUnflushedLog(
    rawDiskLog,
    inputs.unflushedLogLines,
    MAX_CRASH_BUNDLE_LOG_BYTES,
    inputs.failedLogLines,
  );
  if (mergedCurrentLog.length === 0 && inputs.recentLogEntries.length > 0) {
    mergedCurrentLog = capUtf8TailByLine(
      formatRecentLogEntries(inputs.recentLogEntries),
      MAX_CRASH_BUNDLE_LOG_BYTES,
    );
  }
  const redactedCurrentLog =
    mergedCurrentLog.length > 0 ? redactMultilinePreservingNewlines(mergedCurrentLog) : '';

  let redactedBackupLog = '';
  let hasBackupLog = false;
  if (inputs.logPath) {
    const logDir = path.dirname(inputs.logPath);
    const backupPath = joinUnderRoot(logDir, LOG_BACKUP_FILENAME);
    if (fs.existsSync(backupPath)) {
      const rawBackup = readFileTailSyncOrEmpty(backupPath, MAX_CRASH_BUNDLE_LOG_BYTES).toString(
        'utf8',
      );
      if (rawBackup.length > 0) {
        redactedBackupLog = redactMultilinePreservingNewlines(rawBackup);
        hasBackupLog = true;
      }
    }
  }

  const levelCounts = countLogLevels(redactedCurrentLog);
  const backupLevelCounts = countLogLevels(redactedBackupLog);
  const logTailDebugInfoLines =
    levelCounts.debug + levelCounts.info + backupLevelCounts.debug + backupLevelCounts.info;
  const nativeCrashDumps = listRecentCrashDumpsSync(inputs.crashDumpsDir);

  const crashDir = joinUnderRoot(inputs.userDataDir, CRASH_REPORTS_DIR_NAME);
  fs.mkdirSync(crashDir, { recursive: true, mode: 0o700 });
  const fileName = buildCrashBundleFilename(now, crashDir);
  const zipPath = joinUnderRoot(crashDir, fileName);

  const stamped = buildInfoForManifest(inputs.runtime.buildInfo);
  const manifest: Record<string, unknown> = {
    kind: 'mesh-client-crash-report',
    bundleVersion: 1,
    crashSource: sanitizeLogMessage(inputs.ctx.source),
    appVersion: inputs.runtime.appVersion,
    buildChannel: stamped.buildChannel,
    platform: inputs.runtime.platform,
    arch: inputs.runtime.arch,
    os: inputs.runtime.osObservation.tag,
    packaged: inputs.runtime.packaged,
    capturedAt: capturedAtIso,
    connectionDebugCapture: inputs.connectionDebugCapture,
    verboseLogging: inputs.verboseLogging,
    logTailDebugInfoLines,
  };
  if (inputs.runtime.osObservation.ubr != null) {
    manifest.osUpdateRevision = inputs.runtime.osObservation.ubr;
  }
  if (stamped.buildInfo) {
    manifest.buildInfo = stamped.buildInfo;
  }
  if (inputs.runtime.flatpakId) {
    manifest.flatpakId = inputs.runtime.flatpakId;
  }

  const markdownLogLines = extractRecentLogExcerpt(
    redactedCurrentLog,
    MAX_MARKDOWN_LOG_LINES,
    MAX_MARKDOWN_LOG_LINE_CHARS,
    false,
  );
  const urlLogLines = extractRecentLogExcerpt(
    redactedCurrentLog,
    MAX_URL_LOG_LINES,
    MAX_URL_LOG_LINE_CHARS,
    true,
  );

  const crashReportJson: Record<string, unknown> = {
    schemaVersion: 1,
    capturedAt: capturedAtIso,
    source: sanitizeLogMessage(inputs.ctx.source),
    ...(inputs.ctx.details ? { details: sanitizeDetailsRecord(inputs.ctx.details) } : {}),
    error: errorInfo,
    runtime: {
      appVersion: inputs.runtime.appVersion,
      buildChannel: stamped.buildChannel,
      ...(stamped.buildInfo ? { buildInfo: stamped.buildInfo } : {}),
      packaged: inputs.runtime.packaged,
      platform: inputs.runtime.platform,
      arch: inputs.runtime.arch,
      os: inputs.runtime.osObservation.tag,
      osUpdateRevision: inputs.runtime.osObservation.ubr,
      flatpakId: inputs.runtime.flatpakId,
      versions: inputs.runtime.versions,
      uptimeSec: inputs.runtime.uptimeSec,
      processMemory: inputs.runtime.processMemory,
      systemMemory: inputs.runtime.systemMemory,
      cpuCount: inputs.runtime.cpuCount,
    },
    mainLiveness: inputs.runtime.mainLiveness,
    rendererMemoryDurable: inputs.runtime.rendererMemoryDurable,
    logging: {
      verboseLogging: inputs.verboseLogging,
      connectionDebugCapture: inputs.connectionDebugCapture,
      currentLogBytes: Buffer.byteLength(redactedCurrentLog, 'utf8'),
      backupLogBytes: Buffer.byteLength(redactedBackupLog, 'utf8'),
      logTailDebugInfoLines,
      recentErrorCount: levelCounts.error,
      recentWarnCount: levelCounts.warn,
    },
    nativeCrashDumps,
  };

  const crashReportMd = buildFullCrashMarkdown({
    capturedAtIso,
    ctx: inputs.ctx,
    errorInfo,
    runtime: inputs.runtime,
    recentLogLines: markdownLogLines,
    nativeCrashDumps,
    verboseLogging: inputs.verboseLogging,
  });

  const entries: Record<string, Uint8Array> = {
    'crash-report.json': strToU8(JSON.stringify(crashReportJson, null, 2) + '\n'),
    'crash-report.md': strToU8(crashReportMd),
    'mesh-client.log': strToU8(redactedCurrentLog),
    'manifest.json': strToU8(JSON.stringify(manifest, null, 2) + '\n'),
    'README.txt': strToU8(
      buildCrashBundleReadme(inputs.runtime, fileName, hasBackupLog, nativeCrashDumps.length),
    ),
  };
  if (hasBackupLog) {
    entries[LOG_BACKUP_FILENAME] = strToU8(redactedBackupLog);
  }

  assertCrashBundleAllowlist(Object.keys(entries));
  const zipped = zipSync(entries, { level: 6 });
  writeAtomicSync(zipPath, zipped, inputs.runtime.platform);
  pruneOldCrashBundlesSync(crashDir, fileName);

  return {
    zipPath,
    fileName,
    recentLogLines: urlLogLines,
    currentLogBytes: Buffer.byteLength(redactedCurrentLog, 'utf8'),
    backupLogBytes: Buffer.byteLength(redactedBackupLog, 'utf8'),
    hasBackupLog,
  };
}

function sanitizeDetailsRecord(
  details: NonNullable<CrashContext['details']>,
): Record<string, string | number | boolean | null> {
  const out: Record<string, string | number | boolean | null> = {};
  for (const [key, value] of Object.entries(details)) {
    if (value === undefined) continue;
    const safeKey = sanitizeLogMessage(key);
    out[safeKey] = typeof value === 'string' ? redactAndSanitizeLine(value) : value;
  }
  return out;
}

/**
 * Fallback helper to extract compact recent redacted log lines from in-memory log buffers
 * when writing a crash zip was skipped or failed (e.g. direct `buildCrashReportUrl` calls).
 */
export function extractRecentLogLinesFromMemory(
  unflushedLogLines: readonly string[],
  recentLogEntries: readonly LogEntry[],
  logPath?: string,
  failedLogLines: readonly string[] = [],
): string[] {
  const rawDisk = logPath ? readFileTailSyncOrEmpty(logPath, 64 * 1024).toString('utf8') : '';
  let merged = mergeDiskAndUnflushedLog(rawDisk, unflushedLogLines, 64 * 1024, failedLogLines);
  if (merged.length === 0 && recentLogEntries.length > 0) {
    merged = formatRecentLogEntries(recentLogEntries.slice(-MAX_URL_LOG_LINES));
  }
  if (merged.length === 0) return [];
  const redacted = redactMultilinePreservingNewlines(merged);
  return extractRecentLogExcerpt(redacted, MAX_URL_LOG_LINES, MAX_URL_LOG_LINE_CHARS, true);
}

function formatErrorForTitle(ctx: CrashContext, errorInfo: CrashErrorInfo): string {
  const cleaned = errorInfo.message.replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE_MESSAGE_LENGTH);
  return `[Crash] ${cleaned || sanitizeLogMessage(ctx.source).slice(0, MAX_TITLE_MESSAGE_LENGTH)}`;
}

function escapeTripleBackticks(text: string): string {
  return text.replace(/`{3,}/g, (run) => run.split('').join(' '));
}

function trimFromTailByChars(
  lines: readonly string[],
  maxChars: number,
): { text: string; trimmed: boolean } {
  if (maxChars <= 0 || lines.length === 0) return { text: '', trimmed: lines.length > 0 };
  const picked: string[] = [];
  let total = 0;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i] ?? '';
    const needed = line.length + (picked.length > 0 ? 1 : 0);
    if (total + needed > maxChars) {
      if (picked.length === 0) {
        // Fit at least the last line truncated.
        const room = Math.max(12, maxChars - 1);
        picked.push(`${line.slice(0, room)}…`);
      }
      return { text: picked.reverse().join('\n'), trimmed: true };
    }
    picked.push(line);
    total += needed;
  }
  return { text: picked.reverse().join('\n'), trimmed: false };
}

function buildBodyWithBudgets(opts: {
  ctx: CrashContext;
  errorInfo: CrashErrorInfo;
  runtime: CrashRuntimeSnapshot;
  recentLogLines: readonly string[];
  bundleFileName: string | null;
  maxMessageChars: number;
  maxStackChars: number;
  maxLogChars: number;
  compactHeader: boolean;
}): string {
  const {
    ctx,
    errorInfo,
    runtime,
    recentLogLines,
    bundleFileName,
    maxMessageChars,
    maxStackChars,
    maxLogChars,
    compactHeader,
  } = opts;

  const platform = getPlatformLabel(runtime.platform);
  const packaged = runtime.packaged ? 'yes' : 'no (dev)';
  const detailsLine = formatCrashDetailsLine(ctx.details);

  const desktopLines: string[] = [
    `- OS: ${platform} ${runtime.osObservation.tag} (${runtime.arch})`,
    `- App: ${formatBuildSummary(runtime)} (packaged: ${packaged}${runtime.flatpakId ? ', Flatpak' : ''})`,
  ];
  if (!compactHeader) {
    if (runtime.versions.electron || runtime.versions.node) {
      desktopLines.push(
        `- Runtime: Electron ${runtime.versions.electron ?? 'n/a'} / Node ${runtime.versions.node ?? 'n/a'}`,
      );
    }
    const procParts = [`uptime ${runtime.uptimeSec}s`, formatProcessMemory(runtime.processMemory)];
    if (runtime.mainLiveness) {
      if (runtime.mainLiveness.lastRendererHeartbeatAgeMs !== null) {
        procParts.push(`hb ${runtime.mainLiveness.lastRendererHeartbeatAgeMs}ms`);
      }
      if (runtime.mainLiveness.rendererUnresponsiveSeen) {
        procParts.push('unresponsive');
      }
    }
    desktopLines.push(`- Process: ${procParts.join(', ')}`);
  }
  if (detailsLine) {
    desktopLines.push(`- Details: ${detailsLine}`);
  }

  // Format error message + causes within budget.
  const codeSuffix = errorInfo.code !== undefined ? ` (code=${errorInfo.code})` : '';
  const causeLines = errorInfo.causes.map((c) => {
    const cCode = c.code !== undefined ? ` (code=${c.code})` : '';
    return `Caused by ${c.name}: ${c.message}${cCode}`;
  });
  const rawMessageBlock = [errorInfo.message + codeSuffix, ...causeLines].join('\n');
  const messageTruncated = rawMessageBlock.length > maxMessageChars;
  const messageBlock = escapeTripleBackticks(
    messageTruncated
      ? `${rawMessageBlock.slice(0, Math.max(20, maxMessageChars - 15))}… (truncated)`
      : rawMessageBlock,
  );

  const sections: string[] = [
    `**Crash source:** \`${sanitizeLogMessage(ctx.source)}\``,
    '',
    '**Desktop:**',
    ...desktopLines,
    '',
    '**Error message:**',
    '```',
    messageBlock,
    '```',
  ];

  // Stack trace: omit synthetic listener stacks (e.g. render-process-gone) so recent logs get the budget.
  if (!errorInfo.syntheticStack) {
    const rawStack = errorInfo.stack ?? '(no stack trace)';
    if (maxStackChars > 0) {
      const stackTruncated = rawStack.length > maxStackChars;
      const stackBlock = escapeTripleBackticks(
        stackTruncated
          ? `${rawStack.slice(0, Math.max(20, maxStackChars - 17))}\n... (truncated)`
          : rawStack,
      );
      sections.push('', '**Stack trace:**', '```', stackBlock, '```');
    } else if (errorInfo.stack) {
      sections.push('', '**Stack trace:** _(truncated — see crash bundle)_');
    }
  }

  // Recent redacted log excerpt.
  if (recentLogLines.length > 0 && maxLogChars > 0) {
    const { text, trimmed } = trimFromTailByChars(recentLogLines, maxLogChars);
    if (text.length > 0) {
      const safeText = escapeTripleBackticks(text);
      const logContent = trimmed ? `... (older lines in crash bundle)\n${safeText}` : safeText;
      sections.push('', '**Recent logs:**', '```', logContent, '```');
    }
  }

  const bundleText = bundleFileName
    ? `Drag and drop \`${bundleFileName}\` here (saved in the app's \`crash-reports\` folder, which should be open in your file manager — contains full redacted logs & diagnostics).`
    : 'Attach the zip from **App → Support / Bug reports → Export for GitHub** if the app is still responsive.';

  sections.push(
    '',
    '---',
    '',
    '**Crash bundle:**',
    bundleText,
    '',
    '**Steps to reproduce:**',
    '1. ',
  );

  return sections.join('\n');
}

/**
 * Build a GitHub new-issue URL pre-filled with rich crash context and recent redacted logs.
 * Always stays within {@link MAX_URL_LENGTH} (Windows-safe under Electron's 2081-char cap)
 * using section-aware budgets so Markdown code fences stay balanced and bundle attachment
 * instructions are preserved.
 */
export function buildCrashReportUrlFromPrepared(opts: CrashReportUrlOptions): string {
  const errorInfo = extractErrorInfo(opts.ctx);
  const title = formatErrorForTitle(opts.ctx, errorInfo);
  const recentLogLines = opts.recentLogLines ?? [];
  const bundleFileName = opts.bundleFileName ?? null;

  const baseUrl = `https://github.com/${REPO_OWNER}/${REPO_NAME}/issues/new`;
  const encodeUrl = (body: string): string => {
    const params = new URLSearchParams({ template: ISSUE_TEMPLATE, title, body });
    return `${baseUrl}?${params.toString()}`;
  };

  // Progressive section-aware budgets: keep both top stack frames and recent logs when room
  // allows, and give extra log budget when synthetic handler stacks are omitted.
  const noStack = errorInfo.syntheticStack || errorInfo.stack === null;
  const budgetSteps: {
    maxMessageChars: number;
    maxStackChars: number;
    maxLogChars: number;
    compactHeader: boolean;
  }[] = [
    {
      maxMessageChars: 380,
      maxStackChars: 480,
      maxLogChars: noStack ? 900 : 480,
      compactHeader: false,
    },
    {
      maxMessageChars: 320,
      maxStackChars: 360,
      maxLogChars: noStack ? 650 : 360,
      compactHeader: false,
    },
    {
      maxMessageChars: 280,
      maxStackChars: 260,
      maxLogChars: noStack ? 420 : 240,
      compactHeader: false,
    },
    {
      maxMessageChars: 240,
      maxStackChars: 180,
      maxLogChars: noStack ? 260 : 160,
      compactHeader: true,
    },
    { maxMessageChars: 220, maxStackChars: 200, maxLogChars: 0, compactHeader: true },
    { maxMessageChars: 150, maxStackChars: 0, maxLogChars: 0, compactHeader: true },
    { maxMessageChars: 80, maxStackChars: 0, maxLogChars: 0, compactHeader: true },
  ];

  let body = '';
  for (const step of budgetSteps) {
    body = buildBodyWithBudgets({
      ctx: opts.ctx,
      errorInfo,
      runtime: opts.runtime,
      recentLogLines,
      bundleFileName,
      ...step,
    });
    const url = encodeUrl(body);
    if (url.length <= MAX_URL_LENGTH) {
      return url;
    }
  }

  // Absolute fallback (e.g. non-ASCII text, which grows up to 9x when URL-encoded): cut the body
  // but always keep the zip filename, and close a code fence the cut left open.
  const notice = bundleFileName
    ? `\n\n_(truncated)_\n\n**Crash bundle:** drag and drop \`${bundleFileName}\` here for full details.`
    : '\n\n_(truncated — attach crash bundle zip for full details)_';
  const encodeCut = (keep: number): string => {
    const head = body.slice(0, keep);
    const openFence = (head.match(/^```$/gm) ?? []).length % 2 === 1;
    return encodeUrl(`${head}${openFence ? '\n```' : ''}${notice}`);
  };
  let keep = Math.min(body.length, MAX_URL_LENGTH);
  let url = encodeCut(keep);
  while (url.length > MAX_URL_LENGTH && keep > 0) {
    keep = Math.max(0, keep - 40);
    url = encodeCut(keep);
  }

  return url;
}
