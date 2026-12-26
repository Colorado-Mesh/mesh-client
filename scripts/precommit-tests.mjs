#!/usr/bin/env node
/**
 * Pre-commit Vitest selector: run only tests related to staged files.
 *
 * - Force full suite for vitest infra / dependency manifests.
 * - Otherwise `vitest related` on staged source/test paths (+ co-located siblings).
 * - Restrict `--project` when the staged set clearly maps to one/few projects.
 * - Skip Vitest when no relevant staged paths (docs-only, etc.).
 *
 * Failure point: vitest exit non-zero → propagate to pre-commit.
 * Fallback: ambiguous project mapping runs all three projects.
 * Logging: selected mode, file count, and projects to stderr.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { withoutLocalGitEnv } from './lib/git-local-env.mjs';
import { findPathReaderTests, readVitestTestSources } from './lib/test-path-readers.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

/** @typedef {'renderer-ui' | 'renderer-logic' | 'main'} VitestProject */

/**
 * Keep in sync with vitest.harness.mts NODE_WORKER_CPU_RATIO / MIN / MAX.
 * Used only when pre-commit selects node-only projects (no renderer-ui).
 */
const PRECOMMIT_NODE_WORKER_CPU_RATIO = 0.75;
const PRECOMMIT_MIN_VITEST_WORKERS = 2;
const PRECOMMIT_MAX_VITEST_CPU_COUNT = 32;

/**
 * Per-test timeout for multi-worker hook runs (matches CI in vitest.config.mts).
 * Pre-commit and pre-push fan out across many parallel workers where disk/CPU
 * contention can push otherwise-healthy tests past Vitest's 5s interactive default.
 */
export const HOOK_VITEST_TEST_TIMEOUT_MS = 20_000;

/**
 * @param {number} [cpuCount]
 * @returns {number}
 */
export function resolveNodeOnlyMaxWorkers(cpuCount = os.cpus().length) {
  if (!Number.isFinite(cpuCount) || cpuCount <= 0) return PRECOMMIT_MIN_VITEST_WORKERS;
  const boundedCpuCount = Math.min(cpuCount, PRECOMMIT_MAX_VITEST_CPU_COUNT);
  return Math.max(
    PRECOMMIT_MIN_VITEST_WORKERS,
    Math.floor(boundedCpuCount * PRECOMMIT_NODE_WORKER_CPU_RATIO),
  );
}

const SOURCE_EXT_RE = /\.(?:[cm]?[jt]sx?)$/i;
const TEST_SIBLING_RE = /\.test\.(?:[cm]?[jt]sx?)$/i;

/** Central source-policy suite — always related when any TypeScript under src/ is staged. */
export const SOURCE_POLICY_TEST_PATH = 'src/architecture/sourcePolicy.test.ts';
const SRC_TS_PATH_RE = /^src\/.+\.(?:ts|tsx)$/;

/** Cross-checks sidecar routes against the IPC doc; neither input is a TS import. */
export const SIDECAR_ROUTE_DOCS_TEST_PATH = 'src/architecture/sidecarRouteDocs.test.ts';
const SIDECAR_ROUTE_DOCS_INPUTS = new Set([
  'reticulum-sidecar/src/api/mod.rs',
  'docs/reticulum-sidecar-ipc.md',
]);

/** Validates the staged announcements feed blob; the JSON is fetched remotely, never imported. */
export const SERVICE_ANNOUNCEMENT_FEED_TEST_PATH =
  'src/shared/serviceAnnouncementFeed.file.test.ts';
const SERVICE_ANNOUNCEMENT_FEED_PATH = 'announcements/announcements.json';

/**
 * flake.nix and the Ratspeak stack pins/overlay list are not imports, so `vitest related` cannot
 * reach the guard that keeps the Nix build sourcing the same pinned stack and toolchain majors.
 */
export const FLAKE_STACK_PINS_TEST_PATH = 'scripts/flake-stack-pins.test.mjs';
const FLAKE_STACK_PINS_INPUTS = new Set([
  'flake.nix',
  'reticulum-sidecar/ratspeak-stack-pins.env',
  'scripts/clone-ratspeak-stack.sh',
  'scripts/lib/ratspeak-overlay-apply-list.sh',
]);

