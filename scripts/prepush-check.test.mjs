// @vitest-environment node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { HOOK_VITEST_TEST_TIMEOUT_MS } from './precommit-tests.mjs';
import {
  collectChangedPathNames,
  collectChangedPathsForCheck,
  computePrepushCacheKey,
  isPrepushCacheValid,
  PREPUSH_CACHE_VERSION,
  readPrepushCache,
  runAstGrepOnChangedFiles,
  runCheckChanged,
  runEslintOnChangedFiles,
  runPrettierCheckOnChangedFiles,
  runVitestRelatedOnChangedFiles,
  spawnExitCode,
  writePrepushCache,
} from './prepush-check.mjs';

const tempDirs = [];

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prepush-check-'));
  tempDirs.push(dir);
  return dir;
}

/** Stands in for every tool the gate runs: builds a throwaway repository like the script tests do. */
const FIXTURE_TOOL = `const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const root = process.env.PREPUSH_FIXTURE_ROOT;
fs.appendFileSync(path.join(root, 'tools.log'), process.argv.slice(2, 4).join(' ') + '\\n');
const cwd = fs.mkdtempSync(path.join(root, 'fixture-'));
const git = (...args) => execFileSync('git', args, { cwd, stdio: 'ignore' });
git('init');
git('config', 'user.name', 'test');
git('config', 'user.email', 'test@example.com');
git('commit', '--allow-empty', '-m', 'fixture');
git('tag', 'v1.2.3');
`;

/** A throwaway repository with one commit to push from a linked worktree. */
function createPushingWorktree() {
  const root = makeTempDir();
  const repo = path.join(root, 'repo');
  const worktree = path.join(root, 'worktree');
  const localNames = execFileSync('git', ['rev-parse', '--local-env-vars'], { encoding: 'utf8' })
    .trim()
    .split('\n');
  const isolated = { GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1' };
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !localNames.includes(key))),
    ...isolated,
  };
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env }).trim();
  const commit = (cwd, message) => {
    git(cwd, 'add', '.');
    git(cwd, '-c', 'user.name=dev', '-c', 'user.email=dev@example.com', 'commit', '-m', message);
    return git(cwd, 'rev-parse', 'HEAD');
  };

  const tool = path.join(root, 'fixture-tool.cjs');
  fs.writeFileSync(tool, FIXTURE_TOOL);
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(
    path.join(bin, 'pnpm'),
    `#!/bin/sh\nexec "${process.execPath}" "${tool}" "$@"\n`,
    { mode: 0o755 },
  );

  fs.mkdirSync(path.join(repo, 'docs'), { recursive: true });
  git(repo, 'init', '-b', 'main');
  fs.writeFileSync(path.join(repo, '.gitignore'), 'node_modules/\n');
  fs.writeFileSync(path.join(repo, 'docs/troubleshooting.md'), 'before\n');
  const mergeBase = commit(repo, 'base');
  git(repo, 'worktree', 'add', '-b', 'feature', worktree);
  fs.writeFileSync(path.join(worktree, 'docs/troubleshooting.md'), 'after\n');
  fs.writeFileSync(path.join(worktree, 'changed.mjs'), 'export {};\n');
  commit(worktree, 'feature');
  const eslintBin = path.join(worktree, 'node_modules/eslint/bin');
  fs.mkdirSync(eslintBin, { recursive: true });
  fs.writeFileSync(
    path.join(eslintBin, 'eslint.js'),
    `process.argv.splice(2, Infinity, 'exec', 'eslint');\nrequire(${JSON.stringify(tool)});\n`,
  );

  const gitDir = git(worktree, 'rev-parse', '--absolute-git-dir');
  return {
    worktree,
    gitDir,
    mergeBase,
    /** What git exports to a pre-push hook started from this worktree, plus the stand-in tools. */
    hookEnv: {
      ...isolated,
      GIT_DIR: gitDir,
      PATH: `${bin}${path.delimiter}${process.env.PATH}`,
      PREPUSH_FIXTURE_ROOT: root,
    },
    toolsRun: () => fs.readFileSync(path.join(root, 'tools.log'), 'utf8').trim().split('\n'),
    snapshot: () => ({
      branch: git(worktree, 'symbolic-ref', '--short', 'HEAD'),
      head: git(worktree, 'rev-parse', 'HEAD'),
      tags: git(repo, 'tag'),
      config: fs.readFileSync(path.join(repo, '.git/config'), 'utf8'),
    }),
  };
}

