#!/usr/bin/env node
/**
 * Run the three TypeScript projects concurrently (renderer, main, e2e).
 * Fail-fast: first non-zero exit kills siblings and becomes the process exit code.
 *
 * Each project must own a distinct tsBuildInfoFile so parallel incremental
 * writes cannot race (see tsconfig.json / tsconfig.main.json / tsconfig.e2e.json).
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { resolvePnpmInvocation } from './lib/pnpm-cli.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, '..');

/** @typedef {{ id: string, args: string[] }} TypecheckProject */

/** @type {TypecheckProject[]} */
export const TYPECHECK_PROJECTS = [
  { id: 'renderer', args: ['exec', 'tsc', '--noEmit'] },
  { id: 'main', args: ['exec', 'tsc', '--noEmit', '-p', 'tsconfig.main.json'] },
  { id: 'e2e', args: ['exec', 'tsc', '--noEmit', '-p', 'tsconfig.e2e.json'] },
];

/**
 * @param {NodeJS.Signals | null | undefined} signal
 * @param {number | null | undefined} status
 * @returns {number}
 */
export function spawnExitCode(status, signal) {
  if (signal) return 1;
  return typeof status === 'number' ? status : 1;
}

/**
 * Prefix each stdout/stderr chunk with `[id] ` (line-aware).
 * @param {string} id
 * @param {NodeJS.ReadableStream | null} stream
 * @param {NodeJS.WritableStream} out
 * @param {{ buf: string }} state
 */
function pipeLabeled(id, stream, out, state) {
  if (!stream) return;
  if (typeof stream.setEncoding === 'function') stream.setEncoding('utf8');
  stream.on('data', (chunk) => {
    state.buf += String(chunk);
    let idx;
    while ((idx = state.buf.indexOf('\n')) !== -1) {
      const line = state.buf.slice(0, idx + 1);
      state.buf = state.buf.slice(idx + 1);
      out.write(`[${id}] ${line}`);
    }
  });
  stream.on('end', () => {
    if (state.buf.length > 0) {
      out.write(`[${id}] ${state.buf}\n`);
      state.buf = '';
    }
  });
}

/**
 * @param {{
 *   cwd?: string,
 *   projects?: TypecheckProject[],
 *   spawnFn?: typeof spawn,
 *   pnpmBin?: string,
 *   env?: NodeJS.ProcessEnv,
 * }} [opts]
 * @returns {Promise<number>}
 */
export function runTypecheck(opts = {}) {
  const cwd = opts.cwd ?? ROOT;
  const projects = opts.projects ?? TYPECHECK_PROJECTS;
  const spawnFn = opts.spawnFn ?? spawn;
  const env = opts.env ?? process.env;
  const invocation = opts.pnpmBin
    ? { command: opts.pnpmBin, argsPrefix: [] }
    : resolvePnpmInvocation(cwd, env);

  if (projects.length === 0) return Promise.resolve(0);

  return new Promise((resolve) => {
    /** @type {import('node:child_process').ChildProcess[]} */
    const children = [];
    let settled = false;
    let firstCode = 0;
    let remaining = projects.length;

    const finish = (code) => {
      if (settled) return;
      settled = true;
      resolve(code);
    };

    const killSiblings = (except) => {
      for (const child of children) {
        if (
          child === except ||
          child.killed ||
          child.exitCode != null ||
          child.signalCode != null
        ) {
          continue;
        }
        try {
          child.kill('SIGTERM');
        } catch {
          // catch-no-log-ok already exiting
        }
      }
    };

    const onChildDone = (child, code) => {
      remaining -= 1;
      if (code !== 0 && !firstCode) {
        firstCode = code;
        killSiblings(child);
      }
      if (remaining <= 0 || (firstCode !== 0 && remaining <= 0)) {
        finish(firstCode);
        return;
      }
      if (firstCode !== 0) {
        // After kill, wait for remaining exits (or force-finish shortly).
        if (remaining <= 0) finish(firstCode);
      }
    };

    for (const project of projects) {
      const child = spawnFn(invocation.command, [...invocation.argsPrefix, ...project.args], {
        cwd,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: false,
      });
      children.push(child);
      pipeLabeled(project.id, child.stdout, process.stdout, { buf: '' });
      pipeLabeled(project.id, child.stderr, process.stderr, { buf: '' });

      child.on('error', (err) => {
        console.error(`[${project.id}] failed to spawn typecheck:`, err.message);
        onChildDone(child, 1);
      });

      child.on('exit', (status, signal) => {
        onChildDone(child, spawnExitCode(status, signal));
      });
    }
  });
}

const isMain =
  Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  void runTypecheck().then((code) => {
    process.exitCode = code;
  });
}
