// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import {
  appendCodeqlWorkflowTestIfNeeded,
  appendDiscoveredPathReaderTests,
  appendFlakeStackPinsTestIfNeeded,
  appendFlatpakWorkflowTestsIfNeeded,
  appendServiceAnnouncementFeedTestIfNeeded,
  appendSettingsSearchEntriesLoaderTestIfNeeded,
  appendSettingsSearchGuardTestsIfNeeded,
  appendSidecarRouteDocsTestIfNeeded,
  appendSourceReaderContractTestsIfNeeded,
  appendWorkflowPolicyTestsIfNeeded,
  CODEQL_WORKFLOW_TEST_PATH,
  expandWithSiblingTests,
  FLAKE_STACK_PINS_TEST_PATH,
  FLATPAK_WORKFLOW_TEST_PATHS,
  HOOK_VITEST_TEST_TIMEOUT_MS,
  isForceFullSuitePath,
  isManifestOnlyCommit,
  pickProjects,
  planPrecommitTests,
  resolveNodeOnlyMaxWorkers,
  runPrecommitTests,
  runVitestArgv,
  SCORECARD_WORKFLOW_TEST_PATH,
  SERVICE_ANNOUNCEMENT_FEED_TEST_PATH,
  SETTINGS_SEARCH_ENTRIES_LOADER_TEST_PATH,
  SETTINGS_SEARCH_GUARD_TEST_PATHS,
  shouldForceFullSuite,
  SIDECAR_ROUTE_DOCS_TEST_PATH,
  WORKFLOW_PERMISSIONS_TEST_PATH,
} from './precommit-tests.mjs';

describe('precommit-tests force-full', () => {
  it('detects vitest harness and lockfile', () => {
    expect(isForceFullSuitePath('vitest.harness.ts')).toBe(true);
    expect(isForceFullSuitePath('vitest.harness.mts')).toBe(true);
    expect(isForceFullSuitePath('vitest.config.ts')).toBe(true);
    expect(isForceFullSuitePath('vitest.config.mts')).toBe(true);
    expect(isForceFullSuitePath('package.json')).toBe(true);
    expect(isForceFullSuitePath('pnpm-lock.yaml')).toBe(true);
    expect(isForceFullSuitePath('src/renderer/vitest.setup.ts')).toBe(true);
    expect(isForceFullSuitePath('scripts/lib/test-path-readers.mjs')).toBe(true);
    expect(isForceFullSuitePath('src/shared/appTagline.ts')).toBe(false);
    expect(isForceFullSuitePath('src/preload/index.ts')).toBe(false);
  });

  it('plans full suite when lockfile staged', () => {
    const plan = planPrecommitTests(['pnpm-lock.yaml', 'README.md']);
    expect(plan.mode).toBe('full');
  });

  it('plans full suite when the test-path reader helper changes', () => {
    expect(planPrecommitTests(['scripts/lib/test-path-readers.mjs']).mode).toBe('full');
  });
});

describe('precommit-tests skip', () => {
  it('skips docs-only staged sets', () => {
    const plan = planPrecommitTests(['docs/ci-cd.md', 'README.md']);
    expect(plan.mode).toBe('skip');
    expect(plan.relatedPaths).toEqual([]);
  });
});

