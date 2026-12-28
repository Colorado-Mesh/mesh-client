// SPDX-FileCopyrightText: 2026 mesh-client contributors
// SPDX-License-Identifier: GPL-3.0-or-later
import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const MAX_REPLY_LINE_BYTES = 1024 * 1024;
const REQUEST_TIMEOUT_MS = 30_000;

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

export interface SidecarReply {
  id: number;
  ok: boolean;
  result?: unknown;
  error?: string;
}

/** Parses exactly one bounded response line; malformed replies are rejected. */
export function parseQuantlinksReply(line: string): SidecarReply {
  if (line.length === 0 || Buffer.byteLength(line, 'utf8') > MAX_REPLY_LINE_BYTES) {
    throw new Error('quantlinks sidecar reply exceeds the size limit');
  }
  const parsed: unknown = JSON.parse(line);
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('quantlinks sidecar reply is not an object');
  }
  const value = parsed as Record<string, unknown>;
  if (typeof value.id !== 'number' || !Number.isInteger(value.id) || value.id < 0) {
    throw new Error('quantlinks sidecar reply has no valid id');
  }
  if (typeof value.ok !== 'boolean') {
    throw new Error('quantlinks sidecar reply has no status');
  }
  if (value.ok && value.error !== undefined) {
    throw new Error('quantlinks sidecar reply mixes success and error');
  }
  return {
    id: value.id,
    ok: value.ok,
    result: value.result,
    error: typeof value.error === 'string' ? value.error : undefined,
  };
}

export function resolveQuantlinksSidecarPath(): string {
  const override = process.env.MESH_CLIENT_QUANTLINKS_SIDECAR;
  if (override && existsSync(override)) return override;
  const executable =
    process.platform === 'win32' ? 'mesh-client-quantlinks.exe' : 'mesh-client-quantlinks';
  const packaged = join(process.resourcesPath, 'quantlinks-sidecar', executable);
  if (existsSync(packaged)) return packaged;
  return join(process.cwd(), 'quantlinks-sidecar', 'target', 'debug', executable);
}

/** Owns the quantlinks sidecar process and its private JSON-line channel. */
export class QuantlinksSidecarManager extends EventEmitter {
  private child: ChildProcessWithoutNullStreams | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, PendingRequest>();
  private stateDir: string | null = null;

  async ensureStarted(stateDir: string): Promise<void> {
    if (this.child && !this.child.killed && this.stateDir === stateDir) return;
    await this.stop();
    const executable = resolveQuantlinksSidecarPath();
    if (!existsSync(executable)) {
      throw new Error('quantlinks sidecar binary is not installed');
    }
    const child = spawn(executable, ['--state-dir', stateDir], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      shell: false,
      env: {
        PATH: process.env.PATH ?? '',
        SYSTEMROOT: process.env.SYSTEMROOT ?? '',
        HOME: process.env.HOME ?? '',
        USERPROFILE: process.env.USERPROFILE ?? '',
      },
    });
    this.child = child;
    this.stateDir = stateDir;
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on('line', (line) => {
      this.handleLine(line);
    });
    child.once('exit', () => {
      if (this.child === child) {
        this.child = null;
        this.stateDir = null;
      }
      this.rejectPending('quantlinks sidecar exited');
    });
    child.once('error', () => {
      this.rejectPending('quantlinks sidecar failed to start');
    });
  }

  async call<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const child = this.child;
    if (!child || child.killed) throw new Error('quantlinks sidecar is not running');
    const id = this.nextId++;
    const line = `${JSON.stringify({ id, method, params })}\n`;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('quantlinks sidecar request timed out'));
      }, REQUEST_TIMEOUT_MS);
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });
      child.stdin.write(line, (error) => {
        if (!error) return;
        const entry = this.pending.get(id);
        if (!entry) return;
        clearTimeout(entry.timer);
        this.pending.delete(id);
        reject(new Error('quantlinks sidecar request could not be sent'));
      });
    });
  }

  async stop(): Promise<void> {
    const child = this.child;
    this.child = null;
    this.stateDir = null;
    this.rejectPending('quantlinks sidecar stopped');
    if (!child) return;
    child.kill();
    await new Promise<void>((resolve) => {
      if (child.exitCode !== null || child.killed) {
        resolve();
        return;
      }
      const timer = setTimeout(resolve, 1000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  private handleLine(line: string): void {
    let reply: SidecarReply;
    try {
      reply = parseQuantlinksReply(line);
    } catch {
      // catch-no-log-ok malformed sidecar output is surfaced as a protocol-error event
      this.emit('protocol-error');
      return;
    }
    const entry = this.pending.get(reply.id);
    if (!entry) return;
    clearTimeout(entry.timer);
    this.pending.delete(reply.id);
    if (reply.ok) {
      entry.resolve(reply.result);
    } else {
      entry.reject(new Error(reply.error ?? 'quantlinks sidecar request failed'));
    }
  }

  private rejectPending(message: string): void {
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer);
      this.pending.delete(id);
      entry.reject(new Error(message));
    }
  }
}