/** Overlay list tests read apply scripts via path.join — not visible to ci path-reader scan. */
export const RATSPEAK_OVERLAY_APPLY_LIST_TEST_PATH =
  'scripts/lib/ratspeak-overlay-apply-list.test.mjs';
export const ENSURE_RSRETICULUM_PATCHES_TEST_PATH = 'scripts/ensure-rsReticulum-patches.test.mjs';
const RATSPEAK_OVERLAY_APPLY_LIST_INPUTS = new Set(['scripts/lib/ratspeak-overlay-apply-list.sh']);

/**
 * Settings-search guards read component sources as text (anchors, swept `t()` keys) and check
 * label keys against the English locale, so `vitest related` cannot reach them from those inputs.
 */
export const SETTINGS_SEARCH_GUARD_TEST_PATHS = [
  'src/renderer/lib/settingsSearch.test.ts',
  'src/renderer/lib/settingsSearchAnchors.test.ts',
  'src/renderer/lib/settingsSearchCoverage.test.ts',
];
/**
 * The loader test is not imported by App.tsx, so `vitest related` misses it when App or the
 * loader changes.
 */
export const SETTINGS_SEARCH_ENTRIES_LOADER_TEST_PATH =
  'src/renderer/lib/settingsSearchEntriesLoader.test.ts';
const SETTINGS_SEARCH_ENTRIES_LOADER_INPUTS = new Set([
  'src/renderer/App.tsx',
  'src/renderer/lib/settingsSearchEntriesLoader.ts',
]);
const SETTINGS_SEARCH_COMPONENT_RE = /^src\/renderer\/components\/.+\.tsx$/;
const ENGLISH_LOCALE_PATH = 'src/renderer/locales/en/translation.json';

/**
 * The CodeQL workflow contract test parses `codeql.yaml` directly, so `vitest related` cannot
 * reach it from the YAML change alone.
 */
export const CODEQL_WORKFLOW_TEST_PATH = 'scripts/codeql-workflow.test.mjs';
const CODEQL_WORKFLOW_INPUTS = new Set(['.github/workflows/codeql.yaml']);

/**
 * Flatpak workflow contract tests parse `.github/workflows/flatpak.yaml` directly, so
 * `vitest related` cannot reach them when only the YAML changes.
 */
export const FLATPAK_WORKFLOW_TEST_PATHS = [
  'scripts/check-flatpak.test.mjs',
  'scripts/privileged-workflow-boundary.test.mjs',
  'scripts/run-act.test.mjs',
];
const FLATPAK_WORKFLOW_INPUTS = new Set(['.github/workflows/flatpak.yaml']);

/**
 * Workflow YAML files are parsed directly by workflow policy tests, so `vitest related`
 * cannot reach them from a YAML-only change.
 */
export const SCORECARD_WORKFLOW_TEST_PATH = 'scripts/scorecard-workflow.test.mjs';
export const WORKFLOW_PERMISSIONS_TEST_PATH = 'scripts/workflow-permissions.test.mjs';
const SCORECARD_WORKFLOW_INPUTS = new Set(['.github/workflows/scorecard.yaml']);
const WORKFLOW_YAML_RE = /^\.github\/workflows\/[^/]+\.ya?ml$/;

const FORCE_FULL_PATTERNS = [
  /^vitest\.config\./,
  /^vitest\.harness(\.|$)/,
  /^src\/renderer\/vitest\.setup/,
  /^src\/renderer\/vitest\.electronApiMock/,
  /^scripts\/lib\/test-path-readers\.mjs$/,
  /^package\.json$/,
  /^pnpm-lock\.yaml$/,
  // Vendored Electron/pnpm pins: only reachable in CI, where the manifest-only skip is off.
  /^org\.coloradomesh\.MeshClient\.yml$/,
];