describe('precommit-tests source-reading contract guards', () => {
  it('appends the log-service contract test when log-service.ts is staged', () => {
    const plan = planPrecommitTests(['src/main/log-service.ts']);
    expect(plan.relatedPaths).toContain('src/main/log-service.contract.test.ts');
  });

  it('appends the window lifecycle contract test when index.ts is staged', () => {
    const plan = planPrecommitTests(['src/main/index.ts']);
    expect(plan.relatedPaths).toContain('src/main/index.window-lifecycle.test.ts');
  });

  it('appends the Linux pairing deadline guard when linux_pairing.rs is staged', () => {
    const plan = planPrecommitTests(['reticulum-sidecar/src/gatt/linux_pairing.rs']);
    expect(plan.relatedPaths).toContain('src/architecture/linuxPairingDeadlines.test.ts');
  });

  it('appends the live-map E2E copy contract when the spec or pop-out chrome is staged', () => {
    expect(planPrecommitTests(['e2e/live-map-window.spec.ts']).relatedPaths).toContain(
      'src/renderer/lib/map/liveMapWindowE2eCopy.contract.test.ts',
    );
    expect(
      planPrecommitTests(['src/renderer/components/map/LiveMapWindow.tsx']).relatedPaths,
    ).toContain('src/renderer/lib/map/liveMapWindowE2eCopy.contract.test.ts');
    expect(
      planPrecommitTests(['src/renderer/components/map/LiveTrafficWindowSlot.tsx']).relatedPaths,
    ).toContain('src/renderer/lib/map/liveMapWindowE2eCopy.contract.test.ts');
  });

  it('leaves unrelated staged paths alone', () => {
    expect(
      appendSourceReaderContractTestsIfNeeded(['src/main/other.ts'], ['src/main/other.ts']),
    ).toEqual(['src/main/other.ts']);
  });
});

describe('precommit-tests relative path reader discovery', () => {
  it('finds contract tests that read a staged source by relative path', () => {
    expect(
      appendDiscoveredPathReaderTests(['src/main/tak-server-manager.ts'], [], () => {}),
    ).toContain('src/renderer/runtime/auditHardening.contract.test.ts');
  });

  it('keeps the planned tests when discovery finds no additional readers', () => {
    expect(
      appendDiscoveredPathReaderTests(
        ['src/main/database.ts'],
        ['src/main/database.test.ts'],
        () => {},
      ),
    ).toContain('src/main/database.test.ts');
  });

  it('returns null when the test source listing fails', () => {
    expect(
      appendDiscoveredPathReaderTests(
        ['src/main/database.ts'],
        ['src/main/database.test.ts'],
        () => {},
        () => null,
      ),
    ).toBeNull();
  });
});

describe('precommit-tests manifest-only fast path', () => {
  it('recognizes dependency manifests and the flatpak manifest the pnpm sync re-stages', () => {
    expect(isManifestOnlyCommit(['package.json', 'pnpm-lock.yaml'])).toBe(true);
    expect(isManifestOnlyCommit(['package.json', 'org.coloradomesh.MeshClient.yml'])).toBe(true);
    expect(
      isManifestOnlyCommit([
        'package.json',
        'pnpm-lock.yaml',
        'org.coloradomesh.MeshClient.yml',
        'flatpak/org.coloradomesh.MeshClient.metainfo.xml',
      ]),
    ).toBe(true);
    expect(isManifestOnlyCommit(['package.json', 'src/main/index.ts'])).toBe(false);
    expect(isManifestOnlyCommit(['package.json', 'README.md'])).toBe(false);
    expect(isManifestOnlyCommit([])).toBe(false);
  });

  it('skips Vitest for a pure dependency bump', () => {
    const plan = planPrecommitTests(['package.json', 'pnpm-lock.yaml']);
    expect(plan.mode).toBe('skip');
    expect(plan.relatedPaths).toEqual([]);
  });

  it('still forces the full suite when source is staged alongside manifests', () => {
    expect(planPrecommitTests(['package.json', 'src/main/index.ts']).mode).toBe('full');
  });

  it('explains the manifest-only skip in the log line', () => {
    const lines = [];
    const status = runPrecommitTests(['package.json', 'pnpm-lock.yaml'], {
      log: (msg) => lines.push(msg),
      spawnSyncFn: () => {
        throw new Error('vitest should not spawn for a manifest-only commit');
      },
    });
    expect(status).toBe(0);
    expect(lines.join('\n')).toContain('manifest-only commit');
  });
});

