#!/usr/bin/env node
/**
 * Bounded-parallel runner for independent always-on pre-commit scanners.
 * Fail-fast: first non-zero exit kills in-flight siblings and becomes the exit code.
 *
 * Path-gated checks, Semgrep, fallow, and Vitest stay in `.githooks/pre-commit`.
 */
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { resolvePnpmInvocation } from './lib/pnpm-cli.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

/** Default max concurrent scanners (typecheck is not in this wave). */
export const DEFAULT_PRECOMMIT_CHECK_CONCURRENCY = 8;

/**
 * Always-on independent scanners (no staged mutation). Order is stable for logs;
 * execution is concurrent up to the concurrency cap.
 *
 * @type {readonly string[]}
 */
export const PRECOMMIT_ALWAYS_ON_CHECKS = Object.freeze([
  'check:electron-security',
  'check:log-injection',
  'check:log-service-sinks',
  'check:codeql-extensions',
  'check:insecure-temp-files',
  'check:console-log',
  'check:silent-catches',
  'check:log-ids',
  'check:url-hostname-sanitization',
  'check:xss-patterns',
  'check:protocol-string-gates',
  'check:log-panel-filter',
  'check:licenses',
]);

/**
 * @param {number} [cpuCount]
 * @returns {number}
 */
export function resolvePrecommitCheckConcurrency(cpuCount = os.cpus().length) {
  const cpus = Number.isFinite(cpuCount) && cpuCount > 0 ? Math.floor(cpuCount) : 1;
  return Math.max(1, Math.min(DEFAULT_PRECOMMIT_CHECK_CONCURRENCY, cpus));
}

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
 * @param {{
 *   scripts?: readonly string[],
 *   concurrency?: number,
 *   cwd?: string,
 *   spawnFn?: typeof spawn,
 *   pnpmBin?: string,
 *   env?: NodeJS.ProcessEnv,
 *   log?: (msg: string) => void,
 * }} [opts]
 * @returns {Promise<number>}
 */
export async function runPrecommitChecks(opts = {}) {
  const scripts = [...(opts.scripts ?? PRECOMMIT_ALWAYS_ON_CHECKS)];
  const concurrency = opts.concurrency ?? resolvePrecommitCheckConcurrency();
  const log = opts.log ?? ((msg) => console.error(msg));
  const cwd = opts.cwd ?? ROOT;
  const spawnFn = opts.spawnFn ?? spawn;
  const env = opts.env ?? process.env;
  const invocation = opts.pnpmBin
    ? { command: opts.pnpmBin, argsPrefix: [] }
    : resolvePnpmInvocation(cwd, env);

  if (scripts.length === 0) return 0;

  log(`precommit-checks: ${scripts.length} scanner(s), concurrency ${concurrency}`);

  let nextIndex = 0;
  let firstFailure = 0;
  let stop = false;
  /** @type {Set<import('node:child_process').ChildProcess>} */
  const inFlight = new Set();

  const killInFlight = () => {
    for (const child of inFlight) {
      if (child.killed || child.exitCode != null || child.signalCode != null) continue;
      try {
        child.kill('SIGTERM');
      } catch {
        // catch-no-log-ok already failing the wave
      }
    }
  };

  /** @param {string} script */
  const runOne = (script) =>
    new Promise((resolve) => {
      const child = spawnFn(invocation.command, [...invocation.argsPrefix, 'run', script], {
        cwd,
        env,
        stdio: 'inherit',
        shell: false,
      });
      inFlight.add(child);
      child.on('error', (err) => {
        console.error(`precommit-checks: failed to spawn ${script}:`, err.message);
        inFlight.delete(child);
        resolve({ script, code: 1 });
      });
      child.on('exit', (status, signal) => {
        inFlight.delete(child);
        resolve({ script, code: spawnExitCode(status, signal) });
      });
    });

  const workers = Array.from({ length: Math.min(concurrency, scripts.length) }, async () => {
    while (!stop) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= scripts.length) return;
      const script = scripts[index];
      log(`precommit-checks: start ${script}`);
      const result = await runOne(script);
      if (result.code !== 0) {
        if (!firstFailure) {
          firstFailure = result.code;
          stop = true;
          log(`precommit-checks: FAILED ${script} (exit ${result.code})`);
          killInFlight();
        }
        return;
      }
      log(`precommit-checks: ok ${script}`);
    }
  });

  await Promise.all(workers);
  return firstFailure;
}

const isMain =
  Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  void runPrecommitChecks().then((code) => process.exit(code));
}