/**
 * Dependency-manifest paths, plus the Flatpak manifest the pre-commit pnpm sync re-stages
 * alongside them and the AppStream metainfo `pnpm run release` bumps in the version commit
 * (after it already ran the full suite). A commit containing only these cannot change
 * source behavior.
 */
const MANIFEST_ONLY_PATHS = new Set([
  'package.json',
  'pnpm-lock.yaml',
  'org.coloradomesh.MeshClient.yml',
  'flatpak/org.coloradomesh.MeshClient.metainfo.xml',
]);

/**
 * @param {Iterable<string>} stagedPaths
 * @returns {boolean}
 */
export function isManifestOnlyCommit(stagedPaths) {
  let seen = 0;
  for (const p of stagedPaths) {
    if (!MANIFEST_ONLY_PATHS.has(p.replace(/\\/g, '/'))) return false;
    seen += 1;
  }
  return seen > 0;
}

/**
 * @param {string} filePath
 * @returns {boolean}
 */
export function isForceFullSuitePath(filePath) {
  const normalized = filePath.replace(/\\/g, '/');
  return FORCE_FULL_PATTERNS.some((re) => re.test(normalized));
}

/**
 * @param {Iterable<string>} stagedPaths
 * @returns {boolean}
 */
export function shouldForceFullSuite(stagedPaths) {
  for (const p of stagedPaths) {
    if (isForceFullSuitePath(p)) return true;
  }
  return false;
}

/**
 * @param {string} filePath
 * @returns {boolean}
 */
export function isVitestRelevantPath(filePath) {
  const normalized = filePath.replace(/\\/g, '/');
  if (isForceFullSuitePath(normalized)) return true;
  if (SOURCE_EXT_RE.test(normalized)) return true;
  return false;
}

/**
 * When a non-test source file is staged, also include co-located `*.test.*` siblings.
 * @param {string[]} stagedPaths
 * @param {{ existsSync?: (p: string) => boolean, root?: string }} [opts]
 * @returns {string[]}
 */
export function expandWithSiblingTests(stagedPaths, opts = {}) {
  const existsSync = opts.existsSync ?? fs.existsSync;
  const root = opts.root ?? ROOT;
  const out = new Set();

  for (const raw of stagedPaths) {
    const normalized = raw.replace(/\\/g, '/');
    if (!isVitestRelevantPath(normalized)) continue;
    out.add(normalized);

    if (TEST_SIBLING_RE.test(normalized)) continue;

    const dir = path.posix.dirname(normalized);
    const base = path.posix.basename(normalized);
    const stem = base.replace(SOURCE_EXT_RE, '');
    const siblingCandidates = [
      `${dir}/${stem}.test.ts`,
      `${dir}/${stem}.test.tsx`,
      `${dir}/${stem}.test.mjs`,
      `${dir}/${stem}.test.js`,
      `${dir}/${stem}.test.jsx`,
      `${dir}/${stem}.test.mts`,
      `${dir}/${stem}.test.cts`,
    ];
    for (const candidate of siblingCandidates) {
      const abs = path.join(root, candidate);
      if (existsSync(abs)) out.add(candidate);
    }
  }

  return [...out].sort();
}

/**
 * Registry walker is not imported by production files, so `vitest related` would
 * miss it. Append whenever any TypeScript under `src/` is in the related set.
 * @param {string[]} relatedPaths
 * @returns {string[]}
 */
export function appendSourcePolicyTestIfNeeded(relatedPaths) {
  const normalized = relatedPaths.map((p) => p.replace(/\\/g, '/'));
  const needsPolicy = normalized.some((p) => SRC_TS_PATH_RE.test(p));
  if (!needsPolicy) return [...relatedPaths].sort();
  if (normalized.includes(SOURCE_POLICY_TEST_PATH)) return [...normalized].sort();
  return [...normalized, SOURCE_POLICY_TEST_PATH].sort();
}

/**
 * Source-reading contract tests read production files as text, so `vitest related` cannot
 * discover them from imports. Map each source input to the guard that must run with it.
 */