describe('prepush-check in a pre-push hook', () => {
  // OS-specific: the stand-in pnpm is a shell script; the variable filter itself is
  // covered per platform in precommit-tests.test.mjs.
  it.skipIf(process.platform === 'win32')(
    'keeps Git fixtures of every tool out of the pushing repository',
    { timeout: 30_000 },
    () => {
      const push = createPushingWorktree();
      const before = push.snapshot();
      for (const [name, value] of Object.entries(push.hookEnv)) vi.stubEnv(name, value);

      const code = runCheckChanged({ cwd: push.worktree, mergeBase: push.mergeBase });

      expect(push.snapshot()).toEqual(before);
      expect(code).toBe(0);
      expect(push.toolsRun()).toEqual([
        'exec prettier',
        'exec eslint',
        'exec oxlint',
        'exec ast-grep',
        'run check:help-topics',
        'run typecheck',
        'exec vitest',
      ]);
    },
  );

  it('keeps the cache in the Git directory of the pushing worktree', { timeout: 30_000 }, () => {
    const push = createPushingWorktree();
    vi.stubEnv('GIT_DIR', push.gitDir);

    writePrepushCache('tree-key', { cwd: push.worktree });

    expect(fs.existsSync(path.join(push.gitDir, 'prepush-check-cache.json'))).toBe(true);
    expect(isPrepushCacheValid(readPrepushCache({ cwd: push.worktree }), 'tree-key')).toBe(true);
  });

  it('fails without running the tool when Git cannot name its variables', () => {
    vi.stubEnv('PATH', makeTempDir());
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const spawnSyncFn = vi.fn(() => ({ status: 0, signal: null }));

    expect(runPrettierCheckOnChangedFiles(['AGENTS.md'], { spawnSyncFn })).toBe(1);

    expect(spawnSyncFn).not.toHaveBeenCalled();
    expect(logged).toHaveBeenCalled();
  });
});