describe('precommit-tests related planning', () => {
  it('appends co-located sibling tests when present', () => {
    const fakeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'precommit-tests-sib-'));
    try {
      const libDir = path.join(fakeRoot, 'src', 'renderer', 'lib');
      fs.mkdirSync(libDir, { recursive: true });
      fs.writeFileSync(path.join(libDir, 'foo.ts'), '');
      fs.writeFileSync(path.join(libDir, 'foo.test.ts'), '');

      const expanded = expandWithSiblingTests(['src/renderer/lib/foo.ts'], {
        root: fakeRoot,
        existsSync: (p) => fs.existsSync(p),
      });
      expect(expanded).toEqual(['src/renderer/lib/foo.test.ts', 'src/renderer/lib/foo.ts']);
    } finally {
      fs.rmSync(fakeRoot, { recursive: true, force: true });
    }
  });

  it('picks main only for shared/main/scripts paths', () => {
    expect(pickProjects(['src/shared/appTagline.ts', 'src/shared/appTagline.test.ts'])).toEqual([
      'main',
    ]);
    expect(pickProjects(['src/main/database.ts'])).toEqual(['main']);
    expect(pickProjects(['scripts/precommit-tests.mjs'])).toEqual(['main']);
  });

  it('picks renderer projects for lib paths (not main)', () => {
    expect(pickProjects(['src/renderer/lib/appTabMappings.ts'])).toEqual([
      'renderer-logic',
      'renderer-ui',
    ]);
  });

  it('plans related for a main source file', () => {
    const plan = planPrecommitTests(['src/main/foo.ts']);
    expect(plan.mode).toBe('related');
    expect(plan.projects).toEqual(['main']);
    expect(plan.relatedPaths).toContain('src/main/foo.ts');
    expect(plan.relatedPaths).toContain('src/architecture/sourcePolicy.test.ts');
  });

  it('appends source-policy test for renderer staged files and includes main project', () => {
    const plan = planPrecommitTests(['src/renderer/components/ChatPanel.tsx']);
    expect(plan.mode).toBe('related');
    expect(plan.relatedPaths).toContain('src/architecture/sourcePolicy.test.ts');
    expect(plan.projects).toContain('main');
  });

  it('picks main for architecture paths', () => {
    expect(pickProjects(['src/architecture/sourcePolicy.test.ts'])).toEqual(['main']);
  });

  it.each(['docs/reticulum-sidecar-ipc.md', 'reticulum-sidecar/src/api/mod.rs'])(
    'runs the sidecar route/doc guard when only %s is staged',
    (input) => {
      const plan = planPrecommitTests([input]);
      expect(plan.mode).toBe('related');
      expect(plan.relatedPaths).toEqual([SIDECAR_ROUTE_DOCS_TEST_PATH]);
      expect(plan.projects).toEqual(['main']);
    },
  );

  it('does not append the sidecar route/doc guard for unrelated docs', () => {
    expect(appendSidecarRouteDocsTestIfNeeded(['docs/reticulum.md'], ['src/main/foo.ts'])).toEqual([
      'src/main/foo.ts',
    ]);
  });

  it('does not duplicate the sidecar route/doc guard', () => {
    expect(
      appendSidecarRouteDocsTestIfNeeded(
        ['docs/reticulum-sidecar-ipc.md'],
        [SIDECAR_ROUTE_DOCS_TEST_PATH],
      ),
    ).toEqual([SIDECAR_ROUTE_DOCS_TEST_PATH]);
  });
});

describe('precommit-tests service announcements feed', () => {
  it('runs the feed validation test for a JSON-only feed commit', () => {
    const plan = planPrecommitTests(['announcements/announcements.json']);
    expect(plan.mode).toBe('related');
    expect(plan.relatedPaths).toEqual([SERVICE_ANNOUNCEMENT_FEED_TEST_PATH]);
    expect(plan.projects).toEqual(['main']);
  });

  it('does not append the test for unrelated staged paths or duplicate it', () => {
    expect(appendServiceAnnouncementFeedTestIfNeeded(['README.md'], [])).toEqual([]);
    expect(
      appendServiceAnnouncementFeedTestIfNeeded(
        ['announcements/announcements.json'],
        [SERVICE_ANNOUNCEMENT_FEED_TEST_PATH],
      ),
    ).toEqual([SERVICE_ANNOUNCEMENT_FEED_TEST_PATH]);
  });
});

