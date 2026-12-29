// SPDX-FileCopyrightText: 2026 mesh-client contributors
// SPDX-License-Identifier: GPL-3.0-or-later
import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';

import { joinUnderRoot } from '../shared/pathUnderRoot';
import type { QuantlinksEvent, QuantlinksResult } from '../shared/quantlinks-types';
import { MS_PER_MINUTE, MS_PER_SECOND } from '../shared/timeConstants';
import { logCaughtDebug } from './caughtDebugLog';

/** Room for one base64 media range. */
const MAX_REPLY_LINE_BYTES = 6 * 1024 * 1024;
/** Covers connecting over QUIC and sealing a full-size object. */
const REQUEST_TIMEOUT_MS = 2 * MS_PER_MINUTE;
const MAX_PENDING = 64;
const INHERITED_ENV = [
  'PATH',
  'SYSTEMROOT',
  'HOME',
  'USERPROFILE',
  'USERDOMAIN',
  'USERNAME',
  'TMPDIR',
  'TEMP',
];

interface PendingRequest {
  settle: (result: QuantlinksResult<unknown>) => void;
  timer: NodeJS.Timeout;
}

export type SidecarMessage =
  | { kind: 'reply'; id: number; result: QuantlinksResult<unknown> }
  | { kind: 'event'; event: QuantlinksEvent };

/** Parses exactly one bounded line; malformed lines are rejected. */
export function parseQuantlinksLine(line: string): SidecarMessage {
  if (line.length === 0 || Buffer.byteLength(line, 'utf8') > MAX_REPLY_LINE_BYTES) {
    throw new Error('quantlinks sidecar line exceeds the size limit');
  }
  const parsed: unknown = JSON.parse(line);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('quantlinks sidecar line is not an object');
  }
  const value = parsed as Record<string, unknown>;
  if (value.event !== undefined) {
    if (
      (value.event !== 'transfer' && value.event !== 'revoked') ||
      typeof value.data !== 'object' ||
      value.data === null
    ) {
      throw new Error('unknown quantlinks sidecar event');
    }
    return { kind: 'event', event: { event: value.event, data: value.data } as QuantlinksEvent };
  }
  if (typeof value.id !== 'number' || !Number.isInteger(value.id) || value.id < 0) {
    throw new Error('quantlinks sidecar reply has no valid id');
  }
  if (typeof value.ok !== 'boolean') {
    throw new Error('quantlinks sidecar reply has no status');
  }
  if (value.ok) {
    if (value.error !== undefined) {
      throw new Error('quantlinks sidecar reply mixes success and error');
    }
    return { kind: 'reply', id: value.id, result: { ok: true, value: value.result } };
  }
  logCaughtDebug('quantlinks', value.error);
  const code = typeof value.code === 'string' ? value.code : 'internal';
  return { kind: 'reply', id: value.id, result: { ok: false, code } };
}

export interface SidecarLocation {
  packaged: boolean;
  resourcesPath: string;
  appPath: string;
  platform: NodeJS.Platform;
  override?: string | undefined;
}

/** Candidate locations, most trusted first. Packaged builds accept only their own copy. */
export function quantlinksSidecarCandidates(where: SidecarLocation): string[] {
  // OS-specific: Windows executables carry the .exe suffix.
  const name = where.platform === 'win32' ? 'mesh-client-quantlinks.exe' : 'mesh-client-quantlinks';
  const bundled = joinUnderRoot(where.resourcesPath, 'quantlinks-sidecar', name);
  if (where.packaged) return [bundled];
  const target = joinUnderRoot(where.appPath, 'quantlinks-sidecar', 'target');
  return [
    ...(where.override ? [where.override] : []),
    joinUnderRoot(where.appPath, 'resources', 'quantlinks-sidecar', name),
    joinUnderRoot(target, 'debug', name),
    joinUnderRoot(target, 'release', name),
  ];
}

/** Owns the quantlinks sidecar process and its private JSON-line channel. */
export class QuantlinksSidecarManager {
  private child: ChildProcessWithoutNullStreams | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, PendingRequest>();

  constructor(
    private readonly locate: () => string[],
    private readonly notify: (event: QuantlinksEvent) => void,
  ) {}

  /** Starts the sidecar unless it runs. Returns false when it is not installed. */
  start(stateDir: string): boolean {
    if (this.child) return true;
    const executable = this.locate().find((candidate) => existsSync(candidate));
    if (!executable) return false;
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined && INHERITED_ENV.includes(key.toUpperCase())) env[key] = value;
    }
    const child = spawn(executable, ['--state-dir', stateDir], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      shell: false,
      env,
    });
    this.child = child;
    let partial: Buffer[] = [];
    let size = 0;
    child.stdout.on('data', (chunk: Buffer) => {
      let rest = chunk;
      while (this.child === child) {
        const end = rest.indexOf(10);
        const piece = end < 0 ? rest : rest.subarray(0, end);
        size += piece.length;
        if (size > MAX_REPLY_LINE_BYTES) {
          logCaughtDebug('quantlinks', 'oversized sidecar output');
          this.lost(child);
          return;
        }
        partial.push(piece);
        if (end < 0) return;
        const line = Buffer.concat(partial).toString('utf8');
        partial = [];
        size = 0;
        rest = rest.subarray(end + 1);
        this.handleLine(child, line);
      }
    });
    child.stderr.on('data', (chunk: Buffer) => {
      logCaughtDebug('quantlinks', chunk.toString('utf8').trim());
    });
    child.stdin.on('error', (err) => {
      logCaughtDebug('quantlinks', err);
    });
    child.once('error', (err) => {
      logCaughtDebug('quantlinks', err, 'failed to start');
      this.lost(child);
    });
    child.once('exit', () => {
      this.lost(child);
    });
    return true;
  }

  call(method: string, params: Record<string, unknown> = {}): Promise<QuantlinksResult<unknown>> {
    const child = this.child;
    if (!child) return Promise.resolve({ ok: false, code: 'stopped' });
    if (this.pending.size >= MAX_PENDING) return Promise.resolve({ ok: false, code: 'busy' });
    const id = this.nextId++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve({ ok: false, code: 'offline' });
      }, REQUEST_TIMEOUT_MS);
      this.pending.set(id, { settle: resolve, timer });
      child.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
    });
  }

  /** Ends the sidecar. Unfinished transfers stay on disk and come back paused. */
  async stop(): Promise<void> {
    const child = this.child;
    this.child = null;
    this.settleAll();
    if (child?.exitCode !== null || child.signalCode !== null) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        resolve();
      }, MS_PER_SECOND);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      child.stdin.end();
    });
  }

  private lost(child: ChildProcessWithoutNullStreams): void {
    if (this.child !== child) return;
    this.child = null;
    child.kill();
    this.settleAll();
    this.notify({ event: 'stopped', data: {} });
  }

  private handleLine(child: ChildProcessWithoutNullStreams, line: string): void {
    let message: SidecarMessage;
    try {
      message = parseQuantlinksLine(line);
    } catch (err) {
      logCaughtDebug('quantlinks', err);
      this.lost(child);
      return;
    }
    if (message.kind === 'event') {
      this.notify(message.event);
      return;
    }
    const entry = this.pending.get(message.id);
    if (!entry) return;
    clearTimeout(entry.timer);
    this.pending.delete(message.id);
    entry.settle(message.result);
  }

  private settleAll(): void {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.settle({ ok: false, code: 'stopped' });
    }
    this.pending.clear();
  }
}
