// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PRE_COMMIT = path.join(ROOT, '.githooks/pre-commit');
const LICENSES_WORKFLOW = path.join(ROOT, '.github/workflows/third-party-licenses.yaml');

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
    expect(hook).toMatch(/git diff --cached --name-only --diff-filter=ACMRD/);
    expect(hook).toMatch(/staged_all_match\(\)\s*\{\s*grep -qE "\$1" "\$STAGED_ALL_LIST"/);
    const gateIdx = hook.indexOf('SEMGREP_RULES_CHANGED=0');
    const gate = hook.slice(gateIdx, hook.indexOf('pnpm run check:semgrep-rules'));
    expect(gate).toMatch(/staged_all_match '.*\\\.semgrep\\\.yml/);
    expect(gate).not.toContain('if staged_match');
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