describe('precommit-tests flake stack pins guard', () => {
  it.each(['flake.nix', 'reticulum-sidecar/ratspeak-stack-pins.env'])(
    'runs the flake guard for a %s-only commit',
    (staged) => {
      const plan = planPrecommitTests([staged]);
      expect(plan.mode).toBe('related');
      expect(plan.relatedPaths).toEqual([FLAKE_STACK_PINS_TEST_PATH]);
      expect(plan.projects).toEqual(['main']);
    },
  );

  it('runs flake and overlay apply-list guards for overlay list only', () => {
    const plan = planPrecommitTests(['scripts/lib/ratspeak-overlay-apply-list.sh']);
    expect(plan.mode).toBe('related');
    expect(plan.relatedPaths).toEqual([
      'scripts/ensure-rsReticulum-patches.test.mjs',
      FLAKE_STACK_PINS_TEST_PATH,
      'scripts/lib/ratspeak-overlay-apply-list.test.mjs',
    ]);
    expect(plan.projects).toEqual(['main']);
  });

  it('does not append the test for unrelated staged paths or duplicate it', () => {
    expect(appendFlakeStackPinsTestIfNeeded(['README.md', 'flake.lock'], [])).toEqual([]);
    expect(appendFlakeStackPinsTestIfNeeded(['flake.nix'], [FLAKE_STACK_PINS_TEST_PATH])).toEqual([
      FLAKE_STACK_PINS_TEST_PATH,
    ]);
  });
});

describe('precommit-tests CodeQL workflow contract', () => {
  it('runs the workflow contract test when codeql.yaml is staged', () => {
    expect(appendCodeqlWorkflowTestIfNeeded(['.github/workflows/codeql.yaml'], [])).toEqual([
      CODEQL_WORKFLOW_TEST_PATH,
    ]);
    expect(appendCodeqlWorkflowTestIfNeeded(['.github\\workflows\\codeql.yaml'], [])).toEqual([
      CODEQL_WORKFLOW_TEST_PATH,
    ]);
  });

  it('leaves unrelated paths and existing related tests alone', () => {
    expect(appendCodeqlWorkflowTestIfNeeded(['README.md'], [])).toEqual([]);
    expect(
      appendCodeqlWorkflowTestIfNeeded(
        ['.github/workflows/codeql.yaml'],
        [CODEQL_WORKFLOW_TEST_PATH, 'scripts/a.test.mjs'],
      ),
    ).toEqual(['scripts/a.test.mjs', CODEQL_WORKFLOW_TEST_PATH]);
  });
});

describe('precommit-tests Flatpak workflow contracts', () => {
  it('runs the Flatpak contract tests when flatpak.yaml is staged', () => {
    expect(appendFlatpakWorkflowTestsIfNeeded(['.github/workflows/flatpak.yaml'], [])).toEqual(
      [...FLATPAK_WORKFLOW_TEST_PATHS].sort(),
    );
    expect(appendFlatpakWorkflowTestsIfNeeded(['.github\\workflows\\flatpak.yaml'], [])).toEqual(
      [...FLATPAK_WORKFLOW_TEST_PATHS].sort(),
    );
  });

  it('plans the Flatpak contract tests for a workflow-only commit', () => {
    const plan = planPrecommitTests(['.github/workflows/flatpak.yaml']);
    expect(plan.mode).toBe('related');
    for (const testPath of FLATPAK_WORKFLOW_TEST_PATHS) {
      expect(plan.relatedPaths).toContain(testPath);
    }
    expect(plan.projects).toEqual(['main']);
  });

  it('leaves unrelated paths and existing related tests alone', () => {
    expect(appendFlatpakWorkflowTestsIfNeeded(['README.md'], [])).toEqual([]);
    expect(
      appendFlatpakWorkflowTestsIfNeeded(
        ['.github/workflows/flatpak.yaml'],
        ['scripts/a.test.mjs', FLATPAK_WORKFLOW_TEST_PATHS[0]],
      ),
    ).toEqual(['scripts/a.test.mjs', ...FLATPAK_WORKFLOW_TEST_PATHS].sort());
  });
});

