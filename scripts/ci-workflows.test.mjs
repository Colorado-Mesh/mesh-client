// @vitest-environment node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { load } from 'js-yaml';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHECKOUT_SHA = 'd23441a48e516b6c34aea4fa41551a30e30af803';
const SETUP_NODE_SHA = '249970729cb0ef3589644e2896645e5dc5ba9c38';
const DOWNLOAD_ARTIFACT_V7_SHA = '37930b1c2abaa49bbe596cd826c3c89aef350131';
const DOWNLOAD_ARTIFACT_V8_SHA = '9000827ccba6bdab643e8b6fd33ac0654aef8333';
/** pnpm/action-setup v6.1.0 — required for pnpm 12 native bootstrap (esp. Windows). */
const PNPM_ACTION_SETUP_SHA = 'ea17c68df8912ef543352723c149a84f56e3d413';
const ACTION_CONFIG_ROOTS = ['.github/workflows', '.github/actions'];
const IMMUTABLE_GITHUB_ACTION_RE = /^[^./][^@\s]*@[0-9a-f]{40}$/;
const IMMUTABLE_DOCKER_ACTION_RE = /^docker:\/\/[^@\s]+@sha256:[0-9a-f]{64}$/;

function read(relativePath) {
  return fs.readFileSync(path.join(ROOT, relativePath), 'utf8');
}

/** Recursively lists workflow and composite-action YAML files. */
function listActionYamlFiles(relativeRoot) {
  const absoluteRoot = path.join(ROOT, relativeRoot);
  return fs.readdirSync(absoluteRoot, { withFileTypes: true }).flatMap((entry) => {
    const relativePath = path.join(relativeRoot, entry.name);
    if (entry.isSymbolicLink()) {
      throw new Error(`action policy roots must not contain symbolic links: ${relativePath}`);
    }
    if (entry.isDirectory()) return listActionYamlFiles(relativePath);
    return /\.ya?ml$/i.test(entry.name) ? [relativePath] : [];
  });
}

/** Returns whether a local reference stays inside the action-policy scan roots. */
function isAllowedLocalActionReference(reference) {
  if (!reference.startsWith('./')) return false;
  const normalized = path.posix.normalize(reference.slice(2).replaceAll('\\', '/'));
  return ACTION_CONFIG_ROOTS.some((root) => normalized.startsWith(`${root}/`));
}

/** Returns whether a workflow action reference is locally scanned or immutable. */
function isImmutableActionReference(reference) {
  if (reference.startsWith('./')) return isAllowedLocalActionReference(reference);
  if (reference.startsWith('docker://')) return IMMUTABLE_DOCKER_ACTION_RE.test(reference);
  return IMMUTABLE_GITHUB_ACTION_RE.test(reference);
}

/** Returns whether Docker metadata uses a digest or a child path without parent traversal. */
function isImmutableDockerActionImage(image) {
  if (image.startsWith('docker://')) return IMMUTABLE_DOCKER_ACTION_RE.test(image);
  const normalized = path.posix.normalize(image.replaceAll('\\', '/'));
  return normalized !== '..' && !normalized.startsWith('../') && !path.posix.isAbsolute(normalized);
}

/** Recursively collects every parsed YAML value whose mapping key is `uses`. */
function collectActionReferences(value, yamlPath = '$') {
  if (Array.isArray(value)) {
    return value.flatMap((entry, index) => collectActionReferences(entry, `${yamlPath}[${index}]`));
  }
  if (!value || typeof value !== 'object') return [];

  return Object.entries(value).flatMap(([key, entry]) => {
    const entryPath = `${yamlPath}.${key}`;
    if (key === 'uses') return [{ path: entryPath, reference: entry }];
    return collectActionReferences(entry, entryPath);
  });
}

/** Collects the image dependency declared by Docker action metadata. */
function collectDockerActionImages(value) {
  if (!value || typeof value !== 'object' || value.runs?.using !== 'docker') return [];
  return [{ path: '$.runs.image', reference: value.runs.image }];
}

/**
 * @param {string} haystack
 * @param {string} needle
 * @param {string} label
 * @returns {number}
 */
function requireIndex(haystack, needle, label) {
  const idx = haystack.indexOf(needle);
  expect(idx, label).toBeGreaterThan(-1);
  return idx;
}

