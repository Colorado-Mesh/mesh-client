// @vitest-environment node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { load } from 'js-yaml';
import { describe, expect, it } from 'vitest';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workflow = load(fs.readFileSync(path.join(root, '.github/workflows/codeql.yaml'), 'utf8'));
const job = workflow.jobs.analyze;
const scope = workflow.jobs.scope;
const filter = scope.steps[0];
const filters = load(filter.with.filters);
const swiftInputs = filters.swift;
const selected = "matrix.language != 'swift' || needs.scope.outputs.swift == 'true'";

/** Run the scope job's matrix step and parse the matrix it writes to GITHUB_OUTPUT. */
function matrixFromStep(script, swift) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codeql-matrix-'));
  const githubOutput = path.join(dir, 'output');
  const result = spawnSync('bash', ['-c', script], {
    env: { ...process.env, SWIFT: swift, GITHUB_OUTPUT: githubOutput },
    encoding: 'utf8',
  });
  expect(result.status, result.stderr).toBe(0);
  const line = fs
    .readFileSync(githubOutput, 'utf8')
    .split('\n')
    .find((entry) => entry.startsWith('matrix='));
  expect(line).toBeTruthy();
  return JSON.parse(line.slice('matrix='.length));
}

/** Small, portable glob syntax shared by the workflow filter and Node's matcher. */
function selectsSwift(file) {
  return swiftInputs.some((pattern) => path.matchesGlob(file, pattern));
}

