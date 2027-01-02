// @vitest-environment node
import { spawnSync } from 'child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { Readable } from 'stream';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  confirmProceed,
  filterPaths,
  isConfirmedUntracked,
  parseFlags,
  pathExists,
  planReinstall,
  printPlan,
  resolvePaths,
  runClean,
  runCmd,
} from './clean-build.mjs';
import { PathEscapesRootError } from './lib/path-under-root.mjs';

const RAW_TIERS = [
  { name: 'dist', tier: 1 },
  { name: 'dist-electron', tier: 1 },
  { name: 'node_modules', tier: 2 },
  { name: 'reticulum-sidecar/target', tier: 2 },
];

describe('clean-build', () => {
  /** @type {string[]} */
  const tempRoots = [];

  afterEach(() => {
    for (const root of tempRoots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  function makeTempRoot() {
    const root = mkdtempSync(join(tmpdir(), 'clean-build-'));
    tempRoots.push(root);
    return root;
  }

  /** @param {string} text */
  function readableTty(text) {
    const stream = Readable.from(text);
    stream.isTTY = true;
    return stream;
  }

  /** @type {{write(s: string): void}} */
  const silent = {
    write() {
      void 0;
    },
  };

  it('parseFlags rejects unknown flags', () => {
    expect(() => parseFlags(['--bogus'])).toThrow(/unknown argument/);
    expect(parseFlags(['--full', '-y'])).toEqual({
      full: true,
      yes: true,
      noRestore: false,
    });
    expect(parseFlags([])).toEqual({ full: false, yes: false, noRestore: false });
    expect(parseFlags(['--', '-y'])).toEqual({ full: false, yes: true, noRestore: false });
    expect(parseFlags(['--full', '--no-restore'])).toEqual({
      full: true,
      yes: false,
      noRestore: true,
    });
  });

  it('resolvePaths stays inside rootDir and rejects escapes', () => {
    const root = makeTempRoot();
    const resolved = resolvePaths(root, RAW_TIERS);
    for (const entry of resolved) expect(entry.abs.startsWith(root)).toBe(true);
    expect(() => resolvePaths(root, [{ name: '../outside', tier: 2 }])).toThrow(
      PathEscapesRootError,
    );
  });

  it('resolvePaths rejects a symbolic-link ancestor pointing outside rootDir', () => {
    const root = makeTempDir();
    const outside = makeTempRoot();
    try {
      symlinkSync(outside, join(root, 'reticulum-sidecar'), 'dir');
    } catch {
      return; // symlinks unavailable on this platform
    }
    expect(() => resolvePaths(root, [{ name: 'reticulum-sidecar/target', tier: 2 }])).toThrow(
      /symlink ancestor/,
    );
  });

  it('filterPaths: shallow keeps tier 1 only', () => {
    const resolved = resolvePaths(makeTempRoot(), RAW_TIERS);
    expect(filterPaths(false, resolved).map((e) => e.tier)).toEqual([1, 1]);
    expect(filterPaths(true, resolved).map((e) => e.tier)).toEqual([1, 1, 2, 2]);
  });

  it('pathExists treats symlinks (including dangling) as present; ENOENT is absent', () => {
    const root = makeTempDir();
    expect(pathExists(join(root, 'missing'))).toBe(false);
    mkdirSync(join(root, 'real'), { recursive: true });
    expect(pathExists(join(root, 'real'))).toBe(true);
    try {
      symlinkSync(join(root, 'real', 'nope'), join(root, 'dangling'), 'dir');
    } catch {
      return; // symlinks unavailable
    }
    expect(existsSync(join(root, 'dangling'))).toBe(false);
    expect(pathExists(join(root, 'dangling'))).toBe(true);
  });

  it('planReinstall only triggers when a tier-2 path exists', () => {
    const none = resolvePaths(makeTempRoot(), RAW_TIERS);
    expect(planReinstall(true, none)).toEqual({ install: false, sidecar: false, packs: false });

    mkdirSync(join(makeTempRoot(), 'node_modules'), { recursive: true });
    const present = resolvePaths(tempRoots[tempRoots.length - 1], RAW_TIERS);
    expect(planReinstall(true, present)).toEqual({ install: true, sidecar: true, packs: false });
  });

  it('planReinstall restores translation packs only when the pack cache existed', () => {
    const root = makeTempRoot();
    mkdirSync(join(root, 'node_modules'), { recursive: true });
    mkdirSync(join(root, '.cache/translation-packs'), { recursive: true });
    const raw = [...RAW_TIERS, { name: '.cache/translation-packs', tier: 2 }];
    expect(planReinstall(true, resolvePaths(root, raw))).toEqual({
      install: true,
      sidecar: true,
      packs: true,
    });
    expect(planReinstall(false, resolvePaths(root, raw)).packs).toBe(false);
  });

  it('planReinstall treats a dangling tier-2 symlink as present', () => {
    const root = makeTempDir();
    try {
      symlinkSync(join(root, 'missing-target'), join(root, 'node_modules'), 'dir');
    } catch {
      return; // symlinks unavailable
    }
    const present = resolvePaths(root, RAW_TIERS);
    expect(planReinstall(true, present).install).toBe(true);
  });

  it('printPlan writes the full plan to the supplied stream', () => {
    const lines = [];
    const out = {
      write(s) {
        lines.push(s);
      },
    };
    printPlan(out, true, [{ name: 'node_modules' }], { install: true, sidecar: true, packs: true });
    expect(lines.join('')).toContain('  - pnpm run setup:translation-packs');
    expect(lines.join('')).toContain('This will remove:');
    expect(lines.join('')).toContain('  - node_modules');
    expect(lines.join('')).toContain('  - pnpm run reticulum:sidecar:build');
    expect(lines.join('')).not.toContain('clone-ratspeak-stack');
  });

  it('runCmd routes through the shell on win32 and not on other platforms', () => {
    const win = [];
    const code = runCmd(['pnpm', 'install'], '/cwd', 'win32', (cmd, args, opts) => {
      win.push({ cmd, args, opts });
      return { status: 0 };
    });
    expect(code).toBe(0);
    expect(win).toHaveLength(1);
    expect(win[0].cmd).toBe('pnpm');
    expect(win[0].opts.shell).toBe(true);

    const unix = [];
    runCmd(['pnpm', 'install'], '/cwd', 'darwin', (cmd, args, opts) => {
      unix.push(opts);
      return { status: 0 };
    });
    expect(unix[0].shell).toBe(false);
  });

  it('confirmProceed: explicit y confirms, n/empty aborts, non-TTY aborts, --yes confirms', async () => {
    expect(await confirmProceed(readableTty('y\n'), silent, false)).toBe(true);
    expect(await confirmProceed(readableTty('Y\n'), silent, false)).toBe(true);
    expect(await confirmProceed(readableTty('n\n'), silent, false)).toBe(false);
    expect(await confirmProceed(Readable.from(''), silent, false)).toBe(false);
    expect(await confirmProceed(Readable.from(''), silent, true)).toBe(true);
  });

  it('skips symlinked .rsstack targets without aborting other cleanup', async () => {
    const root = makeTempDir();
    const outside = makeTempRoot();
    mkdirSync(join(outside, 'rsReticulum/target'), { recursive: true });
    writeFileSync(join(outside, 'rsReticulum/target/artifact'), 'keep');
    mkdirSync(join(root, 'dist'), { recursive: true });
    writeFileSync(join(root, 'dist/bundle.js'), 'x');
    try {
      symlinkSync(outside, join(root, '.rsstack'), 'dir');
    } catch {
      return; // symlinks unavailable on this platform
    }
    const out = [];
    const run = () => {
      throw new Error('no reinstall expected for shallow');
    };

    const result = await runClean(root, ['-y'], {
      stdin: process.stdin,
      stdout: { write: (s) => out.push(s) },
      run,
    });

    expect(result.removed).toEqual(['dist']);
    expect(existsSync(join(root, 'dist'))).toBe(false);
    expect(existsSync(join(outside, 'rsReticulum/target/artifact'))).toBe(true);
    expect(out.join('')).toContain('skipping .rsstack/rsReticulum/target (symlink ancestor)');
  });

  it('shallow clean (-y) removes tier 1, keeps node_modules and unlisted files', async () => {
    const root = makeTempRoot();
    mkdirSync(join(root, 'dist'), { recursive: true });
    mkdirSync(join(root, 'dist-electron'), { recursive: true });
    writeFileSync(join(root, 'dist', 'bundle.js'), 'x');
    mkdirSync(join(root, 'node_modules'), { recursive: true });
    writeFileSync(join(root, 'docs.md'), 'keep');
    const run = () => {
      throw new Error('no reinstall expected for shallow');
    };

    const result = await runClean(root, ['-y'], { stdin: process.stdin, stdout: silent, run });

    expect(result.reinstalled).toBe(false);
    expect(result.removed.sort()).toEqual(['dist', 'dist-electron']);
    expect(existsSync(join(root, 'dist'))).toBe(false);
    expect(existsSync(join(root, 'node_modules'))).toBe(true);
    expect(existsSync(join(root, 'docs.md'))).toBe(true);
  });

  it('aborts without deleting when stdin is not a TTY and no -y', async () => {
    const root = makeTempDir();
    mkdirSync(join(root, 'dist'), { recursive: true });
    const run = () => {
      throw new Error('no reinstall expected');
    };

    const result = await runClean(root, [], { stdin: Readable.from(''), stdout: silent, run });

    expect(result).toEqual({ removed: [], reinstalled: false });
    expect(existsSync(join(root, 'dist'))).toBe(true);
  });

  it('aborts (nothing removed) when the user answers n', async () => {
    const root = makeTempDir();
    mkdirSync(join(root, 'dist'), { recursive: true });
    const run = () => {
      throw new Error('no reinstall expected');
    };

    const result = await runClean(root, [], { stdin: readableTty('n\n'), stdout: silent, run });

    expect(result).toEqual({ removed: [], reinstalled: false });
    expect(existsSync(join(root, 'dist'))).toBe(true);
  });

  it('full clean removes tier 1 + tier 2 and reinstalls when tier 2 was present', async () => {
    const root = makeTempDir();
    mkdirSync(join(root, 'dist'), { recursive: true });
    mkdirSync(join(root, 'node_modules'), { recursive: true });
    const calls = [];
    const run = (cmd) => {
      calls.push(cmd.join(' '));
      return 0;
    };

    const result = await runClean(root, ['--full', '-y'], {
      stdin: process.stdin,
      stdout: silent,
      run,
    });

    expect(result.reinstalled).toBe(true);
    expect(result.removed.sort()).toEqual(['dist', 'node_modules']);
    expect(calls).toEqual(['pnpm install', 'pnpm run reticulum:sidecar:build']);
  });

  it('shallow clean removes nested .rsstack target dirs and keeps checkout metadata', async () => {
    const root = makeTempDir();
    mkdirSync(join(root, '.rsstack/rsReticulum/target'), { recursive: true });
    mkdirSync(join(root, '.rsstack/rsNomad/target'), { recursive: true });
    mkdirSync(join(root, '.rsstack/rsReticulum/.git'), { recursive: true });
    mkdirSync(join(root, '.rsstack/lrgp-rs'), { recursive: true });
    writeFileSync(join(root, '.rsstack/lrgp-rs/Cargo.lock'), 'lock');
    const run = () => {
      throw new Error('no reinstall expected for shallow');
    };

    const result = await runClean(root, ['-y'], { stdin: process.stdin, stdout: silent, run });

    expect(result.removed.sort()).toEqual([
      '.rsstack/rsNomad/target',
      '.rsstack/rsReticulum/target',
    ]);
    expect(existsSync(join(root, '.rsstack/rsReticulum/.git'))).toBe(true);
    // No .git in the lrgp-rs checkout: tracking status is unknown, so the lockfile stays.
    expect(existsSync(join(root, '.rsstack/lrgp-rs/Cargo.lock'))).toBe(true);
  });

  it('shallow clean deletes .rsstack/lrgp-rs/Cargo.lock when Git confirms it is untracked', async () => {
    const root = makeTempDir();
    const lrgp = join(root, '.rsstack/lrgp-rs');
    mkdirSync(lrgp, { recursive: true });
    expect(spawnSync('git', ['init', '-q', lrgp], { encoding: 'utf8' }).status).toBe(0);
    writeFileSync(join(lrgp, 'Cargo.lock'), 'lock');
    const run = () => {
      throw new Error('no reinstall expected for shallow');
    };

    const result = await runClean(root, ['-y'], { stdin: process.stdin, stdout: silent, run });

    expect(result.removed).toEqual(['.rsstack/lrgp-rs/Cargo.lock']);
    expect(existsSync(join(lrgp, 'Cargo.lock'))).toBe(false);
  });

  it('shallow clean preserves .rsstack/lrgp-rs/Cargo.lock when Git tracks it', async () => {
    const root = makeTempDir();
    const lrgp = join(root, '.rsstack/lrgp-rs');
    mkdirSync(lrgp, { recursive: true });
    expect(spawnSync('git', ['init', '-q', lrgp], { encoding: 'utf8' }).status).toBe(0);
    writeFileSync(join(lrgp, 'Cargo.lock'), 'lock');
    expect(spawnSync('git', ['-C', lrgp, 'add', 'Cargo.lock'], { encoding: 'utf8' }).status).toBe(
      0,
    );
    const run = () => {
      throw new Error('no reinstall expected for shallow');
    };

    const result = await runClean(root, ['-y'], { stdin: process.stdin, stdout: silent, run });

    expect(result.removed).toEqual([]);
    expect(existsSync(join(lrgp, 'Cargo.lock'))).toBe(true);
  });

  it('isConfirmedUntracked preserves the lockfile when tracking status is unknown', () => {
    const root = makeTempDir();
    const checkout = join(root, '.rsstack/lrgp-rs');
    mkdirSync(join(checkout, '.git'), { recursive: true });
    const lockPath = join(checkout, 'Cargo.lock');

    expect(
      isConfirmedUntracked(lockPath, () => {
        throw new Error('git unavailable');
      }),
    ).toBe(false);
    expect(
      isConfirmedUntracked(lockPath, () => ({ error: new Error('ENOENT'), status: null })),
    ).toBe(false);
    expect(isConfirmedUntracked(lockPath, () => ({ status: 0 }))).toBe(false);
    expect(isConfirmedUntracked(lockPath, () => ({ status: 128 }))).toBe(false);
    expect(isConfirmedUntracked(lockPath, () => ({ status: 1 }))).toBe(true);
  });

  it('isConfirmedUntracked ignores inherited Git index overrides pointing elsewhere', () => {
    const root = makeTempDir();
    const checkout = join(root, '.rsstack/lrgp-rs');
    mkdirSync(checkout, { recursive: true });
    expect(spawnSync('git', ['init', '-q', checkout], { encoding: 'utf8' }).status).toBe(0);
    const lockPath = join(checkout, 'Cargo.lock');
    writeFileSync(lockPath, 'lock');
    expect(
      spawnSync('git', ['-C', checkout, 'add', 'Cargo.lock'], { encoding: 'utf8' }).status,
    ).toBe(0);

    // A separate empty index has no Cargo.lock entry; the probe must ignore it and still
    // read the checkout's own index, where Cargo.lock is tracked.
    const alternateIndex = join(root, 'alternate-index');
    const alternateEnv = { ...process.env, GIT_INDEX_FILE: alternateIndex };
    expect(
      spawnSync('git', ['-C', checkout, 'read-tree', '--empty'], {
        encoding: 'utf8',
        env: alternateEnv,
      }).status,
    ).toBe(0);
    expect(
      spawnSync('git', ['-C', checkout, 'ls-files', '--error-unmatch', '--', 'Cargo.lock'], {
        encoding: 'utf8',
        env: alternateEnv,
      }).status,
    ).toBe(1);

    expect(isConfirmedUntracked(lockPath, spawnSync, alternateEnv)).toBe(false);
  });

  it('isConfirmedUntracked strips inherited Git env overrides from the probe', () => {
    const root = makeTempDir();
    const checkout = join(root, '.rsstack/lrgp-rs');
    mkdirSync(join(checkout, '.git'), { recursive: true });
    const lockPath = join(checkout, 'Cargo.lock');
    const calls = [];

    const result = isConfirmedUntracked(
      lockPath,
      (cmd, args, opts) => {
        calls.push({ cmd, args, opts });
        return { status: 1 };
      },
      {
        PATH: process.env.PATH,
        GIT_INDEX_FILE: '/elsewhere/index',
        GIT_DIR: '/elsewhere/git',
        git_work_tree: '/elsewhere/worktree',
      },
    );

    expect(result).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].cmd).toBe('git');
    expect(calls[0].args.slice(0, 2)).toEqual(['-C', checkout]);
    expect(calls[0].opts.env.GIT_INDEX_FILE).toBeUndefined();
    expect(calls[0].opts.env.GIT_DIR).toBeUndefined();
    expect(calls[0].opts.env.git_work_tree).toBeUndefined();
    expect(calls[0].opts.env.PATH).toBe(process.env.PATH);
  });

  it('full clean preserves the .rsstack workspace while removing target dirs', async () => {
    const root = makeTempDir();
    mkdirSync(join(root, '.rsstack/rsReticulum/target'), { recursive: true });
    mkdirSync(join(root, '.rsstack/rsReticulum/.git'), { recursive: true });
    writeFileSync(join(root, '.rsstack/RESOLVED_SHAS.txt'), 'shas');
    mkdirSync(join(root, 'node_modules'), { recursive: true });
    const calls = [];
    const run = (cmd) => {
      calls.push(cmd.join(' '));
      return 0;
    };

    const result = await runClean(root, ['--full', '-y'], {
      stdin: process.stdin,
      stdout: silent,
      run,
    });

    expect(result.removed.sort()).toEqual(['.rsstack/rsReticulum/target', 'node_modules']);
    expect(existsSync(join(root, '.rsstack/rsReticulum/.git'))).toBe(true);
    expect(existsSync(join(root, '.rsstack/RESOLVED_SHAS.txt'))).toBe(true);
    expect(calls).toEqual(['pnpm install', 'pnpm run reticulum:sidecar:build']);
  });

  it('shallow clean removes generated docs, helpers, fixtures, and caches', async () => {
    const root = makeTempDir();
    const generated = [
      'coverage-json',
      '.vitest',
      '.fallow',
      'meta.json',
      'site',
      'docs/contributing.md',
      'docs/install.md',
      'docs/features.md',
      '__pycache__',
      'scripts/semgrep-tests-run',
      'flatpak/generated-sources.json',
      'flatpak/pnpm-lock.project.yaml',
      'flatpak/ci-build-info.json',
      'resources/SCHEMA-UPGRADE.txt',
      'READ-ME-FIRST-test-build.md',
      'resources/ai-helper/staged',
      'resources/ai-helper/.swift-cache',
      'native/ai/mlx/.build',
      'native/ai/windows/obj',
      '.cache/flatpak-node-venv',
      '.cache/tsconfig.tsbuildinfo',
      '.cache/translation-runtime',
    ];
    for (const rel of generated) {
      mkdirSync(join(root, dirname(rel)), { recursive: true });
      writeFileSync(join(root, rel), 'generated');
    }
    mkdirSync(join(root, 'resources/ai-helper'), { recursive: true });
    writeFileSync(join(root, 'resources/ai-helper/README.md'), 'keep');
    const run = () => {
      throw new Error('no reinstall expected for shallow');
    };

    const result = await runClean(root, ['-y'], { stdin: process.stdin, stdout: silent, run });

    expect(result.removed.sort()).toEqual([...generated].sort());
    for (const rel of generated) expect(existsSync(join(root, rel))).toBe(false);
    expect(existsSync(join(root, 'resources/ai-helper/README.md'))).toBe(true);
  });

  it('preserves local code-intel indexes, tool state, and checked-in linter config', async () => {
    const root = makeTempRoot();
    const preserved = [
      '.codegraph/codegraph.db',
      '.codegraph/daemon.sock',
      'graphify-out/graph.json',
      '.hermes/state.json',
      '.ori/state.json',
      '.rtk/state.json',
      '.cursor/mcp.json',
      '.claude/settings.json',
      '.semgrep.yml',
      'sgconfig.yml',
      'rules/example.yml',
      'rule-tests/example-test.yml',
      'scripts/semgrep-tests/example.fixture.txt',
      'reticulum-sidecar/reticulum-config/identity.db',
    ];
    for (const rel of preserved) {
      mkdirSync(join(root, dirname(rel)), { recursive: true });
      writeFileSync(join(root, rel), 'keep');
    }
    mkdirSync(join(root, 'dist'), { recursive: true });
    mkdirSync(join(root, 'scripts/semgrep-tests-run'), { recursive: true });
    const run = () => {
      throw new Error('no reinstall expected for shallow');
    };

    const shallow = await runClean(root, ['-y'], {
      stdin: process.stdin,
      stdout: silent,
      run,
    });

    expect(shallow.removed.sort()).toEqual(['dist', 'scripts/semgrep-tests-run']);
    for (const rel of preserved) expect(existsSync(join(root, rel))).toBe(true);

    mkdirSync(join(root, 'dist'), { recursive: true });
    mkdirSync(join(root, 'scripts/semgrep-tests-run'), { recursive: true });
    mkdirSync(join(root, 'node_modules'), { recursive: true });
    const calls = [];
    const full = await runClean(root, ['--full', '-y'], {
      stdin: process.stdin,
      stdout: silent,
      run: (cmd) => {
        calls.push(cmd.join(' '));
        return 0;
      },
    });

    expect(full.removed.sort()).toEqual(['dist', 'node_modules', 'scripts/semgrep-tests-run']);
    expect(calls).toEqual(['pnpm install', 'pnpm run reticulum:sidecar:build']);
    for (const rel of preserved) expect(existsSync(join(root, rel))).toBe(true);
  });

  it('--no-restore removes tier 1 + tier 2 without restoring the environment', async () => {
    const root = makeTempDir();
    mkdirSync(join(root, 'dist'), { recursive: true });
    mkdirSync(join(root, 'node_modules'), { recursive: true });
    mkdirSync(join(root, '.rsstack/rsReticulum/.git'), { recursive: true });
    const calls = [];
    const run = (cmd) => {
      calls.push(cmd.join(' '));
      return 0;
    };

    const result = await runClean(root, ['--full', '--yes', '--no-restore'], {
      stdin: process.stdin,
      stdout: silent,
      run,
    });

    expect(result.reinstalled).toBe(false);
    expect(result.removed.sort()).toEqual(['dist', 'node_modules']);
    expect(existsSync(join(root, '.rsstack/rsReticulum/.git'))).toBe(true);
    expect(calls).toEqual([]);
  });

  it('shallow clean removes the translation runtime bundle but keeps the downloaded packs', async () => {
    const root = makeTempDir();
    mkdirSync(join(root, '.cache/translation-runtime'), { recursive: true });
    mkdirSync(join(root, '.cache/translation-packs'), { recursive: true });
    const run = () => {
      throw new Error('no reinstall expected');
    };
    const result = await runClean(root, ['-y'], { stdin: process.stdin, stdout: silent, run });
    expect(result.removed).toEqual(['.cache/translation-runtime']);
    expect(existsSync(join(root, '.cache/translation-packs'))).toBe(true);
  });

  it('full clean removes the packs and re-downloads them after pnpm install', async () => {
    const root = makeTempDir();
    mkdirSync(join(root, 'node_modules'), { recursive: true });
    mkdirSync(join(root, '.cache/translation-packs'), { recursive: true });
    mkdirSync(join(root, '.cache/translation-runtime'), { recursive: true });
    const calls = [];
    const run = (cmd) => {
      calls.push(cmd.join(' '));
      return 0;
    };
    const result = await runClean(root, ['--full', '-y'], {
      stdin: process.stdin,
      stdout: silent,
      run,
    });
    expect(result.removed.sort()).toEqual([
      '.cache/translation-packs',
      '.cache/translation-runtime',
      'node_modules',
    ]);
    expect(calls).toEqual([
      'pnpm install',
      'pnpm run setup:translation-packs',
      'pnpm run reticulum:sidecar:build',
    ]);
  });

  it('a failed pack re-download warns but still rebuilds the sidecar', async () => {
    const root = makeTempDir();
    mkdirSync(join(root, 'node_modules'), { recursive: true });
    mkdirSync(join(root, '.cache/translation-packs'), { recursive: true });
    const calls = [];
    const run = (cmd) => {
      calls.push(cmd.join(' '));
      return cmd[2] === 'setup:translation-packs' ? 1 : 0;
    };
    const out = [];
    const result = await runClean(root, ['--full', '-y'], {
      stdin: process.stdin,
      stdout: { write: (s) => out.push(s) },
      run,
    });
    expect(result.reinstalled).toBe(true);
    expect(calls).toContain('pnpm run reticulum:sidecar:build');
    expect(out.join('')).toContain('translation packs were not restored');
  });

  it('full clean throws RESTORE_FAILED when pnpm install fails, preserving removed state', async () => {
    const root = makeTempDir();
    mkdirSync(join(root, 'node_modules'), { recursive: true });
    const run = () => 1;

    await expect(
      runClean(root, ['--full', '-y'], { stdin: process.stdin, stdout: silent, run }),
    ).rejects.toMatchObject({ code: 'RESTORE_FAILED', removed: ['node_modules'] });
  });

  it('full clean throws RESTORE_FAILED when the sidecar rebuild fails, preserving removed state', async () => {
    const root = makeTempDir();
    mkdirSync(join(root, 'node_modules'), { recursive: true });
    const calls = [];
    const run = (cmd) => {
      calls.push(cmd.join(' '));
      return cmd[0] === 'pnpm' && cmd[2] === 'reticulum:sidecar:build' ? 1 : 0;
    };

    await expect(
      runClean(root, ['--full', '-y'], { stdin: process.stdin, stdout: silent, run }),
    ).rejects.toMatchObject({ code: 'RESTORE_FAILED', removed: ['node_modules'] });
    expect(calls).toEqual(['pnpm install', 'pnpm run reticulum:sidecar:build']);
  });

  it('does not reinstall when nothing existed to clean', async () => {
    const root = makeTempDir();
    const calls = [];
    const run = (cmd) => {
      calls.push(cmd.join(' '));
      return 0;
    };

    const result = await runClean(root, ['--full', '-y'], {
      stdin: process.stdin,
      stdout: silent,
      run,
    });

    expect(result.removed).toEqual([]);
    expect(result.reinstalled).toBe(false);
    expect(calls).toEqual([]);
  });

  function makeTempDir() {
    return makeTempRoot();
  }
});