describe('CI workflow contracts', () => {
  const ciWorkflow = read('.github/workflows/ci.yaml');
  const testsWorkflow = read('.github/workflows/tests.yaml');
  const setupAction = read('.github/actions/setup-node-pnpm/action.yaml');

  it('pins every external workflow action to an immutable digest', () => {
    const violations = ACTION_CONFIG_ROOTS.flatMap(listActionYamlFiles).flatMap((relativePath) => {
      const document = load(read(relativePath));
      const actionViolations = collectActionReferences(document).flatMap(
        ({ path: yamlPath, reference }) => {
          if (typeof reference === 'string' && isImmutableActionReference(reference)) return [];
          return [`${relativePath}:${yamlPath}: ${String(reference)}`];
        },
      );
      const dockerViolations = collectDockerActionImages(document).flatMap(
        ({ path: yamlPath, reference }) => {
          if (typeof reference === 'string' && isImmutableDockerActionImage(reference)) return [];
          return [`${relativePath}:${yamlPath}: ${String(reference)}`];
        },
      );
      return [...actionViolations, ...dockerViolations];
    });

    expect(violations, 'mutable external action references').toEqual([]);
  });

  it('submits the locked dependency graph from main only', () => {
    // GitHub's native pnpm parser stalled and Dependabot matched advisories against
    // retired versions; this workflow makes the resolved graph authoritative.
    const path = '.github/workflows/dependency-submission.yaml';
    const workflow = load(read(path));
    expect(Object.keys(workflow.on).sort()).toEqual(['push', 'workflow_dispatch']);
    expect(workflow.on).not.toHaveProperty('pull_request');
    expect(workflow.on.push.branches).toEqual(['main']);
    expect(workflow.jobs.submit.if).toBe("github.ref == 'refs/heads/main'");
    expect(workflow.permissions).toEqual({ contents: 'read' });
    expect(workflow.permissions).not.toHaveProperty('id-token');
    expect(workflow.jobs.submit.permissions).toEqual({ contents: 'write' });
    expect(workflow.jobs.submit.permissions).not.toHaveProperty('id-token');
    expect(workflow.env.FORCE_JAVASCRIPT_ACTIONS_TO_NODE24).toBe(true);

    const steps = workflow.jobs.submit.steps;
    const checkout = steps.find((step) => String(step.uses).startsWith('actions/checkout@'));
    expect(checkout.uses).toBe(`actions/checkout@${CHECKOUT_SHA}`);
    expect(checkout.with['persist-credentials']).toBe(false);

    const submit = steps.find((step) => step.name === 'Submit dependency snapshot');
    expect(submit.uses).toBeUndefined();
    expect(submit.run).toBe('node scripts/submit-pnpm-dependency-snapshot.mjs');
    expect(submit.env.GITHUB_TOKEN).toBe('${{ github.token }}');
    const source = read('.github/workflows/dependency-submission.yaml');
    expect(source).not.toContain('component-detection');
    expect(source).not.toContain('id-token');
    // A disabled workflow would silently stop refreshing the graph.
    expect(source).not.toMatch(/if:\s*false/);
  });

  it.each([
    ['spaced key', 'steps:\n  - uses : actions/checkout@v6'],
    ['quoted key', "steps:\n  - 'uses': actions/checkout@v6"],
    ['quoted value', "steps:\n  - uses: 'actions/checkout@v6'"],
    ['flow mapping', 'steps: [{ uses: actions/checkout@v6 }]'],
    ['expression', 'jobs:\n  call:\n    uses: ${{ inputs.workflow }}'],
  ])('detects mutable action references written with %s syntax', (_label, yaml) => {
    const references = collectActionReferences(load(yaml));
    expect(references).toHaveLength(1);
    expect(isImmutableActionReference(references[0].reference)).toBe(false);
  });

  it.each([
    `actions/checkout@${CHECKOUT_SHA}`,
    `'actions/checkout@${CHECKOUT_SHA}'`,
    './.github/actions/setup-node-pnpm',
    'docker://alpine@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  ])('accepts immutable or local action reference %s', (yamlReference) => {
    const [{ reference }] = collectActionReferences(load(`steps: [{ uses: ${yamlReference} }]`));
    expect(isImmutableActionReference(reference)).toBe(true);
  });

  it.each(['./ci/custom-action', './.github/actions/../custom-action', '../outside/action'])(
    'rejects a local action outside the scanned policy roots: %s',
    (reference) => {
      expect(isImmutableActionReference(reference)).toBe(false);
    },
  );

  it.each([
    ['mutable registry tag', 'docker://debian:stretch-slim', false],
    [
      'registry digest',
      'docker://debian@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      true,
    ],
    ['local Dockerfile', 'Dockerfile', true],
    ['escaping Dockerfile', '../../Dockerfile', false],
  ])('classifies Docker action metadata image %s', (_label, image, expected) => {
    const document = load(`runs: { using: docker, image: ${image} }`);
    const [{ reference }] = collectDockerActionImages(document);
    expect(isImmutableDockerActionImage(reference)).toBe(expected);
  });

  it('preserves the repository required check names', () => {
    expect(ciWorkflow).toContain('name: Build & Test');
    for (const project of ['renderer-ui', 'renderer-logic', 'main']) {
      expect(testsWorkflow).toContain(`name: Coverage (\${{ matrix.project }})`);
      expect(testsWorkflow).toContain(project);
    }
    expect(testsWorkflow).toContain('name: Merge coverage');
  });

  it('fans CI out behind one aggregate required check', () => {
    for (const job of [
      'changes:',
      'dco:',
      'quality:',
      'lint:',
      'typecheck:',
      'app-build:',
      'flatpak:',
      'policy-scanners:',
      'build:',
    ]) {
      expect(ciWorkflow).toContain(`  ${job}`);
    }
    expect(ciWorkflow).toContain(
      'needs: [changes, dco, quality, lint, typecheck, app-build, flatpak, policy-scanners]',
    );
    expect(ciWorkflow).toContain('DCO_RESULT: ${{ needs.dco.result }}');
    expect(ciWorkflow).toContain('FLATPAK_RESULT: ${{ needs.flatpak.result }}');
    expect(ciWorkflow).toContain('POLICY_SCANNERS_RESULT: ${{ needs.policy-scanners.result }}');
    expect(ciWorkflow).toContain(
      '[[ "$DCO_RESULT" == \'success\' || "$DCO_RESULT" == \'skipped\' ]]',
    );
    expect(ciWorkflow).toContain(
      '[[ "$FLATPAK_RESULT" == \'success\' || "$FLATPAK_RESULT" == \'skipped\' ]]',
    );
  });

  it('runs DCO on pull requests and merge groups only', () => {
    const workflow = load(ciWorkflow);
    const job = workflow.jobs.dco;
    expect(job.if).toBe(
      "github.event_name == 'pull_request' || github.event_name == 'merge_group'",
    );
    expect(job.permissions).toEqual({ contents: 'read' });
    const checkout = job.steps.find((step) => step.uses?.startsWith('actions/checkout@'));
    expect(checkout.with).toMatchObject({
      'fetch-depth': 0,
      'persist-credentials': false,
    });
    expect(checkout.with.ref).toBeUndefined();
    const check = job.steps.find((step) => step.name?.includes('Developer Certificate of Origin'));
    expect(check.run).toBe('node scripts/check-dco-signoff.mjs');
    expect(check.env.DCO_BASE_SHA).toContain('github.event.pull_request.base.sha');
    expect(check.env.DCO_BASE_SHA).toContain('github.event.merge_group.base_sha');
    expect(check.env.DCO_HEAD_SHA).toContain('github.event.pull_request.head.sha');
    expect(check.env.DCO_HEAD_SHA).toContain('github.event.merge_group.head_sha');
  });

  it('retries the Flatpak tool install when runner mirrors are unreachable', () => {
    const job = ciWorkflow.split('\n  flatpak:\n')[1].split('\n  policy-scanners:')[0];
    // GitHub-hosted runners intermittently fail to resolve the Ubuntu mirrors.
    expect(job).toContain('Acquire::ForceIPv4=true');
    expect(job).toContain('apt-get "${APT_OPTS[@]}" update');
    expect(job).toContain('apt-get "${APT_OPTS[@]}" install -y desktop-file-utils appstream');
    expect(job).toContain('s|azure\\.archive\\.ubuntu\\.com|archive.ubuntu.com|g');
    expect(job).toContain('nameserver 8.8.8.8');
    expect(job).toContain('for attempt in 1 2 3; do');
    expect(job).toContain('exit 1');
  });

  it('runs the cheap always-on policy scanners in CI', () => {
    const job = ciWorkflow.split('  policy-scanners:')[1].split('  build:')[0];
    for (const script of [
      'check:electron-security',
      'check:log-injection',
      'check:log-service-sinks',
      'check:codeql-extensions',
      'check:insecure-temp-files',
      'check:ipc-contract',
      'check:console-log',
      'check:silent-catches',
      'check:log-ids',
      'check:url-hostname-sanitization',
      'check:xss-patterns',
      'check:protocol-string-gates',
      'check:log-panel-filter',
      'check:flatpak',
    ]) {
      expect(job).toContain(`pnpm run ${script}`);
    }
    const runs = job
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.startsWith('pnpm run '));
    expect(runs.some((line) => line === 'pnpm run check:pr')).toBe(false);
    expect(runs.some((line) => line.startsWith('pnpm run check:i18n'))).toBe(false);
    expect(runs.some((line) => line === 'pnpm run check:licenses')).toBe(false);
    expect(runs.some((line) => line === 'pnpm run check:flatpak-offline-pnpm')).toBe(false);
    expect(job).not.toMatch(/requirements-semgrep|check:semgrep|pip install.*semgrep/i);
  });

  it('blocks required coverage checks when detection or any shard fails', () => {
    const gate = testsWorkflow
      .split('      - name: Verify test shards')[1]
      .split('  reticulum-sidecar-coverage:')[0]
      .split('        run: |\n')[1];
    expect(testsWorkflow).toContain('needs: [changes, test-shards]');
    for (const changes of ['success', 'failure', 'cancelled', 'skipped']) {
      for (const shards of ['success', 'failure', 'cancelled', 'skipped']) {
        const result = spawnSync('bash', ['-c', gate], {
          env: { ...process.env, CHANGES_RESULT: changes, SHARDS_RESULT: shards },
        });
        expect(result.status === 0).toBe(changes === 'success' && shards === 'success');
      }
    }
  });

  it.each(['LINT_RESULT', 'QUALITY_RESULT', 'POLICY_SCANNERS_RESULT'])(
    'includes %s failure in the required build gate',
    (job) => {
      const gate = ciWorkflow
        .split('      - name: Verify CI fan-out')[1]
        .split('        run: |\n')[1];
      const success = {
        ...process.env,
        CHANGES_RESULT: 'success',
        DCO_RESULT: 'skipped',
        QUALITY_RESULT: 'success',
        LINT_RESULT: 'success',
        TYPECHECK_RESULT: 'success',
        BUILD_RESULT: 'success',
        POLICY_SCANNERS_RESULT: 'success',
        FLATPAK_RESULT: 'skipped',
        GITHUB_STEP_SUMMARY: '/dev/null',
      };
      for (const status of ['success', 'failure', 'cancelled', 'skipped']) {
        const result = spawnSync('bash', ['-c', gate], {
          env: { ...success, [job]: status },
        });
        expect(result.status === 0).toBe(status === 'success');
      }
    },
  );

  it('blocks a DCO failure but allows the DCO job to be skipped off pull requests', () => {
    const gate = ciWorkflow
      .split('      - name: Verify CI fan-out')[1]
      .split('        run: |\n')[1];
    const baseEnv = {
      ...process.env,
      CHANGES_RESULT: 'success',
      QUALITY_RESULT: 'success',
      LINT_RESULT: 'success',
      TYPECHECK_RESULT: 'success',
      BUILD_RESULT: 'success',
      POLICY_SCANNERS_RESULT: 'success',
      FLATPAK_RESULT: 'skipped',
      GITHUB_STEP_SUMMARY: '/dev/null',
    };
    for (const [status, expected] of [
      ['success', 0],
      ['skipped', 0],
      ['failure', 1],
      ['cancelled', 1],
    ]) {
      const result = spawnSync('bash', ['-c', gate], {
        env: { ...baseEnv, DCO_RESULT: status },
      });
      expect(result.status).toBe(expected);
    }
  });

  it('delegates only duplicate formatting rules to the required format check', async () => {
    const local = new ESLint({ cwd: ROOT });
    const ci = new ESLint({ cwd: ROOT, overrideConfigFile: 'eslint.ci.config.mjs' });
    const quality = ciWorkflow.split('  quality:')[1].split('  lint:')[0];
    expect(quality).toContain('run: pnpm run format:check');
    expect(quality).not.toMatch(/\bif:|continue-on-error:/);
    // The lint lane's flags are pinned in scripts/ci-eslint-shard.test.mjs.
    expect(ciWorkflow).toContain('run: node scripts/ci-eslint-shard.mjs');
    expect(read('scripts/ci-eslint-shard.mjs')).toContain("'eslint.ci.config.mjs'");
    const scripts = JSON.parse(read('package.json')).scripts;
    expect(scripts['format:check']).toContain('**/*.{ts,tsx,js,jsx,json,css,md,sh}');
    expect(scripts.lint).toContain('--max-warnings 0');

    const formattedFiles = ['src/shared/tcpPort.ts', 'src/renderer/App.tsx', 'e2e/startup.spec.ts'];
    const preservedFiles = ['vitest.harness.mts', 'scripts/electron-binary.mjs'];
    const [formattedPairs, preservedPairs] = await Promise.all([
      Promise.all(
        formattedFiles.map(async (file) => [
          file,
          await local.calculateConfigForFile(file),
          await ci.calculateConfigForFile(file),
        ]),
      ),
      Promise.all(
        preservedFiles.map(async (file) => [
          file,
          await local.calculateConfigForFile(file),
          await ci.calculateConfigForFile(file),
        ]),
      ),
    ]);
    for (const [file, original, optimized] of formattedPairs) {
      expect(original.rules['prettier/prettier'][0], file).toBe(2);
      expect(optimized.rules, file).toEqual({
        ...original.rules,
        'prettier/prettier': [0],
      });
    }
    // format:check does not include these extensions; preserve their existing rules.
    for (const [file, original, optimized] of preservedPairs) {
      expect(optimized.rules, file).toEqual(original.rules);
    }
  }, 20_000);

  it('partitions renderer UI into four shards while retaining both other projects', () => {
    const workflow = load(testsWorkflow);
    const matrix = workflow.jobs['test-shards'].strategy.matrix.include;
    expect(matrix).toEqual([
      { project: 'renderer-ui', shard: 1, shards: 4 },
      { project: 'renderer-ui', shard: 2, shards: 4 },
      { project: 'renderer-ui', shard: 3, shards: 4 },
      { project: 'renderer-ui', shard: 4, shards: 4 },
      { project: 'renderer-logic', shard: 1, shards: 1 },
      { project: 'main', shard: 1, shards: 1 },
    ]);
    expect(workflow.jobs['test-shards'].strategy['fail-fast']).toBe(false);
    expect(workflow.jobs['merge-reports'].needs).toContain('tests');
  });

  it('uses distinct artifact names for shards and bounds lint concurrency', () => {
    expect(testsWorkflow).toContain('name: vitest-blob-${{ matrix.project }}-${{ matrix.shard }}');
    expect(testsWorkflow).toContain('VITEST_SHARD: ${{ matrix.shard }}/${{ matrix.shards }}');
    expect(read('scripts/ci-eslint-shard.mjs')).toMatch(/'--concurrency',\s+'2',/);
  });

  it('collects related JUnit reports without installing the application in the merge job', () => {
    const mergeJob = testsWorkflow.split('  merge-reports:')[1];
    const steps = mergeJob.split(/^ {6}- /m).slice(1);
    for (const requiredStep of [
      'uses: actions/checkout@',
      'uses: ./.github/actions/setup-node-pnpm',
      'name: Download blob reports',
      'name: Merge coverage reports',
    ]) {
      const step = steps.find((value) => value.startsWith(requiredStep));
      expect(step, requiredStep).toBeDefined();
      expect(step).toContain("if: needs.changes.outputs.vitest_mode == 'full'");
    }
    expect(mergeJob).not.toContain('pnpm exec vitest run --merge-reports');
    const download = steps.find((step) => step.startsWith('name: Download scoped test results'));
    expect(download).toContain("if: always() && needs.changes.outputs.vitest_mode == 'related'");
    expect(download).toContain(`uses: actions/download-artifact@${DOWNLOAD_ARTIFACT_V7_SHA}`);
    expect(download).toContain('pattern: vitest-junit-*');
    expect(download).toContain('path: test-results');
    expect(download).toContain('merge-multiple: true');
    expect(mergeJob).toContain('name: vitest-report');
    expect(mergeJob).toContain('retention-days: 7');
    expect(mergeJob).toContain('run: pnpm run test:coverage:merge');

    // Vitest 5 defaults --mergeReports to `.vitest/blob`; shards write `.vitest-reports`.
    const packageJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    expect(packageJson.scripts['test:coverage:merge']).toContain('--mergeReports=.vitest-reports');
    expect(testsWorkflow).toContain('path: .vitest-reports');
  });

  it('uploads only the selected report format and retains reports from failing shards', () => {
    const shards = testsWorkflow.split('  test-shards:')[1].split('  tests:')[0];
    const steps = shards.split(/^ {6}- /m).slice(1);
    for (const [name, mode, artifact, reportPath] of [
      ['Upload blob report', 'full', 'vitest-blob', '.vitest-reports/*'],
      [
        'Upload scoped test results',
        'related',
        'vitest-junit',
        'test-results/junit-${{ matrix.project }}-${{ matrix.shard }}-${{ matrix.shards }}.xml',
      ],
    ]) {
      const upload = steps.find((step) => step.startsWith(`name: ${name}\n`));
      expect(upload).toContain(`always() && needs.changes.outputs.vitest_mode == '${mode}' &&`);
      expect(upload).toContain(
        'contains(fromJSON(needs.changes.outputs.vitest_projects), matrix.project)',
      );
      expect(upload).toContain(`name: ${artifact}-\${{ matrix.project }}-\${{ matrix.shard }}`);
      expect(upload).toContain(`path: ${reportPath}`);
      expect(upload).toContain('if-no-files-found: error');
    }
  });

  it.each(['full', 'related', 'skip'])('preserves the final required gate for %s runs', (mode) => {
    const gate = testsWorkflow
      .split('      - name: Verify selected test jobs')[1]
      .split('      # actions/checkout')[0]
      .split('        run: |\n')[1];
    const success = {
      ...process.env,
      CHANGES_RESULT: 'success',
      SIDECAR_SELECTED: 'false',
      SIDECAR_RESULT: 'skipped',
      TESTS_RESULT: mode === 'skip' ? 'skipped' : 'success',
      VITEST_MODE: mode,
    };
    expect(spawnSync('bash', ['-c', gate], { env: success }).status).toBe(0);
    for (const status of ['failure', 'cancelled', 'skipped']) {
      for (const env of [
        { CHANGES_RESULT: status },
        { SIDECAR_SELECTED: 'true', SIDECAR_RESULT: status },
        ...(mode === 'skip' ? [] : [{ TESTS_RESULT: status }]),
      ]) {
        expect(spawnSync('bash', ['-c', gate], { env: { ...success, ...env } }).status).toBe(1);
      }
    }
  });

  it('scopes pull request tests and keeps protected events on full coverage', () => {
    expect(testsWorkflow).toContain('run: node scripts/ci-test-scope.mjs');
    expect(testsWorkflow).toContain('VITEST_MODE: ${{ needs.changes.outputs.vitest_mode }}');
    expect(testsWorkflow).toContain('run: node scripts/ci-run-vitest.mjs');
    expect(testsWorkflow).toContain("needs.changes.outputs.vitest_mode == 'full'");
    expect(testsWorkflow).toContain("needs.changes.outputs.vitest_mode == 'related'");
    expect(testsWorkflow).toContain("needs.changes.outputs.vitest_mode == 'skip'");
  });

  it('cancels superseded runs and reuses the pinned dependency setup', () => {
    expect(ciWorkflow).toContain('cancel-in-progress: true');
    expect(testsWorkflow).toContain('cancel-in-progress: true');
    expect(ciWorkflow).toContain('uses: ./.github/actions/setup-node-pnpm');
    expect(testsWorkflow).toContain('uses: ./.github/actions/setup-node-pnpm');
    expect(read('.github/workflows/buttonmash.yaml')).toContain(
      'uses: ./.github/actions/setup-node-pnpm',
    );
    expect(setupAction).toContain(`pnpm/action-setup@${PNPM_ACTION_SETUP_SHA}`);
    expect(setupAction).toContain(`actions/setup-node@${SETUP_NODE_SHA}`);
    expect(setupAction).toContain("default: '24.15.0'");
    expect(setupAction).toContain('pnpm install --frozen-lockfile');
    // pnpm 12 native bootstrap: Windows PowerShell hits silent .ps1 shims without this.
    const preferIdx = requireIndex(
      setupAction,
      'ci-prefer-windows-pnpm-exe.mjs',
      'setup-node-pnpm prefer helper',
    );
    const verifyIdx = requireIndex(
      setupAction,
      'ci-verify-pnpm.mjs',
      'setup-node-pnpm verify helper',
    );
    const installIdx = requireIndex(
      setupAction,
      'pnpm install --frozen-lockfile',
      'setup-node-pnpm install',
    );
    const setupNodeIdx = requireIndex(
      setupAction,
      `actions/setup-node@${SETUP_NODE_SHA}`,
      'setup-node-pnpm setup-node',
    );
    expect(preferIdx).toBeLessThan(setupNodeIdx);
    expect(preferIdx).toBeLessThan(installIdx);
    expect(setupNodeIdx).toBeLessThan(installIdx);
    expect(verifyIdx).toBeLessThan(installIdx);
    expect(setupAction).toMatch(
      /Prefer native pnpm\.exe on Windows PATH[\s\S]*?if: runner\.os == 'Windows'/,
    );
  });

  it('fixes Windows pnpm PATH and verifies pnpm before packaging installs', () => {
    for (const relativePath of [
      '.github/workflows/build.yaml',
      '.github/workflows/release.yaml',
      '.github/workflows/e2e.yaml',
    ]) {
      const yaml = read(relativePath);
      const preferIdx = requireIndex(
        yaml,
        'ci-prefer-windows-pnpm-exe.mjs',
        `${relativePath} prefer`,
      );
      const setupNodeIdx = requireIndex(yaml, 'actions/setup-node@', `${relativePath} setup-node`);
      const verifyIdx = requireIndex(yaml, 'ci-verify-pnpm.mjs', `${relativePath} verify`);
      const installIdx = requireIndex(
        yaml,
        'pnpm install --frozen-lockfile',
        `${relativePath} install`,
      );
      expect(preferIdx, relativePath).toBeLessThan(setupNodeIdx);
      expect(setupNodeIdx, relativePath).toBeLessThan(installIdx);
      expect(verifyIdx, relativePath).toBeLessThan(installIdx);
      expect(yaml, relativePath).toMatch(
        /Prefer native pnpm\.exe on Windows PATH[\s\S]*?if: runner\.os == 'Windows'[\s\S]*?ci-prefer-windows-pnpm-exe\.mjs/,
      );
    }
    expect(read('.github/workflows/build.yaml')).toContain('assert-win-setup-installers.mjs');
    expect(read('.github/workflows/release.yaml')).toContain('assert-win-setup-installers.mjs');
  });

  it('writes job-summary download links for macOS, Linux, and Windows Package jobs', () => {
    const workflow = load(read('.github/workflows/build.yaml'));
    const buildSteps = workflow.jobs.build.steps;

    const macosUpload = buildSteps.find((step) => step.name === 'Upload macOS Artifact');
    expect(macosUpload?.id).toBe('upload_macos');
    const macosSummary = buildSteps.find((step) => step.name === 'Summarize macOS download links');
    expect(macosSummary?.if).toBe("matrix.os == 'macos-latest'");
    expect(macosSummary?.env?.ARTIFACT_URL).toContain('upload_macos.outputs.artifact-url');
    expect(macosSummary?.run).toContain('GITHUB_STEP_SUMMARY');

    const linuxUpload = buildSteps.find((step) => step.name === 'Upload Linux Artifact');
    expect(linuxUpload?.id).toBe('upload_linux');
    const linuxSummary = buildSteps.find((step) => step.name === 'Summarize Linux download links');
    expect(linuxSummary?.if).toBe("matrix.os == 'ubuntu-latest'");
    expect(linuxSummary?.env?.ARTIFACT_URL).toContain('upload_linux.outputs.artifact-url');
    expect(linuxSummary?.run).toContain('GITHUB_STEP_SUMMARY');

    const winSummary = buildSteps.find((step) => step.name === 'Summarize Windows download links');
    expect(winSummary?.if).toBe("matrix.os == 'windows-latest'");
    expect(winSummary?.run).toContain('GITHUB_STEP_SUMMARY');
  });

  it('uploads Windows Setup installers as archive:false direct-download artifacts', () => {
    const workflow = load(read('.github/workflows/build.yaml'));
    const buildSteps = workflow.jobs.build.steps;
    const resolve = buildSteps.find(
      (step) => step.name === 'Resolve Windows Setup paths for upload',
    );
    expect(resolve?.if).toBe("matrix.os == 'windows-latest'");
    expect(resolve?.run).toContain('assertWinSetupInstallers');

    const x64 = buildSteps.find(
      (step) => step.name === 'Upload Windows x64 Setup (direct download)',
    );
    expect(x64?.with?.archive).toBe(false);
    expect(x64?.with?.path).toContain('win_setup.outputs.x64');

    const arm64 = buildSteps.find(
      (step) => step.name === 'Upload Windows arm64 Setup (direct download)',
    );
    expect(arm64?.with?.archive).toBe(false);
    expect(arm64?.with?.path).toContain('win_setup.outputs.arm64');

    const meta = buildSteps.find(
      (step) => step.name === 'Upload Windows meta (latest.yml + README)',
    );
    expect(meta?.with?.name).toContain('test-mesh-client-windows-meta-');
    expect(meta?.with?.archive).toBeUndefined();

    const smokeSteps = workflow.jobs['packaging-smoke'].steps;
    const setupDl = smokeSteps.find((step) => step.name === 'Download Windows Setup installers');
    expect(setupDl?.uses).toContain(`actions/download-artifact@${DOWNLOAD_ARTIFACT_V8_SHA}`);
    expect(setupDl?.with?.pattern).toBe('Mesh-client-Setup-*');
    expect(setupDl?.with?.['merge-multiple']).toBe(true);

    const metaDl = smokeSteps.find((step) => step.name === 'Download Windows meta artifact');
    expect(metaDl?.uses).toContain(`actions/download-artifact@${DOWNLOAD_ARTIFACT_V8_SHA}`);
    expect(metaDl?.with?.name).toContain('test-mesh-client-windows-meta-');
  });

  it('release uploads Windows Setup installers like Build Binaries (split artifacts)', () => {
    const workflow = load(read('.github/workflows/release.yaml'));
    const releaseSteps = workflow.jobs.release.steps;
    const resolve = releaseSteps.find(
      (step) => step.name === 'Resolve Windows Setup paths for upload',
    );
    expect(resolve?.if).toBe("matrix.os == 'windows-latest'");
    expect(resolve?.run).toContain('assertWinSetupInstallers');

    const x64 = releaseSteps.find(
      (step) => step.name === 'Upload Windows x64 Setup (direct download)',
    );
    expect(x64?.with?.archive).toBe(false);
    expect(x64?.with?.path).toContain('win_setup.outputs.x64');

    const arm64 = releaseSteps.find(
      (step) => step.name === 'Upload Windows arm64 Setup (direct download)',
    );
    expect(arm64?.with?.archive).toBe(false);
    expect(arm64?.with?.path).toContain('win_setup.outputs.arm64');

    const meta = releaseSteps.find((step) => step.name === 'Upload Windows meta (latest.yml)');
    expect(meta?.with?.name).toContain('mesh-client-windows-meta-');
    expect(meta?.with?.path).toContain('latest.yml');

    const smokeSteps = workflow.jobs['packaging-smoke'].steps;
    const setupDl = smokeSteps.find((step) => step.name === 'Download Windows Setup installers');
    expect(setupDl?.if).toBe("matrix.artifact_mode == 'windows-split'");
    expect(setupDl?.with?.pattern).toBe('Mesh-client-Setup-*');

    const metaDl = smokeSteps.find((step) => step.name === 'Download Windows meta artifact');
    expect(metaDl?.with?.name).toContain('mesh-client-windows-meta-');
    expect(releaseSteps.find((s) => s.with?.name === 'mesh-client-windows-${{ github.sha }}')).toBe(
      undefined,
    );
  });

  it.each([
    ['build.yaml', 'build'],
    ['release.yaml', 'release'],
  ])('%s carries Windows zips to the smoke jobs and launches them', (file, job) => {
    const workflow = load(read(`.github/workflows/${file}`));
    const steps = workflow.jobs[job].steps;
    const meta = steps.find((step) => step.name?.startsWith('Upload Windows meta'));
    expect(meta?.with?.path).toContain('release/*-win-*.zip');
    const summary = steps.find((step) => step.name === 'Summarize Windows download links');
    expect(summary?.run).toContain('no-install zips');

    const rows = workflow.jobs['packaging-smoke'].strategy.matrix.include.filter(
      (row) => row.artifact_mode === 'windows-split',
    );
    expect(rows).toHaveLength(2);
    for (const arch of ['x64', 'arm64']) {
      const row = rows.find((r) =>
        r.smoke_run.includes(`test-win-nsis-install.mjs --arch ${arch}`),
      );
      expect(row?.smoke_run).toContain(
        `--launch && node scripts/test-win-zip-launch.mjs --arch ${arch}`,
      );
    }
  });

  it('downloads Windows zips for release attestation', () => {
    expect(read('.github/workflows/release.yaml')).toContain("--pattern '*-win-*.zip'");
  });

  it('requires macOS signing and notarization for every release path', () => {
    const workflow = load(read('.github/workflows/release.yaml'));
    const releaseSteps = workflow.jobs.release.steps;
    const secretGate = releaseSteps.find((step) => step.name === 'Validate macOS signing secrets');
    expect(secretGate.if).toBe("matrix.os == 'macos-latest'");
    expect(secretGate.if).not.toContain('github.event_name');

    const completeSecrets = {
      ...process.env,
      CSC_LINK: 'certificate',
      CSC_KEY_PASSWORD: 'password',
      APPLE_ID: 'developer@example.com',
      APPLE_APP_SPECIFIC_PASSWORD: 'app-password',
      APPLE_TEAM_ID: 'ABCD123456',
    };
    expect(spawnSync('bash', ['-c', secretGate.run], { env: completeSecrets }).status).toBe(0);
    for (const required of [
      'CSC_LINK',
      'CSC_KEY_PASSWORD',
      'APPLE_ID',
      'APPLE_APP_SPECIFIC_PASSWORD',
      'APPLE_TEAM_ID',
    ]) {
      expect(
        spawnSync('bash', ['-c', secretGate.run], {
          env: { ...completeSecrets, [required]: '' },
        }).status,
        required,
      ).not.toBe(0);
    }

    const build = releaseSteps.find((step) => step.name === 'Build packages');
    expect(build.env.MESH_CLIENT_MAC_SIGNATURE_POLICY).toContain("&& 'required' || 'optional'");
    expect(build.env.MESH_CLIENT_EXPECTED_MAC_TEAM_ID).toContain('secrets.APPLE_TEAM_ID');

    const smoke = workflow.jobs['packaging-smoke'].steps.find(
      (step) => step.name === 'Run packaging smoke test',
    );
    expect(smoke.env.MESH_CLIENT_MAC_SIGNATURE_POLICY).toContain("&& 'required' || 'optional'");
    expect(smoke.env.MESH_CLIENT_EXPECTED_MAC_TEAM_ID).toContain('secrets.APPLE_TEAM_ID');
    const localPublish = JSON.parse(read('package.json')).scripts['dist:mac:publish'];
    expect(localPublish).toContain('electron-builder --mac --x64 --arm64 --publish never');
    expect(localPublish).not.toContain('--publish always');
    expect(localPublish).toContain('MESH_CLIENT_MAC_SIGNATURE_POLICY=required');
    expect(localPublish.indexOf('verify-mac-packaging.mjs')).toBeLessThan(
      localPublish.indexOf('ci-upload-release-assets.mjs'),
    );
  });

  it('pins checkout and removes persisted credentials before running repository code', () => {
    expect(ciWorkflow.match(new RegExp(`actions/checkout@${CHECKOUT_SHA}`, 'g'))).toHaveLength(8);
    expect(testsWorkflow.match(new RegExp(`actions/checkout@${CHECKOUT_SHA}`, 'g'))).toHaveLength(
      4,
    );
    expect(ciWorkflow.match(/persist-credentials: false/g)).toHaveLength(8);
    expect(testsWorkflow.match(/persist-credentials: false/g)).toHaveLength(4);
  });
});