export const SOURCE_READER_CONTRACT_TESTS = new Map([
  ['src/main/log-service.ts', ['src/main/log-service.contract.test.ts']],
  ['src/main/index.ts', ['src/main/index.window-lifecycle.test.ts']],
  [
    'reticulum-sidecar/src/gatt/linux_pairing.rs',
    ['src/architecture/linuxPairingDeadlines.test.ts'],
  ],
  ['e2e/live-map-window.spec.ts', ['src/renderer/lib/map/liveMapWindowE2eCopy.contract.test.ts']],
  [
    'src/renderer/components/map/LiveMapWindow.tsx',
    ['src/renderer/lib/map/liveMapWindowE2eCopy.contract.test.ts'],
  ],
  [
    'src/renderer/components/map/LiveTrafficWindowSlot.tsx',
    ['src/renderer/lib/map/liveMapWindowE2eCopy.contract.test.ts'],
  ],
]);

/**
 * Append source-reading contract guards when their source input is staged.
 * @param {string[]} stagedPaths
 * @param {string[]} relatedPaths
 * @returns {string[]}
 */
export function appendSourceReaderContractTestsIfNeeded(stagedPaths, relatedPaths) {
  const normalized = new Set(relatedPaths.map((p) => p.replace(/\\/g, '/')));
  for (const [input, testPaths] of SOURCE_READER_CONTRACT_TESTS) {
    if (!stagedPaths.some((p) => p.replace(/\\/g, '/') === input)) continue;
    for (const testPath of testPaths) normalized.add(testPath);
  }
  return [...normalized].sort();
}

/**
 * Append the sidecar route/doc guard when its Rust or Markdown inputs are staged. Runs even
 * when nothing else is Vitest-relevant (docs-only or sidecar-only commits).
 * @param {string[]} stagedPaths
 * @param {string[]} relatedPaths
 * @returns {string[]}
 */
export function appendSidecarRouteDocsTestIfNeeded(stagedPaths, relatedPaths) {
  const needsGuard = stagedPaths.some((p) => SIDECAR_ROUTE_DOCS_INPUTS.has(p.replace(/\\/g, '/')));
  const normalized = relatedPaths.map((p) => p.replace(/\\/g, '/'));
  if (!needsGuard || normalized.includes(SIDECAR_ROUTE_DOCS_TEST_PATH)) {
    return [...normalized].sort();
  }
  return [...normalized, SIDECAR_ROUTE_DOCS_TEST_PATH].sort();
}

/**
 * Append the announcements feed validation test when the feed is staged (often a JSON-only commit).
 * @param {string[]} stagedPaths
 * @param {string[]} relatedPaths
 * @returns {string[]}
 */
export function appendServiceAnnouncementFeedTestIfNeeded(stagedPaths, relatedPaths) {
  const needsGuard = stagedPaths.some(
    (p) => p.replace(/\\/g, '/') === SERVICE_ANNOUNCEMENT_FEED_PATH,
  );
  const normalized = relatedPaths.map((p) => p.replace(/\\/g, '/'));
  if (!needsGuard || normalized.includes(SERVICE_ANNOUNCEMENT_FEED_TEST_PATH)) {
    return [...normalized].sort();
  }
  return [...normalized, SERVICE_ANNOUNCEMENT_FEED_TEST_PATH].sort();
}

/**
 * Append the flake stack-pin guard when flake.nix or the stack pins / overlay list are staged.
 * @param {string[]} stagedPaths
 * @param {string[]} relatedPaths
 * @returns {string[]}
 */
export function appendFlakeStackPinsTestIfNeeded(stagedPaths, relatedPaths) {
  const needsGuard = stagedPaths.some((p) => FLAKE_STACK_PINS_INPUTS.has(p.replace(/\\/g, '/')));
  const out = new Set(relatedPaths.map((p) => p.replace(/\\/g, '/')));
  if (needsGuard) out.add(FLAKE_STACK_PINS_TEST_PATH);
  return [...out].sort();
}

/**
 * Append overlay-list inventory tests when `ratspeak-overlay-apply-list.sh` is staged.
 * @param {string[]} stagedPaths
 * @param {string[]} relatedPaths
 * @returns {string[]}
 */