describe('CodeQL advanced workflow', () => {
  it('retains all six languages, extended queries and Windows C# / Swift autobuild', () => {
    expect(job.strategy['fail-fast']).toBe(false);
    expect(job.strategy.matrix.include).toBe('${{ fromJson(needs.scope.outputs.matrix) }}');
    const matrixStep = scope.steps.find((step) => step.id === 'matrix');
    const script = matrixStep.run;
    for (const language of ['actions', 'javascript-typescript', 'python', 'rust']) {
      expect(script).toContain(`language: '${language}'`);
    }
    expect(script).toContain("language: 'csharp'");
    expect(script).toContain(
      "{ language: 'csharp', os: 'windows-latest', 'build-mode': 'autobuild' }",
    );
    // Windows App SDK self-contained rejects AnyCPU; CodeQL autobuild needs a default RID.
    expect(fs.readFileSync(path.join(root, 'native/ai/windows/MeshAi.csproj'), 'utf8')).toContain(
      '<RuntimeIdentifier>win-x64</RuntimeIdentifier>',
    );
    expect(script).toContain("language: 'swift'");
    expect(script).toContain("os: 'macos-latest'");
    expect(script).toContain("'build-mode': 'autobuild'");
    expect(script).toContain("process.env.SWIFT === 'true'");
    const withSwift = matrixFromStep(script, 'true');
    const withoutSwift = matrixFromStep(script, 'false');
    expect(
      withoutSwift.some(
        (row) =>
          row.language === 'csharp' &&
          row.os === 'windows-latest' &&
          row['build-mode'] === 'autobuild',
      ),
    ).toBe(true);
    for (const language of ['actions', 'javascript-typescript', 'python', 'rust']) {
      expect(
        withoutSwift.some(
          (row) =>
            row.language === language && row.os === 'ubuntu-latest' && row['build-mode'] === 'none',
        ),
      ).toBe(true);
    }
    expect(withSwift.some((row) => row.language === 'swift' && row.os === 'macos-latest')).toBe(
      true,
    );
    expect(withoutSwift.some((row) => row.language === 'swift')).toBe(false);
    expect(withoutSwift.map((row) => row.language)).toEqual([
      'actions',
      'csharp',
      'javascript-typescript',
      'python',
      'rust',
    ]);
    const init = job.steps.find((step) => step.name === 'Initialize CodeQL');
    expect(init.with.queries).toBe('security-extended');
    expect(init.with['build-mode']).toBe('${{ matrix.build-mode }}');
    expect(init.with['dependency-caching']).toBe(true);
    expect(load(init.with.config)).toEqual({
      'threat-models': ['remote'],
      // Intentionally vulnerable Semgrep fixtures must not be analyzed.
      'paths-ignore': ['.rsstack', 'reticulum-sidecar/vendor', 'scripts/semgrep-tests/**'],
    });
    const clone = job.steps.find((step) => step.name === 'Clone Ratspeak stack');
    expect(clone.if).toBe("matrix.language == 'rust'");
    expect(clone.run).toBe('bash scripts/clone-ratspeak-stack.sh');
    expect(job.steps.indexOf(clone)).toBeLessThan(job.steps.indexOf(init));
    expect(init.with['config-file']).toBeUndefined();
    const build = job.steps.find((step) => step.name === 'Autobuild compiled languages');
    expect(build.if).toBe(
      "matrix['build-mode'] == 'autobuild' && (matrix.language != 'swift' || needs.scope.outputs.swift == 'true')",
    );
    expect(build.uses).toMatch(/^github\/codeql-action\/autobuild@[a-f0-9]{40}$/);
    expect(job.steps.filter((step) => step.uses?.includes('/autobuild@'))).toHaveLength(1);
  });

  it('gives the Swift autobuild 60 minutes and every other language 30', () => {
    // The Swift autobuild compiles native/ai/mlx and its MLX dependencies (up to about 30 minutes
    // on a hosted macOS runner), so a shared 30-minute limit cancelled it on most finished runs.
    expect(job['timeout-minutes']).toBe("${{ matrix.language == 'swift' && 60 || 30 }}");
  });

  it('clones every sidecar path dependency into the folder CodeQL ignores', () => {
    const manifest = fs.readFileSync(path.join(root, 'reticulum-sidecar/Cargo.toml'), 'utf8');
    const dependencyPaths = [...manifest.matchAll(/^path = "(\.\.\/[^"]+)"$/gm)].map(
      (match) => match[1],
    );
    expect(dependencyPaths.length).toBeGreaterThan(0);
    for (const dependencyPath of dependencyPaths) {
      expect(dependencyPath.startsWith('../.rsstack/')).toBe(true);
    }
  });

  it('limits only unchanged PR Swift inputs and fails closed on detector errors', () => {
    expect(job.needs).toBe('scope');
    expect(scope.outputs.swift).toBe(
      "${{ github.event_name != 'pull_request' || steps.filter.outcome != 'success' || " +
        "steps.filter.outputs.all_count == '' || steps.filter.outputs.all_count >= 3000 || " +
        "steps.filter.outputs.swift != 'false' }}",
    );
    expect(filter.if).toBe("github.event_name == 'pull_request'");
    expect(filter['continue-on-error']).toBe(true);
    expect(filter.uses).toMatch(/^dorny\/paths-filter@[a-f0-9]{40}$/);
    expect(scope.permissions).toEqual({ contents: 'read', 'pull-requests': 'read' });
    expect(scope.steps).toHaveLength(3);
    expect(scope.outputs.matrix).toBe('${{ steps.matrix.outputs.matrix }}');
    expect(filters.all).toEqual(['**']);
    for (const file of ['README.md', 'native/ai/apple/main.swift']) {
      expect(path.matchesGlob(file, filters.all[0])).toBe(true);
    }
    for (const step of job.steps.filter(
      (step) =>
        step.uses && !step.uses.includes('/autobuild@') && !step.uses.includes('upload-artifact@'),
    )) {
      expect(step.if).toBe(selected);
    }
    const swiftSkipNote = scope.steps.find((step) => step.name === 'Record unchanged Swift inputs');
    expect(swiftSkipNote.if).toBe(
      "github.event_name == 'pull_request' && steps.filter.outcome == 'success' && " +
        "steps.filter.outputs.all_count != '' && steps.filter.outputs.all_count < 3000 && " +
        "steps.filter.outputs.swift == 'false'",
    );
    expect(job.steps.find((step) => step.name === 'Record unchanged Swift inputs')).toBeUndefined();
  });

  it('does not record unchanged Swift inputs when the PR file list is truncated', () => {
    const truncatedNoteIf =
      "github.event_name == 'pull_request' && steps.filter.outcome == 'success' && " +
      "steps.filter.outputs.all_count != '' && steps.filter.outputs.all_count < 3000 && " +
      "steps.filter.outputs.swift == 'false'";
    const swiftSkipNote = scope.steps.find((step) => step.name === 'Record unchanged Swift inputs');
    expect(swiftSkipNote.if).toBe(truncatedNoteIf);
    expect(scope.outputs.swift).toContain('steps.filter.outputs.all_count >= 3000');
    const matrixStep = scope.steps.find((step) => step.id === 'matrix');
    expect(matrixStep.run).toContain("process.env.SWIFT === 'true'");
    const withSwiftWhenListTruncated = matrixFromStep(matrixStep.run, 'true');
    expect(withSwiftWhenListTruncated.some((row) => row.language === 'swift')).toBe(true);
  });

  it.each([
    'Package.swift',
    'native/ai/apple/main.swift',
    'native/ai/apple/deleted.swift',
    'native/ai/apple/future/new.swift',
    'other/new.swift',
    'native/ai/apple/Package.resolved',
    'scripts/build-ai-helper.mjs',
    'scripts/codeql-workflow.test.mjs',
    '.github/workflows/codeql.yaml',
    '.github/codeql/codeql-config.yml',
    '.github/codeql/README.md',
  ])('scans Swift when its source, build or analysis input changes: %s', (file) => {
    expect(selectsSwift(file)).toBe(true);
  });

  // The Swift helper's dependencies are Swift packages under native/ai, not pnpm packages, and
  // other workflows do not feed the Swift build, so CI and dependency PRs skip the macOS build.
  it.each([
    'README.md',
    'docs/ci-cd.md',
    'src/renderer/App.tsx',
    'src/main/database.ts',
    'package.json',
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
    '.github/workflows/tests.yaml',
    '.github/workflows/release.yaml',
    '.github/dependabot.yml',
  ])('avoids a redundant Swift PR build for %s', (file) => {
    expect(selectsSwift(file)).toBe(false);
  });

  it('validates PRs and dispatches without uploading until the explicit migration switch', () => {
    const enabled =
      "github.event_name == 'pull_request' || github.event_name == 'workflow_dispatch' || " +
      "vars.CODEQL_ADVANCED_ENABLED == 'true'";
    expect(job.if).toBe(enabled);
    expect(scope.if).toBe(enabled);
    const analyze = job.steps.find((step) => step.name === 'Perform CodeQL Analysis');
    expect(analyze.with.upload).toBe(
      "${{ vars.CODEQL_ADVANCED_ENABLED == 'true' && 'always' || 'never' }}",
    );
    expect(analyze.with.category).toBe('/language:${{ matrix.language }}');
    expect(job.permissions).toEqual({ contents: 'read', 'security-events': 'write' });
    expect(workflow.permissions).toEqual({ contents: 'read' });
    expect(job.steps[0].with['persist-credentials']).toBe(false);
  });

  it('scans protected events and retains independent per-language SARIF artifacts', () => {
    expect(workflow.on).toEqual({
      push: { branches: ['main'] },
      pull_request: { branches: ['main'] },
      merge_group: null,
      schedule: [{ cron: '23 7 * * 1' }],
      workflow_dispatch: null,
    });
    expect(workflow.concurrency['cancel-in-progress']).toBe(true);
    expect(workflow.concurrency.group).toContain('github.event.pull_request.number || github.ref');
    const artifact = job.steps.find((step) => step.name === 'Upload analysis results');
    expect(artifact.if).toBe(`always() && (${selected})`);
    expect(artifact.with.name).toBe('codeql-sarif-${{ matrix.language }}');
    expect(artifact.with.path).toBe('${{ runner.temp }}/codeql-results');
    expect(artifact.with['retention-days']).toBe(7);
  });
});