describe('full-stack sidecar cache', () => {
  const workflow = load(read('.github/workflows/reticulum-sidecar.yaml'));
  const job = workflow.jobs['build-rns-stack'];
  const cacheIndex = job.steps.findIndex((step) => step.uses?.startsWith('Swatinem/rust-cache@'));

  it('restores dependencies after fresh upstream sources and the selected toolchain', () => {
    const cloneIndex = job.steps.findIndex((step) =>
      step.run?.includes('bash scripts/clone-ratspeak-stack.sh'),
    );
    const toolchainIndex = job.steps.findIndex((step) =>
      step.uses?.startsWith('dtolnay/rust-toolchain@'),
    );
    expect(cloneIndex).toBeGreaterThanOrEqual(0);
    expect(toolchainIndex).toBeGreaterThanOrEqual(0);
    expect(cacheIndex).toBeGreaterThan(cloneIndex);
    expect(cacheIndex).toBeGreaterThan(toolchainIndex);
    expect(job.steps[cacheIndex].uses).toMatch(/^Swatinem\/rust-cache@[0-9a-f]{40}$/);
    expect(job.steps[cacheIndex].with).toMatchObject({
      workspaces: 'reticulum-sidecar -> target',
      'cache-bin': false,
      'cache-workspace-crates': false,
    });
  });

  it('isolates matrix targets and retains the action’s job/toolchain cache keys', () => {
    const inputs = job.steps[cacheIndex].with;
    expect(inputs.key).toBe('${{ matrix.target }}');
    const targets = job.strategy.matrix.include.map((row) => row.target);
    expect(new Set(targets).size).toBe(targets.length);
    expect(inputs['shared-key']).toBeUndefined();
    expect(inputs['add-job-id-key']).not.toBe(false);
    expect(inputs['add-rust-environment-hash-key']).not.toBe(false);
  });

  it('always tests and rebuilds before uploading, including on a cache hit', () => {
    const testIndex = job.steps.findIndex((step) =>
      step.run?.startsWith(
        'cargo test --features rns-stack,rns-ble,rns-rnode-tcp -- --test-threads=1',
      ),
    );
    const buildIndex = job.steps.findIndex((step) =>
      step.run?.startsWith('cargo build --release --target'),
    );
    const uploadIndex = job.steps.findIndex((step) =>
      step.uses?.startsWith('actions/upload-artifact@'),
    );
    expect(testIndex).toBeGreaterThan(cacheIndex);
    expect(buildIndex).toBeGreaterThan(testIndex);
    expect(uploadIndex).toBeGreaterThan(buildIndex);
    for (const step of job.steps.filter((step) => step.run?.includes('cargo '))) {
      expect(step.if).toBeUndefined();
      expect(step['continue-on-error']).toBeUndefined();
      expect(step['working-directory']).toBe('reticulum-sidecar');
    }
    expect(job.if).toBeUndefined();
    expect(job['continue-on-error']).toBeUndefined();
  });
});

