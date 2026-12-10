// @vitest-environment node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PRE_COMMIT = path.join(ROOT, '.githooks/pre-commit');
const LICENSES_WORKFLOW = path.join(ROOT, '.github/workflows/third-party-licenses.yaml');

/** Run the hook's staged-list construction against `cwd` and return both lists. */
function runStagedListSnippet(hookSource, cwd) {
  const start = hookSource.indexOf('STAGED_LIST=$(mktemp)');
  const helper = hookSource.indexOf('staged_all_match() {');
  const helperEnd = hookSource.indexOf('\n}\n', helper) + 3;
  expect(start).toBeGreaterThan(-1);
  expect(helper).toBeGreaterThan(start);
  const snippet = hookSource.slice(start, helperEnd);
  const script = `set -e
fail() { echo "FAIL: $1" >&2; exit 1; }
${snippet}
echo "---ALL---"
cat "$STAGED_ALL_LIST"
echo "---LIST---"
cat "$STAGED_LIST"
`;
  const scriptPath = path.join(cwd, 'list-snippet.sh');
  fs.writeFileSync(scriptPath, script);
  const result = spawnSync('sh', [scriptPath], { cwd, encoding: 'utf8' });
  expect(result.status, result.stderr).toBe(0);
  const [allPart, listPart] = result.stdout.split('---LIST---');
  return {
    all: allPart.replace('---ALL---', '').split('\n').filter(Boolean),
    list: listPart.split('\n').filter(Boolean),
  };
}

function initRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-precommit-list-'));
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
    expect(result.status, result.stderr).toBe(0);
  };
  git('init', '-q');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  fs.writeFileSync(path.join(dir, '.semgrep.yml'), 'rules: []\n');
  fs.writeFileSync(path.join(dir, 'keep.txt'), 'keep\n');
  git('add', '.semgrep.yml', 'keep.txt');
  git('commit', '-qm', 'initial');
  return { dir, git };
}

/**
 * Semgrep is local-only by policy: CI and release never install it
 * (`scripts/requirements-semgrep.txt`). The pre-commit hook therefore must not
 * require it for commits that cannot change code or Semgrep rules — the
 * third-party-licenses workflow commits `docs/third-party-licenses.md` from CI
 * with git hooks enabled, which previously failed on `check:semgrep-rules`.
 */
describe('pre-commit local-only Semgrep gate', () => {
  const hook = fs.readFileSync(PRE_COMMIT, 'utf8');
  const licensesWorkflow = fs.readFileSync(LICENSES_WORKFLOW, 'utf8');

  it('runs check:semgrep-rules only when code or Semgrep inputs are staged', () => {
    expect(hook).toMatch(
      /if \[ -s "\$SEMGREP_LIST" \] \|\| \[ "\$SEMGREP_RULES_CHANGED" -eq 1 \]; then\s+pnpm run check:semgrep-rules/,
    );
    const gateIdx = hook.indexOf('SEMGREP_RULES_CHANGED=0');
    const rulesIdx = hook.indexOf('pnpm run check:semgrep-rules');
    expect(gateIdx).toBeGreaterThan(-1);
    expect(rulesIdx).toBeGreaterThan(gateIdx);
    const gate = hook.slice(gateIdx, rulesIdx);
    expect(gate).toContain('scripts/semgrep-tests/');
    expect(gate).toContain('\\.semgrep\\.yml');
  });

  it('gates Semgrep rule inputs on the deletion-aware staged list', () => {
    // Deleting .semgrep.yml must still run the rule fixtures, but the
    // formatting/lint lists intentionally exclude deletions.
    expect(hook).toMatch(/git diff --cached --no-renames --name-only --diff-filter=ACMRD/);
    expect(hook).toMatch(/staged_all_match\(\)\s*\{\s*grep -qE "\$1" "\$STAGED_ALL_LIST"/);
    const gateIdx = hook.indexOf('SEMGREP_RULES_CHANGED=0');
    const gate = hook.slice(gateIdx, hook.indexOf('pnpm run check:semgrep-rules'));
    expect(gate).toMatch(/staged_all_match '.*\\\.semgrep\\\.yml/);
    expect(gate).not.toContain('if staged_match');
  });

  it('keeps a deletion-only staged set on the deletion-aware list', () => {
    const { dir, git } = initRepo();
    try {
      git('rm', '-q', '.semgrep.yml');
      const lists = runStagedListSnippet(hook, dir);
      // HEAD fallback must not fire: keep.txt is not in the index change.
      expect(lists.all).toEqual(['.semgrep.yml']);
      expect(lists.list).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('records both paths for a renamed Semgrep input', () => {
    const { dir, git } = initRepo();
    try {
      git('mv', '.semgrep.yml', 'rules.yml');
      const lists = runStagedListSnippet(hook, dir);
      expect(lists.all).toContain('.semgrep.yml');
      expect(lists.all).toContain('rules.yml');
      // The formatting list keeps its existing rename behavior (R excluded).
      expect(lists.list).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps the license automation commit docs-only', () => {
    const addPaths = /add-paths: \|\r?\n([\s\S]*?)\r?\n\r?\n/.exec(licensesWorkflow);
    expect(addPaths).not.toBeNull();
    const paths = addPaths[1]
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    // A code path here would make the CI commit run source scanners without the
    // local-only Semgrep install.
    expect(paths).toEqual(['docs/third-party-licenses.md']);
  });

  it('does not install Semgrep in the license workflow', () => {
    expect(licensesWorkflow).not.toMatch(/semgrep/i);
  });
});
