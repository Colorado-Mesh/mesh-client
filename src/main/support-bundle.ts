import { randomUUID } from 'node:crypto';

import { app } from 'electron';
import { strToU8 } from 'fflate';
import fs from 'fs';
import path from 'path';

import { buildInfoForManifest, getBuildInfo } from '../shared/buildInfo';
import { redactMeshcomSecretsInText } from '../shared/meshcomCommandSecrets';
import {
  redactMeshcoreCliSecretsInJsonText,
  redactMeshcoreCliSecretsInText,
} from '../shared/meshcoreCliSecrets';
import { joinUnderRoot } from '../shared/pathUnderRoot';
import type { SupportBundleMode } from '../shared/support-bundle.types';
import { exportDatabase } from './database';
import {
  flushLogBeforeQuit,
  getConnectionDebugCaptureStatus,
  getLogPath,
  isVerboseLoggingEnabled,
} from './log-service';
import { resolveOsReleaseObservation } from './osReleaseTag';
import { readUtf8FileBounded } from './reticulum-config-read';
import { sanitizeLogMessage } from './sanitize-log-message';
import { zipEntriesToBuffer } from './zip-async';

export type { SupportBundleMode };

const MAX_DEBUG_SNAPSHOT_JSON_BYTES = 5 * 1024 * 1024;
/** Tail-cap for current + rotated logs in support zips (verbose sessions can be huge). */
const MAX_SUPPORT_BUNDLE_LOG_BYTES = 2 * 1024 * 1024;
const LOG_BACKUP_FILENAME = 'mesh-client.log.1';
const RETICULUM_CONFIG_REL = path.join('config', 'config');
const RETICULUM_STACK_REL = path.join('storage', 'mesh_client_stack.json');
const GITHUB_SUPPORT_BUNDLE_ALLOWLIST = new Set([
  'debug-snapshot.json',
  'mesh-client.log',
  LOG_BACKUP_FILENAME,
  'manifest.json',
  'README.txt',
]);

export interface ReticulumDeveloperArtifacts {
  config?: Buffer;
  stackJson?: Buffer;
}

/** Strip identity mnemonic from stack JSON before developer bundle export (defense in depth). */
export function redactMnemonicFromStackJson(raw: string): string {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const identity = parsed.identity;
    if (identity && typeof identity === 'object' && !Array.isArray(identity)) {
      const identityObj = identity as Record<string, unknown>;
      if ('mnemonic' in identityObj) {
        delete identityObj.mnemonic;
      }
    }
    return JSON.stringify(parsed, null, 2);
  } catch (e: unknown) {
    console.debug(
      '[main/support-bundle] catch:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );

    return JSON.stringify({ error: 'stack_json_redaction_failed' });
  }
}

function reticulumUserDataDir(): string {
  return path.join(app.getPath('userData'), 'reticulum');
}

/** Read bounded Reticulum sidecar files for developer-only support bundles. */
export function readReticulumDeveloperArtifacts(): ReticulumDeveloperArtifacts {
  const root = reticulumUserDataDir();
  const artifacts: ReticulumDeveloperArtifacts = {};

  const configPath = path.join(root, RETICULUM_CONFIG_REL);
  if (fs.existsSync(configPath)) {
    try {
      artifacts.config = Buffer.from(readUtf8FileBounded(configPath), 'utf8');
    } catch (e) {
      const detail = e instanceof Error ? e.message : String(e);
      console.debug(`[support-bundle] skip rnsd config: ${sanitizeLogMessage(detail)}`);
    }
  }

  const stackPath = path.join(root, RETICULUM_STACK_REL);
  if (fs.existsSync(stackPath)) {
    try {
      const redacted = redactMnemonicFromStackJson(readUtf8FileBounded(stackPath));
      artifacts.stackJson = Buffer.from(redacted, 'utf8');
    } catch (e) {
      const detail = e instanceof Error ? e.message : String(e);
      console.debug(`[support-bundle] skip stack state: ${sanitizeLogMessage(detail)}`);
    }
  }

  return artifacts;
}

