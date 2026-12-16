import fs from 'fs';
import path from 'path';

import type { BackupLogSummary, LogEntry } from '../shared/electron-api.types';
import { resolveLogProtocol } from '../shared/logProtocolScope';
import type { MeshProtocol } from '../shared/meshProtocol';
import { getLogPath } from './log-service';
import { sanitizeLogMessage } from './sanitize-log-message';

/** Tail cap for the rotated/backup log summary read (never the whole file). */
const BACKUP_LOG_MAX_BYTES = 512 * 1024;
const BACKUP_LOG_MAX_LINES = 1500;
const BACKUP_LOG_MCL_SAMPLE_CAP = 8;

type BackupLevel = 'log' | 'info' | 'warn' | 'error' | 'debug';

/** Parse one internal log line produced by log-service's `formatLine`; malformed lines return null. */
function parseLogFileLine(line: string): LogEntry | null {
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
  const level = line.slice(pos + 1, levelEnd) as BackupLevel;
  if (
    level !== 'log' &&
    level !== 'info' &&
    level !== 'warn' &&
    level !== 'error' &&
    level !== 'debug'
  ) {
    return null;
  }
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
    if (
      rawProtocol === 'meshtastic' ||
      rawProtocol === 'meshcore' ||
      rawProtocol === 'meshcom' ||
      rawProtocol === 'reticulum'
    ) {
      protocol = rawProtocol;
    }
    pos = protoClose + 1;
  }
  if (line[pos] !== ' ') return null;
  return { ts, level, source, message: line.slice(pos + 1), ...(protocol ? { protocol } : {}) };
}

/**
 * Aggregate-only summary of the rotated/backup log (`mesh-client.log.1`). Never returns raw
 * message text; only warn/error counts and bounded `mcL####` codes for entries shared with or
 * owned by the selected protocol. The backup may be from the previous launch or a size rotation
 * of the current launch.
 */
export async function getBackupLogSummary(protocol: MeshProtocol): Promise<BackupLogSummary> {
  const backupPath = path.join(path.dirname(getLogPath()), 'mesh-client.log.1');
  let handle: fs.promises.FileHandle | null = null;
  try {
    handle = await fs.promises.open(
      backupPath,
      fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0),
    );
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size === 0) return { errors: 0, warnings: 0, mcLSamples: [] };
    const readSize = Math.min(stat.size, BACKUP_LOG_MAX_BYTES);
    const offset = stat.size - readSize;
    const buf = Buffer.alloc(readSize);
    const { bytesRead } = await handle.read(buf, 0, readSize, offset);
    let text = buf.subarray(0, bytesRead).toString('utf8');
    if (offset > 0) {
      const firstNewline = text.indexOf('\n');
      text = firstNewline >= 0 ? text.slice(firstNewline + 1) : '';
    }
    const parsed: LogEntry[] = [];
    for (const line of text.split(/\r?\n/)) {
      if (!line) continue;
      const entry = parseLogFileLine(line);
      if (entry && (entry.level === 'warn' || entry.level === 'error')) parsed.push(entry);
    }
    if (parsed.length > BACKUP_LOG_MAX_LINES) {
      parsed.splice(0, parsed.length - BACKUP_LOG_MAX_LINES);
    }
    let errors = 0;
    let warnings = 0;
    const samples = new Set<string>();
    for (const entry of parsed) {
      const owner = entry.protocol ?? resolveLogProtocol(entry);
      if (owner != null && owner !== protocol) continue;
      if (entry.level === 'error') errors += 1;
      else warnings += 1;
      if (samples.size >= BACKUP_LOG_MCL_SAMPLE_CAP) continue;
      const matches = entry.message.match(/\bmcL\d{4,}\b/g);
      if (!matches) continue;
      for (const token of matches) {
        if (samples.size >= BACKUP_LOG_MCL_SAMPLE_CAP) break;
        samples.add(token);
      }
    }
    return { errors, warnings, mcLSamples: [...samples] };
  } catch (e: unknown) {
    if ((e as NodeJS.ErrnoException | null)?.code !== 'ENOENT') {
      const detail = e instanceof Error ? e.message : String(e);
      console.debug('[main/log-backup] summary read failed:', sanitizeLogMessage(detail));
    }
    return { errors: 0, warnings: 0, mcLSamples: [] };
  } finally {
    if (handle) await handle.close().catch(() => undefined);
  }
}