export function appendRatspeakOverlayApplyListTestsIfNeeded(stagedPaths, relatedPaths) {
  const needsGuard = stagedPaths.some((p) =>
    RATSPEAK_OVERLAY_APPLY_LIST_INPUTS.has(p.replace(/\\/g, '/')),
  );
  const out = new Set(relatedPaths.map((p) => p.replace(/\\/g, '/')));
  if (needsGuard) {
    out.add(RATSPEAK_OVERLAY_APPLY_LIST_TEST_PATH);
    out.add(ENSURE_RSRETICULUM_PATCHES_TEST_PATH);
  }
  return [...out].sort();
}

/**
 * Append the settings-search guards when a component or the English locale is staged.
 * @param {string[]} stagedPaths
 * @param {string[]} relatedPaths
 * @returns {string[]}
 */
export function appendSettingsSearchGuardTestsIfNeeded(stagedPaths, relatedPaths) {
  const needsGuard = stagedPaths.some((p) => {
    const normalized = p.replace(/\\/g, '/');
    return SETTINGS_SEARCH_COMPONENT_RE.test(normalized) || normalized === ENGLISH_LOCALE_PATH;
  });
  const out = new Set(relatedPaths.map((p) => p.replace(/\\/g, '/')));
  if (needsGuard) {
    for (const testPath of SETTINGS_SEARCH_GUARD_TEST_PATHS) out.add(testPath);
  }
  return [...out].sort();
}

/**
 * Append the settings-search loader test when App.tsx or the loader is staged.
 * @param {string[]} stagedPaths
 * @param {string[]} relatedPaths
 * @returns {string[]}
 */
export function appendSettingsSearchEntriesLoaderTestIfNeeded(stagedPaths, relatedPaths) {
  const needsLoaderTest = stagedPaths.some((p) =>
    SETTINGS_SEARCH_ENTRIES_LOADER_INPUTS.has(p.replace(/\\/g, '/')),
  );
  const out = new Set(relatedPaths.map((p) => p.replace(/\\/g, '/')));
  if (needsLoaderTest) out.add(SETTINGS_SEARCH_ENTRIES_LOADER_TEST_PATH);
  return [...out].sort();
}

/**
 * Append the CodeQL workflow contract test when the workflow YAML is staged.
 * @param {string[]} stagedPaths
 * @param {string[]} relatedPaths
 * @returns {string[]}
 */
export function appendCodeqlWorkflowTestIfNeeded(stagedPaths, relatedPaths) {
  const needsWorkflowTest = stagedPaths.some((p) =>
    CODEQL_WORKFLOW_INPUTS.has(p.replace(/\\/g, '/')),
  );
  const out = new Set(relatedPaths.map((p) => p.replace(/\\/g, '/')));
  if (needsWorkflowTest) out.add(CODEQL_WORKFLOW_TEST_PATH);
  return [...out].sort();
}

/**
 * Append the Flatpak workflow contract tests when the Flatpak workflow YAML is staged.
 * @param {string[]} stagedPaths
 * @param {string[]} relatedPaths
 * @returns {string[]}
 */
export function appendFlatpakWorkflowTestsIfNeeded(stagedPaths, relatedPaths) {
  const needsWorkflowTests = stagedPaths.some((p) =>
    FLATPAK_WORKFLOW_INPUTS.has(p.replace(/\\/g, '/')),
  );
  const out = new Set(relatedPaths.map((p) => p.replace(/\\/g, '/')));
  if (needsWorkflowTests) {
    for (const testPath of FLATPAK_WORKFLOW_TEST_PATHS) out.add(testPath);
  }
  return [...out].sort();
}

/**
 * Append workflow permissions/Scorecard contract tests when workflow YAML changes.
 * @param {string[]} stagedPaths
 * @param {string[]} relatedPaths
 * @returns {string[]}
 */