describe('precommit-tests workflow policy contracts', () => {
  it('runs the permissions contract for any workflow YAML', () => {
    expect(appendWorkflowPolicyTestsIfNeeded(['.github/workflows/ci.yaml'], [])).toEqual([
      WORKFLOW_PERMISSIONS_TEST_PATH,
    ]);
    expect(appendWorkflowPolicyTestsIfNeeded(['.github\\workflows\\scorecard.yaml'], [])).toEqual(
      [WORKFLOW_PERMISSIONS_TEST_PATH, SCORECARD_WORKFLOW_TEST_PATH].sort(),
    );
  });

  it('plans workflow policy tests for a workflow-only commit', () => {
    const plan = planPrecommitTests(['.github/workflows/scorecard.yaml']);
    expect(plan.mode).toBe('related');
    expect(plan.relatedPaths).toContain(WORKFLOW_PERMISSIONS_TEST_PATH);
    expect(plan.relatedPaths).toContain(SCORECARD_WORKFLOW_TEST_PATH);
    expect(plan.projects).toEqual(['main']);
  });

  it('leaves unrelated paths and existing related tests alone', () => {
    expect(appendWorkflowPolicyTestsIfNeeded(['README.md'], [])).toEqual([]);
    expect(
      appendWorkflowPolicyTestsIfNeeded(
        ['.github/workflows/ci.yaml'],
        ['scripts/a.test.mjs', WORKFLOW_PERMISSIONS_TEST_PATH],
      ),
    ).toEqual(['scripts/a.test.mjs', WORKFLOW_PERMISSIONS_TEST_PATH]);
  });
});

describe('precommit-tests settings-search guards', () => {
  it('runs the guards when a swept component changes without touching the registry', () => {
    const plan = planPrecommitTests([
      'src/renderer/components/RoomsPanel.tsx',
      'src/renderer/lib/meshcoreRoomSyncStorage.ts',
    ]);
    expect(plan.mode).toBe('related');
    for (const testPath of SETTINGS_SEARCH_GUARD_TEST_PATHS) {
      expect(plan.relatedPaths).toContain(testPath);
    }
    expect(plan.projects).toContain('renderer-logic');
  });

  it('runs the guards for a nested component', () => {
    expect(
      appendSettingsSearchGuardTestsIfNeeded(['src/renderer/components/rrc/RrcHubBrowser.tsx'], []),
    ).toEqual([...SETTINGS_SEARCH_GUARD_TEST_PATHS].sort());
  });

  it('runs the guards when only the English locale is staged', () => {
    const plan = planPrecommitTests(['src/renderer/locales/en/translation.json']);
    expect(plan.mode).toBe('related');
    expect(plan.relatedPaths).toEqual([...SETTINGS_SEARCH_GUARD_TEST_PATHS].sort());
    expect(plan.projects).toContain('renderer-logic');
  });

  it('runs the loader test when App.tsx or the loader changes', () => {
    const fromApp = planPrecommitTests(['src/renderer/App.tsx']);
    expect(fromApp.mode).toBe('related');
    expect(fromApp.relatedPaths).toContain(SETTINGS_SEARCH_ENTRIES_LOADER_TEST_PATH);

    const fromLoader = planPrecommitTests(['src/renderer/lib/settingsSearchEntriesLoader.ts']);
    expect(fromLoader.relatedPaths).toContain(SETTINGS_SEARCH_ENTRIES_LOADER_TEST_PATH);
    expect(
      fromLoader.relatedPaths.filter((p) => p === SETTINGS_SEARCH_ENTRIES_LOADER_TEST_PATH),
    ).toHaveLength(1);
  });

  it('does not append the loader test for unrelated paths', () => {
    expect(
      appendSettingsSearchEntriesLoaderTestIfNeeded(
        ['src/renderer/lib/foo.ts'],
        ['src/renderer/lib/foo.ts'],
      ),
    ).toEqual(['src/renderer/lib/foo.ts']);
  });

  it('does not append the guards for unrelated paths or duplicate them', () => {
    expect(
      appendSettingsSearchGuardTestsIfNeeded(
        ['src/renderer/lib/foo.ts', 'src/renderer/locales/de/translation.json'],
        ['src/renderer/lib/foo.ts'],
      ),
    ).toEqual(['src/renderer/lib/foo.ts']);
    expect(
      appendSettingsSearchGuardTestsIfNeeded(
        ['src/renderer/components/AppPanel.tsx'],
        [...SETTINGS_SEARCH_GUARD_TEST_PATHS],
      ),
    ).toEqual([...SETTINGS_SEARCH_GUARD_TEST_PATHS].sort());
  });
});