describe('Windows ARM64 sidecar builds', () => {
  const workflow = read('.github/workflows/reticulum-sidecar.yaml');
  const variants = [
    { suffix: '', features: '', artifact: 'mesh-client-reticulum-win-arm64' },
    {
      suffix: '-rns-stack',
      features: ' --features rns-stack,rns-ble,rns-rnode-tcp',
      artifact: 'mesh-client-reticulum-rns-win-arm64',
    },
  ];

  function job(name) {
    const body = workflow.split(`\n  ${name}:\n`)[1];
    expect(body, `job ${name}`).toBeDefined();
    return body.split(/\n {2}[\w-]+:\n/)[0];
  }

  it.each(variants)('keeps $artifact builds and matching Windows host tests', (variant) => {
    const native = job(`build${variant.suffix}`);
    expect(native).toContain('os: windows-latest');
    expect(native).toContain('target: x86_64-pc-windows-msvc');
    const testStep = native
      .split('\n      - ')
      .find((step) => step.startsWith('name: Test sidecar'));
    expect(testStep).toBeDefined();
    const expectedTestRun =
      variant.features === ''
        ? 'run: cargo test'
        : `run: cargo test${variant.features} -- --test-threads=1`;
    expect(testStep.split('\n').map((line) => line.trim())).toContain(expectedTestRun);
    expect(testStep).not.toMatch(/\bif:|cargo build/);
    expect(native).not.toMatch(/continue-on-error:/);

    const arm64 = job(`build-windows-arm64${variant.suffix}`);
    expect(arm64).toContain('runs-on: windows-latest');
    expect(arm64).not.toMatch(/cargo test|\bif:|continue-on-error:/);
    expect(arm64).toContain(
      `run: cargo build --release --target aarch64-pc-windows-msvc${variant.features}\n`,
    );
    expect(arm64).toContain('working-directory: reticulum-sidecar');
    expect(arm64).toContain(`name: ${variant.artifact}\n`);
    expect(arm64).toContain(
      'path: reticulum-sidecar/target/aarch64-pc-windows-msvc/release/mesh-client-reticulum.exe',
    );
  });

  it.each(variants)(
    'caches dependencies after fresh source/toolchain setup for $artifact',
    (variant) => {
      const arm64 = job(`build-windows-arm64${variant.suffix}`);
      const clone = requireIndex(arm64, 'run: bash scripts/clone-ratspeak-stack.sh', 'clone');
      const toolchain = requireIndex(arm64, 'targets: aarch64-pc-windows-msvc', 'toolchain');
      const cache = requireIndex(arm64, 'uses: Swatinem/rust-cache@', 'cache');
      const build = requireIndex(arm64, 'run: cargo build', 'build');
      expect(clone).toBeLessThan(cache);
      expect(toolchain).toBeLessThan(cache);
      expect(cache).toBeLessThan(build);
      expect(arm64).toMatch(/Swatinem\/rust-cache@[0-9a-f]{40}\n/);
      expect(arm64).toContain('workspaces: reticulum-sidecar -> target');
      expect(arm64).toContain('key: aarch64-pc-windows-msvc');
      expect(arm64).toContain('cache-workspace-crates: false');
      expect(arm64).not.toMatch(/shared-key:|add-job-id-key: false/);
    },
  );
});
