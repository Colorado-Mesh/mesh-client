// SPDX-FileCopyrightText: 2026 mesh-client contributors
// SPDX-License-Identifier: GPL-3.0-or-later
import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createSocket, type RemoteInfo, type Socket } from 'node:dgram';
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';

const run = promisify(execFile);
const LOOPBACK = '127.0.0.1';
/** OS-specific: executables carry a suffix on Windows only. */
export const exe = (name: string) => (process.platform === 'win32' ? `${name}.exe` : name);

export interface Artifacts {
  netd: string;
  cli: string;
}

export function artifactsIn(dir: string): Artifacts {
  return {
    netd: path.join(path.resolve(dir), exe('netd')),
    cli: path.join(path.resolve(dir), exe('quantlinks-access')),
  };
}

export const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

export async function until<T>(
  what: string,
  probe: () => Promise<T | undefined | false | null> | T | undefined | false | null,
  timeout = 90_000,
): Promise<T> {
  const deadline = Date.now() + timeout;
  let last = '';
  for (;;) {
    try {
      const found = await probe();
      if (found !== undefined && found !== false && found !== null) return found;
    } catch (err) {
      // Polled conditions may be refused while nodes converge.
      last = err instanceof Error ? err.message : String(err);
    }
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}. ${last}`);
    await sleep(250);
  }
}

/** Unix socket paths are short, so the scratch root stays shallow. */
export function scratchDir(): string {
  const root = process.platform === 'win32' ? tmpdir() : '/tmp';
  return realpathSync(mkdtempSync(path.join(root, 'mesh-ql-')));
}

function exited(child: ChildProcess): boolean {
  return child.exitCode !== null || child.signalCode !== null;
}

async function kill(child: ChildProcess | undefined): Promise<void> {
  if (!child || exited(child) || child.pid === undefined) return;
  const gone = new Promise<void>((resolve) => {
    child.once('exit', () => {
      resolve();
    });
  });
  child.kill('SIGKILL');
  await gone;
}

export interface Delivery {
  endpoint: string;
  links: { peer: string; reachable: boolean }[];
  queued: unknown[];
  delivered: { object_id: string; destination: string }[];
}

/** Runs one-off CLI commands that are not tied to a node. */
export async function cli(artifacts: Artifacts, ...args: string[]): Promise<string> {
  try {
    const { stdout } = await run(artifacts.cli, args, { maxBuffer: 16 * 1024 * 1024 });
    return stdout;
  } catch (err) {
    const output = err as { stderr?: string; stdout?: string };
    throw new Error(`quantlinks-access ${args[0]} failed: ${output.stderr || output.stdout}`, {
      cause: err,
    });
  }
}

export function passphraseFile(dir: string, name: string): string {
  const file = path.join(dir, name);
  writeFileSync(file, randomBytes(18).toString('hex'), { mode: 0o600 });
  return file;
}

/** One `netd` process and the owner who administers it. */
export class QuantlinksNode {
  readonly dir: string;
  readonly passphrase: string;
  readonly log: string;
  endpoint = '';
  private child: ChildProcess | undefined;

  constructor(
    readonly artifacts: Artifacts,
    root: string,
    name: string,
    existing?: string,
  ) {
    this.dir = existing ?? path.join(root, name);
    mkdirSync(this.dir, { mode: 0o700, recursive: true });
    this.passphrase = passphraseFile(root, `${name}.pass`);
    this.log = path.join(root, `${name}.log`);
    writeFileSync(this.log, '');
  }

  read(...args: string[]): Promise<string> {
    return cli(this.artifacts, ...args, '--state-dir', this.dir);
  }

  sign(...args: string[]): Promise<string> {
    return this.read(...args, '--passphrase-file', this.passphrase);
  }

  async policy(command: string, policy: unknown): Promise<void> {
    const file = `${this.dir}.${command}.json`;
    writeFileSync(file, JSON.stringify(policy));
    await this.sign(command, file);
  }

  async delivery(): Promise<Delivery> {
    return JSON.parse(await this.read('delivery')) as Delivery;
  }

  async epoch(): Promise<number> {
    return Number(/revocation_epoch=(\d+)/.exec(await this.read('status'))?.[1]);
  }

  async create(): Promise<void> {
    await this.sign('init');
    await this.boot();
    this.endpoint = (await this.delivery()).endpoint;
    await this.stop();
  }

  configure(port: number, peerPort: number, peer: string): void {
    writeFileSync(
      path.join(this.dir, 'config.toml'),
      [
        'version = 1',
        '[messaging]',
        `udp_bind = "${LOOPBACK}:${port}"`,
        `udp_peers = ["${LOOPBACK}:${peerPort}"]`,
        `udp_peer_ids = ["${peer}"]`,
        'poll_interval_ms = 5',
        '[[network.interfaces]]',
        'name = "lan0"',
        'kind = "lan"',
        'role = "local"',
        'enabled = false',
        'mtu = 1400',
        '',
      ].join('\n'),
    );
  }

  async boot(): Promise<void> {
    rmSync(path.join(this.dir, 'access', 'control'), { force: true });
    const child = spawn(
      this.artifacts.netd,
      ['--headless', '--state-dir', this.dir, '--no-host-network', '--role', 'desktop'],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    this.child = child;
    const record = (chunk: Buffer) => {
      appendFileSync(this.log, chunk);
    };
    child.stdout.on('data', record);
    child.stderr.on('data', record);
    let failure = '';
    child.on('error', (err) => {
      failure = err.message;
    });
    await until(
      'netd',
      async () => {
        if (failure || exited(child)) return true;
        await this.read('status');
        return true;
      },
      30_000,
    );
    if (failure || exited(child)) {
      throw new Error(`netd did not start: ${failure || readFileSync(this.log, 'utf8')}`);
    }
  }

  stop(): Promise<void> {
    return kill(this.child);
  }

  async linked(): Promise<void> {
    await until('mesh link', async () => (await this.delivery()).links.some((l) => l.reachable));
  }

  async approve(pairing: string, options: string[]): Promise<string> {
    const out = await this.sign('approve', pairing, ...options);
    const grant = /approved grant (\w+)/.exec(out)?.[1];
    if (!grant) throw new Error(`Unexpected approval output: ${out}`);
    return grant;
  }
}

export type Reply<T> = { ok: true; result: T } | { ok: false; code: string; error: string };

/** Another person's client on a second node, driven over its control pipe. */
export class QuantlinksClient {
  private readonly child: ChildProcess;
  private next = 1;
  private readonly waiting = new Map<number, (reply: Reply<unknown>) => void>();

  constructor(binary: string, dir: string) {
    this.child = spawn(binary, ['--state-dir', dir], { stdio: ['pipe', 'pipe', 'inherit'] });
    createInterface({ input: this.child.stdout! }).on('line', (line) => {
      const message = JSON.parse(line) as Reply<unknown> & { id?: number };
      if (message.id !== undefined) {
        this.waiting.get(message.id)?.(message);
        this.waiting.delete(message.id);
      }
    });
    this.child.stdin!.on('error', () => {
      // catch-no-log-ok pending calls fail when the process exits
    });
    this.child.once('close', () => {
      for (const settle of this.waiting.values()) {
        settle({ ok: false, code: 'stopped', error: 'client exited' });
      }
    });
  }

  attempt<T>(method: string, params: unknown = {}): Promise<Reply<T>> {
    if (exited(this.child)) {
      return Promise.resolve({ ok: false, code: 'stopped', error: 'client exited' });
    }
    const id = this.next++;
    return new Promise((resolve) => {
      this.waiting.set(id, resolve as (reply: Reply<unknown>) => void);
      this.child.stdin!.write(`${JSON.stringify({ id, method, params })}\n`);
    });
  }

  async call<T>(method: string, params: unknown = {}): Promise<T> {
    const reply = await this.attempt<T>(method, params);
    if (!reply.ok) throw new Error(`${method}: ${reply.code} ${reply.error}`);
    return reply.result;
  }

  async pair(node: QuantlinksNode, grants: string[]): Promise<void> {
    const { id } = await this.call<{ id: string }>('pairLocal', { nodeStateDir: node.dir });
    await node.approve(
      id,
      grants.flatMap((grant) => ['--grant', grant]),
    );
    await until(
      'pairing',
      async () => (await this.call<{ approved: boolean }>('pairPoll')).approved,
    );
  }

  stop(): Promise<void> {
    return kill(this.child);
  }
}

async function bound(): Promise<Socket> {
  const socket = createSocket('udp4');
  await new Promise<void>((resolve, reject) => {
    socket.once('error', reject);
    socket.bind(0, LOOPBACK, resolve);
  });
  return socket;
}

function closeSocket(socket: Socket): Promise<void> {
  return new Promise((resolve) => {
    socket.close(resolve);
  });
}

export async function freePort(): Promise<number> {
  const socket = await bound();
  const { port } = socket.address();
  await closeSocket(socket);
  return port;
}

/** The network between laptop and node. It forwards opaque datagrams. */
export class NetworkPath {
  /** Bytes per second toward the laptop; 0 is unlimited. */
  rate = 0;
  readonly port: number;
  private readonly upstreams = new Map<number, Socket>();
  private free = 0;

  private constructor(
    private readonly front: Socket,
    target: number,
  ) {
    this.port = front.address().port;
    front.on('message', (data: Buffer, from: RemoteInfo) => {
      let upstream = this.upstreams.get(from.port);
      if (!upstream) {
        upstream = createSocket('udp4');
        this.upstreams.set(from.port, upstream);
        upstream.on('error', () => {
          // catch-no-log-ok a stopped node refuses datagrams
        });
        upstream.on('message', (reply: Buffer) => {
          this.forward(reply, from);
        });
        upstream.bind(0, LOOPBACK);
      }
      upstream.send(data, target, LOOPBACK);
    });
  }

  static async to(target: number): Promise<NetworkPath> {
    return new NetworkPath(await bound(), target);
  }

  private forward(reply: Buffer, to: RemoteInfo): void {
    const send = () => {
      this.front.send(reply, to.port, to.address);
    };
    if (this.rate === 0) {
      send();
      return;
    }
    const now = Date.now();
    this.free = Math.max(now, this.free) + (reply.length * 1000) / this.rate;
    if (this.free - now > 200) return;
    setTimeout(send, this.free - now);
  }

  async close(): Promise<void> {
    await Promise.all([this.front, ...this.upstreams.values()].map(closeSocket));
  }
}

export function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return filesUnder(full);
    return entry.isFile() ? [full] : [];
  });
}

export function bytesUnder(dir: string): number {
  return filesUnder(dir).reduce((sum, file) => sum + statSync(file).size, 0);
}

export function holds(dir: string, needle: Buffer): boolean {
  return filesUnder(dir).some((file) => readFileSync(file).includes(needle));
}

/**
 * Quiet PCM audio that is safe to play aloud. The first samples are a unique
 * marker, so a search for plaintext on disk cannot match by accident.
 */
export function sampleAudio(seconds: number, rate = 96_000): { wav: Buffer; marker: Buffer } {
  const size = seconds * rate * 4;
  const wav = Buffer.alloc(44 + size);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + size, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(2, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 4, 28);
  wav.writeUInt16LE(4, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(size, 40);
  const marker = Buffer.from(`quantlinks-sample-${randomBytes(12).toString('hex')}`);
  marker.copy(wav, 44);
  return { wav, marker };
}

/** A stand-in daemon that stays up and accepts connections without speaking the protocol. */
export function mockDaemon(dir: string): string {
  const source = path.join(dir, 'mock-netd.cjs');
  writeFileSync(
    source,
    `const fs = require('node:fs'); const net = require('node:net'); const path = require('node:path');
const dir = path.join(process.argv[process.argv.indexOf('--state-dir') + 1], 'access');
for (const name of ['control', 'admin', 'access-pairing']) {
  net.createServer((s) => s.on('data', () => s.end('{}\\n')).on('error', () => {})).listen(path.join(dir, name));
}
`,
  );
  const wrapper = path.join(dir, 'netd');
  writeFileSync(wrapper, `#!/bin/sh\nexec "${process.execPath}" "${source}" "$@"\n`);
  chmodSync(wrapper, 0o755);
  return wrapper;
}