describe('precommit-tests runPrecommitTests', () => {
  it.each(['linux', 'darwin', 'win32'])('filters Git environment names on %s', (platform) => {
    const spawnSyncFn = vi.fn(() => ({ status: 0 }));
    const env = {
      GIT_DIR: 'caller.git',
      git_dir: 'mixed-case.git',
      Git_Work_Tree: 'caller-worktree',
      GIT_INDEX_FILE: 'caller-index',
      APP_SETTING: 'preserved',
    };
    expect(runVitestArgv(['run'], { platform, env, spawnSyncFn })).toBe(0);
    expect(spawnSyncFn.mock.calls[0][2].env).toEqual(
      platform === 'win32'
        ? { APP_SETTING: 'preserved' }
        : { git_dir: 'mixed-case.git', Git_Work_Tree: 'caller-worktree', APP_SETTING: 'preserved' },
    );
  });

  it.each([false, true])(
    'keeps Git fixtures out of the committing repository (mixed case: %s)',
    (mixedCase) => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'precommit-git-env-'));
      try {
        const fixture = path.join(root, 'fixture');
        fs.mkdirSync(fixture);
        const callerGitDir = path.join(root, 'committing.git');
        const callerIndex = path.join(root, 'index');
        fs.writeFileSync(callerIndex, 'preserve the caller index');
        const child = path.join(root, 'fixture.cjs');
        fs.writeFileSync(
          child,
          `const { spawnSync } = require('node:child_process');
const gitKeys = new Set(['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']);
if (Object.keys(process.env).some((key) => gitKeys.has(key.toUpperCase()))) {
  process.exit(2);
}
const result = spawnSync('git', ['init'], { cwd: process.argv[2], encoding: 'utf8' });
process.exit(result.status ?? 1);
`,
        );
        const status = runVitestArgv([fixture], {
          vitestCli: child,
          ...(mixedCase ? { platform: 'win32' } : {}),
          env: {
            ...process.env,
            ...(mixedCase
              ? { git_dir: callerGitDir, Git_Work_Tree: root, gIt_InDeX_fIlE: callerIndex }
              : { GIT_DIR: callerGitDir, GIT_WORK_TREE: root, GIT_INDEX_FILE: callerIndex }),
          },
        });
        expect(status).toBe(0);
        expect(fs.existsSync(path.join(fixture, '.git', 'HEAD'))).toBe(true);
        expect(fs.existsSync(callerGitDir)).toBe(false);
        expect(fs.readFileSync(callerIndex, 'utf8')).toBe('preserve the caller index');
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    },
    15_000,
  );

  it('skips spawn when docs-only', () => {
    const spawnSyncFn = vi.fn();
    const logs = [];
    const code = runPrecommitTests(['docs/ci-cd.md'], {
      spawnSyncFn,
      log: (m) => logs.push(m),
    });
    expect(code).toBe(0);
    expect(spawnSyncFn).not.toHaveBeenCalled();
    expect(logs.some((l) => l.includes('skip Vitest'))).toBe(true);
  });

  it('spawns full vitest run for force-full', () => {
    const spawnSyncFn = vi.fn(() => ({ status: 0 }));
    const code = runPrecommitTests(['vitest.config.mts'], {
      spawnSyncFn,
      log: () => {},
    });
    expect(code).toBe(0);
    expect(spawnSyncFn).toHaveBeenCalledTimes(1);
    const [cmd, args, opts] = spawnSyncFn.mock.calls[0];
    expect(cmd).toBe(process.execPath);
    expect(args[0]).toMatch(/vitest\.mjs$/);
    expect(args.slice(1)).toEqual([
      'run',
      '--bail',
      '1',
      '--testTimeout',
      String(HOOK_VITEST_TEST_TIMEOUT_MS),
    ]);
    expect(opts.shell).toBe(false);
  });

  it('runs the full suite when reader discovery cannot list test sources', () => {
    const spawnSyncFn = vi.fn(() => ({ status: 0 }));
    const logs = [];
    const code = runPrecommitTests(['src/shared/appTagline.ts'], {
      spawnSyncFn,
      log: (m) => logs.push(m),
      readTestSources: () => null,
    });
    expect(code).toBe(0);
    const [, args] = spawnSyncFn.mock.calls[0];
    expect(args.slice(1)).toEqual([
      'run',
      '--bail',
      '1',
      '--testTimeout',
      String(HOOK_VITEST_TEST_TIMEOUT_MS),
    ]);
    expect(logs.some((line) => line.includes('full suite'))).toBe(true);
  });

  it('spawns vitest related with main project for shared file', () => {
    const spawnSyncFn = vi.fn(() => ({ status: 0 }));
    const code = runPrecommitTests(['src/shared/appTagline.ts'], {
      spawnSyncFn,
      log: () => {},
    });
    expect(code).toBe(0);
    const [cmd, args, opts] = spawnSyncFn.mock.calls[0];
    expect(cmd).toBe(process.execPath);
    expect(args[0]).toMatch(/vitest\.mjs$/);
    expect(args[1]).toBe('related');
    expect(args).toContain('--project');
    expect(args).toContain('main');
    expect(args).toContain('src/shared/appTagline.ts');
    expect(args).toContain('--maxWorkers');
    expect(args).toContain(String(resolveNodeOnlyMaxWorkers()));
    expect(opts.shell).toBe(false);
    // Should not use `--` before related paths (breaks Vitest related).
    const relatedIdx = args.indexOf('src/shared/appTagline.ts');
    expect(args[relatedIdx - 1]).not.toBe('--');
  });

  it('does not pass --maxWorkers when renderer-ui is selected', () => {
    const spawnSyncFn = vi.fn(() => ({ status: 0 }));
    const code = runPrecommitTests(['src/renderer/components/ChatPanel.tsx'], {
      spawnSyncFn,
      log: () => {},
      readTestSources: () => [],
    });
    expect(code).toBe(0);
    const [, args] = spawnSyncFn.mock.calls[0];
    expect(args).toContain('renderer-ui');
    expect(args).not.toContain('--maxWorkers');
    expect(args).toContain('--testTimeout');
    expect(args).toContain(String(HOOK_VITEST_TEST_TIMEOUT_MS));
  });

  it('resolveNodeOnlyMaxWorkers matches vitest.harness node ratio', async () => {
    const { computeVitestMaxWorkers, NODE_WORKER_CPU_RATIO } =
      await import('../vitest.harness.mts');
    expect(resolveNodeOnlyMaxWorkers(8)).toBe(computeVitestMaxWorkers(8, NODE_WORKER_CPU_RATIO));
    expect(resolveNodeOnlyMaxWorkers(1)).toBe(computeVitestMaxWorkers(1, NODE_WORKER_CPU_RATIO));
  });

  it('passes spaced/metacharacter paths as literal argv without a shell', () => {
    const nasty = 'src/main/foo & bar|baz%.ts';
    const spawnSyncFn = vi.fn(() => ({ status: 0 }));
    const code = runPrecommitTests([nasty], {
      spawnSyncFn,
      log: () => {},
    });
    expect(code).toBe(0);
    const [cmd, args, opts] = spawnSyncFn.mock.calls[0];
    expect(cmd).toBe(process.execPath);
    expect(args).toContain(nasty);
    expect(opts.shell).toBe(false);
    // Ensure the path is one argv entry, not split/shell-interpreted.
    expect(args.filter((a) => a === nasty)).toHaveLength(1);
  });
});

describe('precommit-tests shouldForceFullSuite', () => {
  it('is true when any force-full path is present', () => {
    expect(shouldForceFullSuite(['src/main/index.ts', 'vitest.config.mts'])).toBe(true);
    expect(shouldForceFullSuite(['src/main/index.ts'])).toBe(false);
  });
});