describe('prepush-check', () => {
  it('spawnExitCode treats signals and null status as failure', () => {
    expect(spawnExitCode(0, null)).toBe(0);
    expect(spawnExitCode(1, null)).toBe(1);
    expect(spawnExitCode(0, 'SIGKILL')).toBe(1);
    expect(spawnExitCode(null, null)).toBe(1);
  });

  it('collectChangedPathNames includes deleted paths not present on disk', () => {
    const spawnSyncFn = vi.fn((cmd, args) => {
      if (args[0] === 'diff' && args.includes('origin-merge')) {
        return {
          status: 0,
          stdout: 'docs/troubleshooting-deleted-only-in-diff.md\n',
          stderr: '',
        };
      }
      return { status: 0, stdout: '', stderr: '' };
    });
    const names = collectChangedPathNames({
      mergeBase: 'origin-merge',
      cwd: process.cwd(),
      spawnSyncFn,
    });
    expect(names).toContain('docs/troubleshooting-deleted-only-in-diff.md');
    const existing = collectChangedPathsForCheck({
      mergeBase: 'origin-merge',
      cwd: process.cwd(),
      spawnSyncFn,
    });
    expect(existing).not.toContain('docs/troubleshooting-deleted-only-in-diff.md');
  });

  it('collectChangedPathsForCheck unions merge-base, HEAD, and staged paths', () => {
    const calls = [];
    const spawnSyncFn = vi.fn((cmd, args) => {
      calls.push(args);
      if (args[0] === 'diff' && args.includes('origin-merge')) {
        return { status: 0, stdout: 'package.json\n', stderr: '' };
      }
      if (args[0] === 'diff' && args[1] === '--name-only' && args[2] === 'HEAD') {
        return { status: 0, stdout: 'scripts/prepush-check.mjs\n', stderr: '' };
      }
      if (args[0] === 'diff' && args[1] === '--cached') {
        return { status: 0, stdout: 'AGENTS.md\n', stderr: '' };
      }
      return { status: 0, stdout: '', stderr: '' };
    });

    const paths = collectChangedPathsForCheck({
      mergeBase: 'origin-merge',
      cwd: process.cwd(),
      spawnSyncFn,
    });

    expect(paths).toEqual(
      ['AGENTS.md', 'package.json', 'scripts/prepush-check.mjs'].sort((a, b) => a.localeCompare(b)),
    );
    expect(calls.some((args) => args[0] === 'diff' && args.includes('origin-merge'))).toBe(true);
    expect(calls.some((args) => args[0] === 'diff' && args[2] === 'HEAD')).toBe(true);
    expect(calls.some((args) => args[0] === 'diff' && args.includes('--cached'))).toBe(true);
  });

  it('runEslintOnChangedFiles propagates non-zero eslint exit', () => {
    const spawnSyncFn = vi.fn(() => ({
      status: 2,
      stdout: '',
      stderr: 'lint error',
      signal: null,
    }));
    const code = runEslintOnChangedFiles(['scripts/prepush-check.mjs'], {
      cwd: process.cwd(),
      spawnSyncFn,
      env: { NODE_OPTIONS: '--max-old-space-size=2048' },
    });
    expect(code).toBe(2);
    expect(spawnSyncFn).toHaveBeenCalled();
  });

  it('runAstGrepOnChangedFiles scans only non-vendored JS/TS/Rust and propagates failure', () => {
    const spawnSyncFn = vi.fn(() => ({ status: 1, stdout: '', stderr: '', signal: null }));
    const code = runAstGrepOnChangedFiles(
      [
        'AGENTS.md',
        'src/a.ts',
        'reticulum-sidecar/src/main.rs',
        'reticulum-sidecar/vendor/faster-hex/src/encode.rs',
      ],
      {
        cwd: process.cwd(),
        spawnSyncFn,
      },
    );
    expect(code).toBe(1);
    expect(spawnSyncFn).toHaveBeenCalledWith(
      'pnpm',
      ['exec', 'ast-grep', 'scan', 'src/a.ts', 'reticulum-sidecar/src/main.rs'],
      expect.anything(),
    );
  });

  it('runAstGrepOnChangedFiles skips when no non-vendored JS/TS/Rust changed', () => {
    const spawnSyncFn = vi.fn();
    const code = runAstGrepOnChangedFiles(
      [
        'AGENTS.md',
        'docs/x.md',
        'reticulum-sidecar/vendor/faster-hex/src/encode.rs',
        '.rsstack/rsReticulum/src/lib.rs',
      ],
      {
        cwd: process.cwd(),
        spawnSyncFn,
      },
    );
    expect(code).toBe(0);
    expect(spawnSyncFn).not.toHaveBeenCalled();
  });

  it('runCheckChanged stops after eslint failure without running typecheck', () => {
    const spawnSyncFn = vi.fn((cmd, args) => {
      if (cmd === 'git') {
        return { status: 0, stdout: 'scripts/prepush-check.mjs\n', stderr: '' };
      }
      if (cmd === 'pnpm' && args[0] === 'exec' && args[1] === 'prettier') {
        return { status: 0, stdout: '', stderr: '' };
      }
      if (cmd === process.execPath) {
        return { status: 1, stdout: '', stderr: '', signal: null };
      }
      return { status: 0, stdout: '', stderr: '' };
    });

    const code = runCheckChanged({
      mergeBase: 'deadbeef',
      cwd: process.cwd(),
      spawnSyncFn,
    });
    expect(code).toBe(1);
    expect(spawnSyncFn).not.toHaveBeenCalledWith('pnpm', ['run', 'typecheck'], expect.anything());
  });

  it('prepush cache key tracks HEAD, path names, and content hashes', () => {
    const makeSpawn = (state) => (cmd, args) => {
      if (args[0] === 'rev-parse' && args[1] === 'HEAD') return { status: 0, stdout: state.head };
      if (args[0] === 'diff' && args[1] === '--name-only')
        return { status: 0, stdout: state.names };
      if (args[0] === 'ls-files') return { status: 0, stdout: state.untracked };
      if (args[0] === 'hash-object') return { status: 0, stdout: state.hashes };
      return { status: 0, stdout: '' };
    };
    const base = {
      head: 'abc',
      names: '',
      untracked: '',
      hashes: 'hash\n',
    };
    const keyOf = (state) =>
      computePrepushCacheKey({
        mergeBase: 'merge-base',
        cwd: process.cwd(),
        spawnSyncFn: makeSpawn(state),
      });

    const a = keyOf(base);
    expect(keyOf({ ...base })).toBe(a);
    expect(keyOf({ ...base, head: 'def' })).not.toBe(a);
    expect(keyOf({ ...base, names: 'package.json\n' })).not.toBe(a);
    expect(keyOf({ ...base, names: 'package.json\n', hashes: 'other\n' })).not.toBe(
      keyOf({ ...base, names: 'package.json\n' }),
    );
    expect(keyOf({ ...base, untracked: 'new.test.ts\n' })).not.toBe(a);
  });

  it('returns null when a git command fails so the cache cannot hit', () => {
    const spawnSyncFn = () => ({
      status: null,
      stdout: '',
      error: Object.assign(new Error('spawn ENOBUFS'), { code: 'ENOBUFS' }),
    });
    expect(
      computePrepushCacheKey({
        mergeBase: 'merge-base',
        cwd: process.cwd(),
        spawnSyncFn,
      }),
    ).toBeNull();
  });

  it('prepush cache key changes with the merge-base', () => {
    const spawnSyncFn = () => ({ status: 0, stdout: '' });
    const a = computePrepushCacheKey({ mergeBase: 'm1', cwd: process.cwd(), spawnSyncFn });
    const b = computePrepushCacheKey({ mergeBase: 'm2', cwd: process.cwd(), spawnSyncFn });
    expect(a).not.toBe(b);
  });

  it('isPrepushCacheValid requires the current version and key', () => {
    const current = { version: PREPUSH_CACHE_VERSION, key: 'k1' };
    expect(isPrepushCacheValid(current, 'k1')).toBe(true);
    expect(isPrepushCacheValid(current, 'k2')).toBe(false);
    expect(isPrepushCacheValid({ ...current, version: PREPUSH_CACHE_VERSION + 1 }, 'k1')).toBe(
      false,
    );
    expect(isPrepushCacheValid(null, 'k1')).toBe(false);
    expect(isPrepushCacheValid({}, 'k1')).toBe(false);
  });

  it('runVitestRelatedOnChangedFiles passes hook testTimeout to tolerate parallel load', () => {
    const spawnSyncFn = vi.fn(() => ({ status: 0, signal: null }));
    expect(runVitestRelatedOnChangedFiles(['src/shared/tcpPort.ts'], { spawnSyncFn })).toBe(0);
    const vitestCall = spawnSyncFn.mock.calls.find(
      ([cmd, args]) => cmd === 'pnpm' && Array.isArray(args) && args.includes('vitest'),
    );
    expect(vitestCall).toBeDefined();
    expect(vitestCall[1]).toEqual([
      'exec',
      'vitest',
      'related',
      '--run',
      '--testTimeout',
      String(HOOK_VITEST_TEST_TIMEOUT_MS),
      'src/shared/tcpPort.ts',
    ]);
  });
});