export function validateDebugSnapshotJson(debugSnapshotJson: string): Record<string, unknown> {
  if (debugSnapshotJson.length > MAX_DEBUG_SNAPSHOT_JSON_BYTES) {
    throw new Error('debug snapshot JSON too large');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(debugSnapshotJson);
  } catch {
    throw new Error('debug snapshot JSON is not valid JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('debug snapshot JSON must be an object');
  }
  return parsed as Record<string, unknown>;
}

/** Counts debug and info lines (`[debug]` / `[info]`) in a log tail, for the export manifest. */
export function countDebugInfoLogLines(log: Buffer): number {
  let count = 0;
  for (const line of log.toString('utf8').split('\n')) {
    if (line.includes(' [debug] ') || line.includes(' [info] ')) count += 1;
  }
  return count;
}

function buildManifest(
  mode: SupportBundleMode,
  logTailDebugInfoLines: number,
): Record<string, unknown> {
  const kind = mode === 'github' ? 'mesh-client-github-report' : 'mesh-client-developer-bundle';
  const stamped = buildInfoForManifest(getBuildInfo());
  const osObservation = resolveOsReleaseObservation();
  const manifest: Record<string, unknown> = {
    kind,
    bundleVersion: 1,
    appVersion:
      typeof app !== 'undefined' && typeof app.getVersion === 'function'
        ? app.getVersion()
        : 'unknown',
    buildChannel: stamped.buildChannel,
    platform: process.platform,
    arch: process.arch,
    os: osObservation.tag,
    packaged:
      typeof app !== 'undefined' && typeof app.isPackaged === 'boolean' ? app.isPackaged : false,
    capturedAt: new Date().toISOString(),
  };
  if (osObservation.ubr != null) {
    manifest.osUpdateRevision = osObservation.ubr;
  }
  if (stamped.buildInfo) {
    manifest.buildInfo = stamped.buildInfo;
  }
  const flatpakId = process.env.FLATPAK_ID;
  if (typeof flatpakId === 'string' && flatpakId.length > 0) {
    manifest.flatpakId = flatpakId;
  }
  // Export-time check: did the user capture connection debug before reproducing? Triage reads
  // this to decide whether the log has debug lines for the connection problem.
  manifest.connectionDebugCapture = getConnectionDebugCaptureStatus();
  manifest.verboseLogging = isVerboseLoggingEnabled();
  manifest.logTailDebugInfoLines = logTailDebugInfoLines;
  return manifest;
}

function buildChannelReadmeLine(): string {
  const stamped = buildInfoForManifest(getBuildInfo());
  const runUrl =
    stamped.buildInfo && typeof stamped.buildInfo.runUrl === 'string'
      ? stamped.buildInfo.runUrl
      : undefined;
  if (runUrl) {
    return `Build channel: ${stamped.buildChannel} — CI run: ${runUrl}`;
  }
  return `Build channel: ${stamped.buildChannel}`;
}

function buildReadme(mode: SupportBundleMode): string {
  if (mode === 'github') {
    return `mesh-client support bundle (GitHub report)

This zip is safe to attach to public GitHub issues.

${buildChannelReadmeLine()}

Contents:
  debug-snapshot.json  — UI/session state (Meshtastic, MeshCore, MeshCom, Reticulum)
  mesh-client.log      — Application log (current session)
  mesh-client.log.1    — Prior session log (preserved on restart) or size-rotated backup
  manifest.json        — App version, buildChannel, and platform metadata
  README.txt           — This file

Reticulum sidecar health, interface audit, and identity hashes are in debug-snapshot.json
when the stack was running at export time. [ReticulumSidecar] / MeshCom tags appear in logs.

For deeper triage that requires your local database or rnsd config, a maintainer may ask you to
export "Export for Developer" separately and share it via a private channel only.
`;
  }

  return `mesh-client support bundle (Developer)

PRIVATE USE ONLY — do not attach this zip or mesh-client.db to public GitHub issues.

The database may contain saved passwords (MeshCore room/repeater credentials, MQTT
settings, and similar secrets). MECP audit logs may contain emergency message text,
sender and channel identifiers, and location details. Share this bundle only with
maintainers via a private channel (email, Discord DM, etc.) when they request it.

${buildChannelReadmeLine()}

Contents:
  debug-snapshot.json           — UI/session state (Meshtastic, MeshCore, MeshCom, Reticulum)
  mesh-client.db                — SQLite database backup (contains secrets)
  reticulum/config              — rnsd interface config (if present)
  reticulum/mesh_client_stack.json — Sidecar stack state, mnemonic redacted (if present)
  reticulum/lxmf-outbound.log   — Filtered LXMF outbound / PN cascade lines from app logs
  mesh-client.log               — Application log (current session)
  mesh-client.log.1             — Prior session log (preserved on restart) or size-rotated backup
  mecp-received.log             — Durable MECP (emergency) received audit log
  mecp-received.log.1           — Size-rotated MECP audit backup (if present)
  manifest.json                 — App version, buildChannel, and platform metadata
  README.txt                    — This file
`;
}

/**
 * Scrub MeshCore CLI secrets (`set wifi.pwd`, `set pin`, `get wifi.pwd` replies, …) and MeshCom
 * sensitive `--` args (`--passwd`, `--setpwd`, …) from a log buffer. The renderer already
 * redacts before logging; this catches older builds' lines. The debug snapshot gets the
 * MeshCore JSON-string variant so it stays valid JSON.
 */
export function redactMeshcoreCliSecretsInLog(log: Buffer): Buffer {
  if (log.length === 0) return log;
  const text = log.toString('utf8');
  const redacted = redactMeshcomSecretsInText(redactMeshcoreCliSecretsInText(text));
  return redacted === text ? log : Buffer.from(redacted, 'utf8');
}

/** Truncate long hex ids in exported log lines (keep triage prefix only). */
function redactLxmfOutboundLogLine(line: string): string {
  return line.replace(/\b([0-9a-fA-F]{16,})\b/g, (hex) => `${hex.slice(0, 8)}…`);
}

/** Extract LXMF outbound / PN cascade diagnostic lines for developer triage. */
export function extractLxmfOutboundLogSlice(...logChunks: Buffer[]): Buffer {
  const patterns = [
    /lxmf-outbound/i,
    /propagation-deposit/i,
    /propagation-retrieve/i,
    /propagation-sync/i,
    /propagation establish/i,
    /PROPAGATION_PATH_UNKNOWN/i,
    /LXMF advancing PN cascade/i,
    /LXMF outbound delivery failed/i,
    /outbound Direct Completes/i,
    /LXMF delivery Failed/i,
    /LXMF delivery Rejected/i,
    /Direct path failover/i,
    /PN cascade/i,
    /DeliverPropagated/i,
    // PN island diagnosis: actual deposit PN hash vs preferred, and sync target counts.
    /deposit[_ ]?pn/i,
    /preferred[_ ]?pn/i,
    /sync[_ ]?target/i,
    /pn[_ ]?island/i,
    /HaveAll|empty[_ ]?offer/i,
  ];
  const lines: string[] = [];
  for (const chunk of logChunks) {
    if (!chunk.length) continue;
    const text = chunk.toString('utf8');
    for (const line of text.split(/\r?\n/)) {
      if (patterns.some((re) => re.test(line))) {
        lines.push(redactLxmfOutboundLogLine(line));
      }
    }
  }
  // Cap slice so huge logs cannot bloat the zip.
  const capped = lines.length > 4000 ? lines.slice(-4000) : lines;
  return Buffer.from(capped.join('\n') + (capped.length ? '\n' : ''), 'utf8');
}

/**
 * Read the last `maxBytes` of a file (or the whole file if smaller).
 * When truncated, drop the partial first line so redaction sees complete command lines;
 * if the tail has no newline, return empty.
 */
async function readFileTailOrEmpty(filePath: string, maxBytes: number): Promise<Buffer> {
  try {
    // Open first, then fstat/read via the same handle (avoids CodeQL js/file-system-race TOCTOU).
    const fh = await fs.promises.open(
      filePath,
      fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0),
    );
    try {
      const st = await fh.stat();
      if (st.size <= maxBytes) {
        const cap = Math.min(st.size, maxBytes);
        const buf = Buffer.alloc(cap);
        let offset = 0;
        while (offset < cap) {
          const { bytesRead } = await fh.read(buf, offset, cap - offset, offset);
          if (bytesRead <= 0) break;
          offset += bytesRead;
        }
        return buf.subarray(0, offset);
      }
      const windowStart = st.size - maxBytes;
      const buf = Buffer.alloc(maxBytes);
      const { bytesRead } = await fh.read(buf, 0, maxBytes, windowStart);
      const slice = buf.subarray(0, bytesRead);
      // Preserve a window that already starts at a line boundary; otherwise drop the partial first line.
      let beginsAtLineBoundary = windowStart === 0;
      if (windowStart > 0) {
        const prev = Buffer.alloc(1);
        const { bytesRead: prevRead } = await fh.read(prev, 0, 1, windowStart - 1);
        beginsAtLineBoundary = prevRead === 1 && prev[0] === 0x0a;
      }
      if (beginsAtLineBoundary) return slice;
      const nl = slice.indexOf(0x0a);
      if (nl < 0) return Buffer.alloc(0);
      return slice.subarray(nl + 1);
    } finally {
      await fh.close();
    }
  } catch (e: unknown) {
    console.debug(
      '[main/support-bundle] catch:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );

    return Buffer.alloc(0);
  }
}

async function atomicWriteFile(destPath: string, data: Buffer): Promise<void> {
  const tmpPath = joinUnderRoot(path.dirname(destPath), `.mesh-sb-${randomUUID()}.tmp`);
  const fh = await fs.promises.open(tmpPath, 'wx', 0o600);
  try {
    try {
      await fh.writeFile(data);
    } finally {
      await fh.close();
    }
    try {
      await fs.promises.chmod(tmpPath, 0o600);
    } catch (e: unknown) {
      console.debug(
        '[main/support-bundle] chmod temp (non-fatal on Windows):',
        sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );
    }
    await fs.promises.rename(tmpPath, destPath);
  } catch (err) {
    try {
      await fs.promises.rm(tmpPath, { force: true });
    } catch (e: unknown) {
      console.debug(
        '[main/support-bundle] catch:',
        sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );
    }
    throw err;
  }
}

export function defaultSupportBundleFilename(mode: SupportBundleMode): string {
  const date = new Date().toISOString().slice(0, 10);
  return mode === 'github'
    ? `mesh-client-github-report-${date}.zip`
    : `mesh-client-developer-bundle-${date}.zip`;
}

export function isSupportBundleMode(value: unknown): value is SupportBundleMode {
  return value === 'github' || value === 'developer';
}

function assertGitHubSupportBundleAllowlist(entryNames: readonly string[]): void {
  for (const name of entryNames) {
    if (!GITHUB_SUPPORT_BUNDLE_ALLOWLIST.has(name)) {
      throw new Error(`GitHub support bundle contains non-public entry: ${name}`);
    }
  }
}

/** Build a support zip at destZipPath. Failure point: disk I/O or DB backup; throws on error. */
export async function buildSupportBundleZip(
  destZipPath: string,
  mode: SupportBundleMode,
  debugSnapshotJson: string,
): Promise<void> {
  validateDebugSnapshotJson(debugSnapshotJson);
  await flushLogBeforeQuit();

  const entries: Record<string, Uint8Array> = {};
  const addEntry = (name: string, data: string | Uint8Array): void => {
    entries[name] = typeof data === 'string' ? strToU8(data) : data;
  };
  // Re-compact after redaction so pretty-printed snapshots from older clients stay small.
  const redactedSnapshot = redactMeshcoreCliSecretsInJsonText(debugSnapshotJson);
  let snapshotForZip = redactedSnapshot;
  try {
    snapshotForZip = JSON.stringify(JSON.parse(redactedSnapshot) as unknown);
  } catch (e: unknown) {
    console.debug(
      '[main/support-bundle] snapshot recompact skipped:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
  }
  addEntry('debug-snapshot.json', snapshotForZip);

  const logPath = getLogPath();
  const logDir = path.dirname(logPath);
  const currentLog = redactMeshcoreCliSecretsInLog(
    await readFileTailOrEmpty(logPath, MAX_SUPPORT_BUNDLE_LOG_BYTES),
  );
  addEntry('mesh-client.log', currentLog);

  const backupPath = path.join(logDir, LOG_BACKUP_FILENAME);
  let backupLog: Buffer = Buffer.alloc(0);
  if (fs.existsSync(backupPath)) {
    backupLog = redactMeshcoreCliSecretsInLog(
      await readFileTailOrEmpty(backupPath, MAX_SUPPORT_BUNDLE_LOG_BYTES),
    );
    addEntry(LOG_BACKUP_FILENAME, backupLog);
  }

  const logTailDebugInfoLines =
    countDebugInfoLogLines(currentLog) + countDebugInfoLogLines(backupLog);
  addEntry('manifest.json', JSON.stringify(buildManifest(mode, logTailDebugInfoLines)));
  addEntry('README.txt', buildReadme(mode));

  if (mode === 'developer') {
    const mecpLogPath = path.join(logDir, 'mecp-received.log');
    const mecpLog = await readFileTailOrEmpty(mecpLogPath, MAX_SUPPORT_BUNDLE_LOG_BYTES);
    if (mecpLog.length > 0) {
      addEntry('mecp-received.log', mecpLog);
    }
    const mecpBackupPath = path.join(logDir, 'mecp-received.log.1');
    if (fs.existsSync(mecpBackupPath)) {
      addEntry(
        'mecp-received.log.1',
        await readFileTailOrEmpty(mecpBackupPath, MAX_SUPPORT_BUNDLE_LOG_BYTES),
      );
    }

    const tempRoot = app.getPath('temp');
    await fs.promises.mkdir(tempRoot, { recursive: true });
    const tempDbDir = await fs.promises.mkdtemp(path.join(tempRoot, 'mesh-support-db-'));
    const tempDbPath = path.join(tempDbDir, 'mesh-client.db');
    try {
      exportDatabase(tempDbPath);
      addEntry('mesh-client.db', await fs.promises.readFile(tempDbPath));
    } finally {
      await fs.promises.rm(tempDbDir, { recursive: true, force: true });
    }

    const reticulumArtifacts = readReticulumDeveloperArtifacts();
    if (reticulumArtifacts.config) {
      addEntry('reticulum/config', reticulumArtifacts.config);
    }
    // Always include stack state so a missing PN preferred/config is unambiguous
    // (present-but-placeholder vs silently omitted, as in the w0rmt dump).
    addEntry(
      'reticulum/mesh_client_stack.json',
      reticulumArtifacts.stackJson ??
        Buffer.from(
          JSON.stringify(
            { note: 'mesh_client_stack.json not found or unreadable at export time' },
            null,
            2,
          ) + '\n',
          'utf8',
        ),
    );
    // Always include the cascade/outbound slice, even when empty, with a header note so
    // the absence of PN deposit lines is explicit rather than a missing file.
    const lxmfSlice = extractLxmfOutboundLogSlice(backupLog, currentLog);
    addEntry(
      'reticulum/lxmf-outbound.log',
      lxmfSlice.length > 0
        ? lxmfSlice
        : Buffer.from(
            '# No LXMF outbound / PN cascade lines matched in the exported logs at capture time.\n',
            'utf8',
          ),
    );
  } else {
    assertGitHubSupportBundleAllowlist(Object.keys(entries));
  }

  const buf = await zipEntriesToBuffer(entries, 6);
  await atomicWriteFile(destZipPath, buf);
}