export function appendWorkflowPolicyTestsIfNeeded(stagedPaths, relatedPaths) {
  const normalized = stagedPaths.map((p) => p.replace(/\\/g, '/'));
  const out = new Set(relatedPaths.map((p) => p.replace(/\\/g, '/')));
  if (normalized.some((p) => WORKFLOW_YAML_RE.test(p))) {
    out.add(WORKFLOW_PERMISSIONS_TEST_PATH);
  }
  if (normalized.some((p) => SCORECARD_WORKFLOW_INPUTS.has(p))) {
    out.add(SCORECARD_WORKFLOW_TEST_PATH);
  }
  return [...out].sort();
}

/**
 * @param {string} filePath
 * @returns {boolean}
 */
function isMainProjectPath(filePath) {
  const p = filePath.replace(/\\/g, '/');
  return (
    p.startsWith('src/main/') ||
    p.startsWith('src/shared/') ||
    p.startsWith('src/preload/') ||
    p.startsWith('src/architecture/') ||
    p.startsWith('scripts/') ||
    p === 'vitest.harness.ts' ||
    p === 'vitest.harness.mts' ||
    p === 'vitest.harness.test.ts'
  );
}

/**
 * Pick Vitest projects for a related-file set.
 * Ambiguous / unknown paths fall back to all three projects.
 * @param {string[]} relatedPaths
 * @returns {VitestProject[]}
 */
export function pickProjects(relatedPaths) {
  if (relatedPaths.length === 0) return [];

  const normalized = relatedPaths.map((p) => p.replace(/\\/g, '/'));

  const onlyMain = normalized.every((p) => isMainProjectPath(p));
  if (onlyMain) return ['main'];

  const onlyRendererLibOrStores = normalized.every(
    (p) =>
      p.startsWith('src/renderer/lib/') ||
      p.startsWith('src/renderer/stores/') ||
      p === 'src/renderer/locales/locale-quality.test.ts' ||
      p === SOURCE_POLICY_TEST_PATH,
  );
  if (onlyRendererLibOrStores) {
    // Logic owns most lib tests; UI owns borderline lib exclusions — run both.
    // Source-policy lives in the main project; include it when appended.
    if (normalized.includes(SOURCE_POLICY_TEST_PATH)) {
      return ['renderer-logic', 'renderer-ui', 'main'];
    }
    return ['renderer-logic', 'renderer-ui'];
  }

  const onlyRendererOrPolicy = normalized.every(
    (p) => p.startsWith('src/renderer/') || p === SOURCE_POLICY_TEST_PATH,
  );
  if (onlyRendererOrPolicy) {
    if (normalized.includes(SOURCE_POLICY_TEST_PATH)) {
      return ['renderer-ui', 'renderer-logic', 'main'];
    }
    return ['renderer-ui', 'renderer-logic'];
  }

  const hasMain = normalized.some((p) => isMainProjectPath(p));
  const hasRenderer = normalized.some((p) => p.startsWith('src/renderer/'));
  if (hasMain && hasRenderer) return ['renderer-ui', 'renderer-logic', 'main'];
  if (hasMain) return ['main'];
  if (hasRenderer) return ['renderer-ui', 'renderer-logic'];

  return ['renderer-ui', 'renderer-logic', 'main'];
}

/**
 * @param {string[]} stagedPaths
 * @param {{ allowManifestOnlySkip?: boolean }} [options] PR CI opts out so it still
 *   fails closed to the full suite for dependency manifests.
 * @returns {{ mode: 'full' | 'related' | 'skip', relatedPaths: string[], projects: VitestProject[] }}
 */
