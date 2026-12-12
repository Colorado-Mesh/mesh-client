// @vitest-environment node
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

import {
  DEFAULT_PRECOMMIT_CHECK_CONCURRENCY,
  PRECOMMIT_ALWAYS_ON_CHECKS,
  resolvePrecommitCheckConcurrency,
  runPrecommitChecks,
  spawnExitCode,
} from './run-precommit-checks.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('run-precommit-checks', () => {
  it('lists the always-on independent scanners', () => {
    expect(PRECOMMIT_ALWAYS_ON_CHECKS).toContain('check:electron-security');
    expect(PRECOMMIT_ALWAYS_ON_CHECKS).toContain('check:log-injection');
    expect(PRECOMMIT_ALWAYS_ON_CHECKS).toContain('check:licenses');
    expect(PRECOMMIT_ALWAYS_ON_CHECKS).not.toContain('check:semgrep');
    expect(PRECOMMIT_ALWAYS_ON_CHECKS).not.toContain('check:main-bundle');
  });

  it('caps concurrency at DEFAULT_PRECOMMIT_CHECK_CONCURRENCY', () => {
    expect(resolvePrecommitCheckConcurrency(64)).toBe(DEFAULT_PRECOMMIT_CHECK_CONCURRENCY);
    expect(resolvePrecommitCheckConcurrency(2)).toBe(2);
    expect(resolvePrecommitCheckConcurrency(0)).toBe(1);
  });

  it('spawnExitCode treats signals as failure', () => {
    expect(spawnExitCode(0, null)).toBe(0);
    expect(spawnExitCode(3, null)).toBe(3);
    expect(spawnExitCode(0, 'SIGTERM')).toBe(1);
  });

  it('runs scripts concurrently and returns 0 when all succeed', async () => {
    const scripts = ['check:a', 'check:b', 'check:c'];
    const spawnFn = vi.fn((_cmd, args) => {
      const child = new EventEmitter();
      child.killed = false;
      child.exitCode = null;
      child.signalCode = null;
      child.kill = vi.fn();
      expect(args).toEqual(['run', expect.stringMatching(/^check:/)]);
      queueMicrotask(() => {
        child.exitCode = 0;
        child.emit('exit', 0, null);
      });
      return child;
    });
    const logs = [];
    const code = await runPrecommitChecks({
      scripts,
      concurrency: 2,
      spawnFn,
      pnpmBin: 'pnpm',
      log: (m) => logs.push(m),
    });
    expect(code).toBe(0);
    expect(spawnFn).toHaveBeenCalledTimes(3);
    expect(logs.some((l) => l.includes('concurrency 2'))).toBe(true);
  });

  it('fail-fast stops scheduling and reports the failing script', async () => {
    const scripts = ['check:ok', 'check:fail', 'check:later'];
    const spawnFn = vi.fn((_cmd, args) => {
      const script = args[1];
      const child = new EventEmitter();
      child.killed = false;
      child.exitCode = null;
      child.signalCode = null;
      child.kill = vi.fn(() => {
        child.killed = true;
        child.signalCode = 'SIGTERM';
        queueMicrotask(() => child.emit('exit', null, 'SIGTERM'));
      });
      queueMicrotask(() => {
        if (script === 'check:fail') {
          child.exitCode = 7;
          child.emit('exit', 7, null);
        } else {
          child.exitCode = 0;
          child.emit('exit', 0, null);
        }
      });
      return child;
    });
    const logs = [];
    const code = await runPrecommitChecks({
      scripts,
      concurrency: 1,
      spawnFn,
      pnpmBin: 'pnpm',
      log: (m) => logs.push(m),
    });
    expect(code).toBe(7);
    expect(logs.some((l) => l.includes('FAILED check:fail'))).toBe(true);
    // concurrency 1 + fail-fast: later should not start
    const started = logs.filter((l) => l.startsWith('precommit-checks: start '));
    expect(started.map((l) => l.replace('precommit-checks: start ', ''))).toEqual([
      'check:ok',
      'check:fail',
    ]);
  });

  it('spawns pnpm with shell false', async () => {
    const spawnFn = vi.fn((cmd, args, options) => {
      expect(options.shell).toBe(false);
      const tail = ['run', 'check:a'];
      if (cmd === process.execPath) {
        expect(String(args[0])).toMatch(/pnpm(\.cjs|\.js)?$/);
        expect(args.slice(1)).toEqual(tail);
      } else {
        expect(String(cmd)).toMatch(/pnpm/);
        expect(args).toEqual(tail);
      }
      const child = new EventEmitter();
      child.killed = false;
      child.exitCode = null;
      child.signalCode = null;
      child.kill = vi.fn();
      queueMicrotask(() => {
        child.exitCode = 0;
        child.emit('exit', 0, null);
      });
      return child;
    });
    const code = await runPrecommitChecks({
      scripts: ['check:a'],
      concurrency: 1,
      spawnFn,
      log: () => {},
    });
    expect(code).toBe(0);
    expect(spawnFn).toHaveBeenCalled();
  });

  it('pre-commit wires the always-on wave after typecheck', () => {
    const hook = fs.readFileSync(path.join(ROOT, '.githooks/pre-commit'), 'utf8');
    expect(hook).toContain('scripts/run-precommit-checks.mjs');
    expect(hook).toContain('pnpm run typecheck');
    const typecheckIdx = hook.indexOf('pnpm run typecheck');
    const waveIdx = hook.indexOf('scripts/run-precommit-checks.mjs');
    expect(typecheckIdx).toBeGreaterThan(-1);
    expect(waveIdx).toBeGreaterThan(typecheckIdx);
  });
});
