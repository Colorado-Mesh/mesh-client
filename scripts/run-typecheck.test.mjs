// @vitest-environment node
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

import { ROOT, TYPECHECK_PROJECTS, runTypecheck, spawnExitCode } from './run-typecheck.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('run-typecheck', () => {
  it('lists renderer, main, and e2e projects', () => {
    expect(TYPECHECK_PROJECTS.map((p) => p.id)).toEqual(['renderer', 'main', 'e2e']);
    expect(TYPECHECK_PROJECTS.every((p) => p.args.includes('--noEmit'))).toBe(true);
  });

  it('e2e tsconfig owns a distinct tsBuildInfoFile from renderer and main', () => {
    const e2e = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'tsconfig.e2e.json'), 'utf8'));
    const renderer = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'tsconfig.json'), 'utf8'));
    const main = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'tsconfig.main.json'), 'utf8'));
    expect(e2e.compilerOptions.tsBuildInfoFile).toBe('.cache/tsconfig.e2e.tsbuildinfo');
    expect(renderer.compilerOptions.tsBuildInfoFile).toBe('.cache/tsconfig.tsbuildinfo');
    expect(main.compilerOptions.tsBuildInfoFile).toBe('.cache/tsconfig.main.tsbuildinfo');
    expect(e2e.compilerOptions.tsBuildInfoFile).not.toBe(renderer.compilerOptions.tsBuildInfoFile);
    expect(e2e.compilerOptions.tsBuildInfoFile).not.toBe(main.compilerOptions.tsBuildInfoFile);
  });

  it('package.json typecheck points at run-typecheck.mjs', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
    expect(pkg.scripts.typecheck).toBe('node scripts/run-typecheck.mjs');
  });

  it('spawnExitCode treats signals as failure', () => {
    expect(spawnExitCode(0, null)).toBe(0);
    expect(spawnExitCode(2, null)).toBe(2);
    expect(spawnExitCode(0, 'SIGTERM')).toBe(1);
    expect(spawnExitCode(null, null)).toBe(1);
  });

  it('runs all projects concurrently and returns 0 when all succeed', async () => {
    const spawned = [];
    const spawnFn = vi.fn((_cmd, args) => {
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.killed = false;
      child.exitCode = null;
      child.signalCode = null;
      child.kill = vi.fn(() => {
        child.killed = true;
      });
      spawned.push({ args, child });
      queueMicrotask(() => {
        child.stdout.emit('end');
        child.stderr.emit('end');
        child.exitCode = 0;
        child.emit('exit', 0, null);
      });
      return child;
    });

    const code = await runTypecheck({
      spawnFn,
      projects: TYPECHECK_PROJECTS,
      cwd: ROOT,
      pnpmBin: 'pnpm',
    });
    expect(code).toBe(0);
    expect(spawnFn).toHaveBeenCalledTimes(3);
    expect(spawned.map((s) => s.args)).toEqual(TYPECHECK_PROJECTS.map((p) => p.args));
  });

  it('fail-fast kills siblings when one project fails', async () => {
    const spawnFn = vi.fn((_cmd, args) => {
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.killed = false;
      child.exitCode = null;
      child.signalCode = null;
      child.kill = vi.fn(() => {
        child.killed = true;
        child.signalCode = 'SIGTERM';
        queueMicrotask(() => child.emit('exit', null, 'SIGTERM'));
      });
      const id = args.includes('tsconfig.main.json')
        ? 'main'
        : args.includes('tsconfig.e2e.json')
          ? 'e2e'
          : 'renderer';
      queueMicrotask(() => {
        if (id === 'main') {
          child.exitCode = 2;
          child.emit('exit', 2, null);
        }
      });
      return child;
    });

    const code = await runTypecheck({
      spawnFn,
      projects: TYPECHECK_PROJECTS,
      cwd: ROOT,
      pnpmBin: 'pnpm',
    });
    expect(code).toBe(2);
    expect(spawnFn).toHaveBeenCalledTimes(3);
  });

  it('labels every compiler line streamed before resolve', async () => {
    const lineBlock = Array.from({ length: 40 }, (_, i) => `error TS${i}: probe\n`).join('');
    const writes = [];
    const stderrWrite = vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      writes.push(String(chunk));
      return true;
    });
    const spawnFn = vi.fn(() => {
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.killed = false;
      child.exitCode = null;
      child.signalCode = null;
      child.kill = vi.fn();
      queueMicrotask(() => {
        child.stderr.emit('data', lineBlock);
        child.stderr.emit('end');
        child.stdout.emit('end');
        child.exitCode = 1;
        child.emit('exit', 1, null);
      });
      return child;
    });

    const code = await runTypecheck({
      spawnFn,
      projects: [{ id: 'main', args: ['exec', 'tsc', '--noEmit'] }],
      cwd: ROOT,
      pnpmBin: 'pnpm',
    });
    expect(code).toBe(1);
    const combined = writes.join('');
    expect(combined).toContain('[main] error TS0:');
    expect(combined).toContain('[main] error TS39:');
    stderrWrite.mockRestore();
  });

  it('spawns pnpm with shell false', async () => {
    const spawnFn = vi.fn((cmd, args, options) => {
      expect(options.shell).toBe(false);
      const tail = ['exec', 'tsc', '--noEmit'];
      if (cmd === process.execPath) {
        expect(String(args[0])).toMatch(/pnpm(\.cjs|\.js)?$/);
        expect(args.slice(1)).toEqual(tail);
      } else {
        expect(String(cmd)).toMatch(/pnpm/);
        expect(args).toEqual(tail);
      }
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.killed = false;
      child.exitCode = null;
      child.signalCode = null;
      child.kill = vi.fn();
      queueMicrotask(() => {
        child.stdout.emit('end');
        child.stderr.emit('end');
        child.exitCode = 0;
        child.emit('exit', 0, null);
      });
      return child;
    });
    const code = await runTypecheck({
      spawnFn,
      projects: [{ id: 'renderer', args: ['exec', 'tsc', '--noEmit'] }],
      cwd: ROOT,
    });
    expect(code).toBe(0);
    expect(spawnFn).toHaveBeenCalled();
  });

  it('CLI entry sets process.exitCode instead of calling process.exit', () => {
    const source = fs.readFileSync(path.join(REPO_ROOT, 'scripts/run-typecheck.mjs'), 'utf8');
    expect(source).toMatch(/process\.exitCode = code/);
    expect(source).not.toMatch(/process\.exit\(code\)/);
  });
});