export function planPrecommitTests(stagedPaths, { allowManifestOnlySkip = true } = {}) {
  // Checked before the force-full gate: a mixed manifest + source commit still runs
  // the full suite, but a pure dependency bump defers to PR CI, which fails closed
  // to the full suite whenever dependency manifests change.
  if (allowManifestOnlySkip && isManifestOnlyCommit(stagedPaths)) {
    return { mode: 'skip', relatedPaths: [], projects: [] };
  }

  if (shouldForceFullSuite(stagedPaths)) {
    return {
      mode: 'full',
      relatedPaths: [],
      projects: ['renderer-ui', 'renderer-logic', 'main'],
    };
  }

  const relatedPaths = appendRatspeakOverlayApplyListTestsIfNeeded(
    stagedPaths,
    appendFlakeStackPinsTestIfNeeded(
      stagedPaths,
      appendSettingsSearchEntriesLoaderTestIfNeeded(
        stagedPaths,
        appendSettingsSearchGuardTestsIfNeeded(
          stagedPaths,
          appendServiceAnnouncementFeedTestIfNeeded(
            stagedPaths,
            appendSidecarRouteDocsTestIfNeeded(
              stagedPaths,
              appendFlatpakWorkflowTestsIfNeeded(
                stagedPaths,
                appendCodeqlWorkflowTestIfNeeded(
                  stagedPaths,
                  appendWorkflowPolicyTestsIfNeeded(
                    stagedPaths,
                    appendSourcePolicyTestIfNeeded(
                      appendSourceReaderContractTestsIfNeeded(
                        stagedPaths,
                        expandWithSiblingTests(stagedPaths),
                      ),
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    ),
  );
  if (relatedPaths.length === 0) {
    return { mode: 'skip', relatedPaths: [], projects: [] };
  }

  return {
    mode: 'related',
    relatedPaths,
    projects: pickProjects(relatedPaths),
  };
}

/**
 * Resolve the local Vitest CLI entry so we can spawn without a shell.
 * @param {string} [root]
 * @returns {string}
 */
export function resolveVitestCli(root = ROOT) {
  return path.join(root, 'node_modules', 'vitest', 'vitest.mjs');
}

/**
 * @param {string[]} args
 * @param {{
 *   cwd?: string,
 *   env?: NodeJS.ProcessEnv,
 *   spawnSyncFn?: typeof spawnSync,
 *   vitestCli?: string,
 *   execPath?: string,
 *   platform?: NodeJS.Platform,
 * }} [opts]
 * @returns {number}
 */
export function runVitestArgv(args, opts = {}) {
  const spawnSyncFn = opts.spawnSyncFn ?? spawnSync;
  const cwd = opts.cwd ?? ROOT;
  const vitestCli = opts.vitestCli ?? resolveVitestCli(cwd);
  const execPath = opts.execPath ?? process.execPath;
  // Hooks export repository locations. Git fixtures must discover their own
  // repositories instead of modifying the committing worktree and its index.
  const env = withoutLocalGitEnv('precommit-tests', { env: opts.env, platform: opts.platform });
  if (!env) return 1;
  // Shell-free: staged paths must stay literal argv (Windows cmd metacharacters).
  const result = spawnSyncFn(execPath, [vitestCli, ...args], {
    cwd,
    env,
    stdio: 'inherit',
    shell: false,
  });
  if (result.error) {
    console.error('precommit-tests: failed to spawn vitest:', result.error.message);
    return 1;
  }
  return typeof result.status === 'number' ? result.status : 1;
}

/**
 * @param {string[]} stagedPaths
 * @param {{
 *   cwd?: string,
 *   env?: NodeJS.ProcessEnv,
 *   spawnSyncFn?: typeof spawnSync,
 *   log?: (msg: string) => void,
 * }} [opts]
 * @returns {number}
 */
export function runPrecommitTests(stagedPaths, opts = {}) {
  const log = opts.log ?? ((msg) => console.error(msg));
  const plan = planPrecommitTests(stagedPaths);

  if (plan.mode === 'full') {
    log('precommit-tests: full suite (vitest infra or dependency manifests staged)');
    return runVitestArgv(
      ['run', '--bail', '1', '--testTimeout', String(HOOK_VITEST_TEST_TIMEOUT_MS)],
      opts,
    );
  }

  // Source-reading contract tests import neither their target nor a sibling test,
  // so `vitest related` misses them. Resolve tests that read a staged file by
  // relative path (e.g. `join(__dirname, '../../main/tak-server-manager.ts')`).
  // Docs/config-only commits keep the existing skip (no source to contract-check).
  const relatedPaths =
    plan.mode === 'related'
      ? appendDiscoveredPathReaderTests(stagedPaths, plan.relatedPaths, log, opts.readTestSources)
      : plan.relatedPaths;
  if (relatedPaths === null) {
    // Fail closed: a partial test listing could silently omit reader tests.
    log('precommit-tests: full suite (test source listing failed for path-reader discovery)');
    return runVitestArgv(
      ['run', '--bail', '1', '--testTimeout', String(HOOK_VITEST_TEST_TIMEOUT_MS)],
      opts,
    );
  }
  if (relatedPaths.length === 0) {
    log(
      isManifestOnlyCommit(stagedPaths)
        ? 'precommit-tests: skip Vitest (manifest-only commit; PR CI runs the full suite)'
        : 'precommit-tests: skip Vitest (no staged source/test files)',
    );
    return 0;
  }

  const projects = pickProjects(relatedPaths);
  const projectArgs = projects.flatMap((p) => ['--project', p]);
  // Node-only related runs are otherwise capped at the jsdom worker ratio because
  // all projects share groupOrder 0 in vitest.config.mts. Raise workers when UI
  // is not selected (memory-safe; same tests).
  const workerArgs = projects.includes('renderer-ui')
    ? []
    : ['--maxWorkers', String(resolveNodeOnlyMaxWorkers())];
  log(
    `precommit-tests: related (${relatedPaths.length} file(s); projects: ${projects.join(', ')}${
      workerArgs.length > 0 ? `; maxWorkers ${workerArgs[1]}` : ''
    })`,
  );
  // Positional related files must NOT follow `--` (Vitest treats them as filters that way).
  return runVitestArgv(
    [
      'related',
      '--run',
      '--bail',
      '1',
      '--testTimeout',
      String(HOOK_VITEST_TEST_TIMEOUT_MS),
      '--passWithNoTests',
      ...workerArgs,
      ...projectArgs,
      ...relatedPaths,
    ],
    opts,
  );
}

/**
 * Add tests that read a staged file by relative path. Returns `null` when the
 * test sources cannot be read, so the caller can fail closed to the full suite
 * instead of silently omitting reader tests.
 * @param {string[]} stagedPaths
 * @param {string[]} relatedPaths
 * @param {(msg: string) => void} log
 * @param {() => [string, string][] | null} [readSources]
 * @returns {string[] | null}
 */
export function appendDiscoveredPathReaderTests(
  stagedPaths,
  relatedPaths,
  log,
  readSources = () => readVitestTestSources({ root: ROOT }),
) {
  const sources = readSources();
  if (!sources) {
    log('precommit-tests: cannot list test sources for path-reader discovery');
    return null;
  }
  const readers = findPathReaderTests(stagedPaths, sources);
  if (readers.length === 0) return relatedPaths;
  return [...new Set([...relatedPaths, ...readers])].sort();
}

/**
 * @param {string | undefined} stagedListPath
 * @returns {string[]}
 */
export function readStagedPathsFromFile(stagedListPath) {
  if (!stagedListPath) return [];
  if (!fs.existsSync(stagedListPath)) {
    console.error(`precommit-tests: staged list not found: ${stagedListPath}`);
    process.exit(1);
  }
  return fs
    .readFileSync(stagedListPath, 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
}

/**
 * @returns {string[]}
 */
export function readStagedPathsFromGit() {
  const result = spawnSync('git', ['diff', '--cached', '--name-only', '--diff-filter=ACM'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  if (result.status !== 0) {
    console.error('precommit-tests: git diff --cached failed');
    process.exit(1);
  }
  return (result.stdout ?? '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
}

function main(argv = process.argv.slice(2)) {
  let stagedPaths;
  const listIdx = argv.indexOf('--staged-list');
  if (listIdx !== -1) {
    stagedPaths = readStagedPathsFromFile(argv[listIdx + 1]);
  } else if (argv[0] && !argv[0].startsWith('-')) {
    // Paths passed directly (for tests / manual runs).
    stagedPaths = argv.filter((a) => !a.startsWith('-'));
  } else {
    stagedPaths = readStagedPathsFromGit();
  }

  const code = runPrecommitTests(stagedPaths);
  process.exit(code);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  main();
}
