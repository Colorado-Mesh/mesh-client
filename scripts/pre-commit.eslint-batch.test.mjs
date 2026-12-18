// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PRE_COMMIT = path.join(ROOT, '.githooks/pre-commit');

/**
 * @param {string} line
 * @returns {boolean}
 */
function isEslintInvocation(line) {
  const trimmed = line.trimStart();
  return trimmed.startsWith('pnpm exec eslint') || trimmed.startsWith('pnpm  exec eslint');
}

/** Options that consume the following argument as their value. */
const OPTIONS_TAKING_VALUE = new Set(['--max-warnings', '--concurrency']);

/**
 * Safe form: `pnpm exec eslint <options> -- "$@"` (+ optional `|| exit 1`), where every
 * argument before `--` is an option so staged paths reach eslint literally.
 * @param {string} line
 * @returns {boolean}
 */
function isSafeEslintInvocation(line) {
  const PREFIX = 'pnpm exec eslint ';
  const SUFFIX = ' -- "$@"';
  const trimmed = line.trim().replace(/ \|\| exit 1$/, '');
  if (!trimmed.startsWith(PREFIX) || !trimmed.endsWith(SUFFIX)) return false;

  const args = trimmed.slice(PREFIX.length, -SUFFIX.length).split(' ').filter(Boolean);
  let sawMaxWarnings = false;
  let sawConcurrency = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg.startsWith('-')) return false;
    if (arg === '--max-warnings' || arg.startsWith('--max-warnings=')) sawMaxWarnings = true;
    if (arg === '--concurrency' || arg.startsWith('--concurrency=')) sawConcurrency = true;
    if (OPTIONS_TAKING_VALUE.has(arg)) {
      // A value-taking option with no following token is a malformed invocation.
      if (i + 1 >= args.length) return false;
      i += 1;
    }
  }
  return sawMaxWarnings && sawConcurrency;
}

describe('pre-commit eslint single-pass', () => {
  const hook = fs.readFileSync(PRE_COMMIT, 'utf8');
  const lines = hook.split(/\r?\n/);
  const invocations = lines.filter(isEslintInvocation);

  it('runs one staged eslint with --concurrency 2 and -- so paths stay literal', () => {
    expect(invocations.length).toBe(2);
    const stagedInvocations = invocations.filter((line) => line.includes(' -- "$@"'));
    expect(stagedInvocations).toHaveLength(1);
    expect(isSafeEslintInvocation(stagedInvocations[0])).toBe(true);

    expect(hook).toMatch(/NODE_OPTIONS=.*max-old-space-size=8192/);
    expect(hook).not.toMatch(/\$# -eq 50/);

    for (const line of lines) {
      const hasXargs = line.includes('xargs');
      const hasEslint = line.includes('eslint');
      expect(hasXargs && hasEslint, `xargs+eslint on one line: ${line}`).toBe(false);
    }
  });

  it('runs full-repo CI eslint when lint tooling or dependency manifests change', () => {
    const fullLint = invocations.find((line) => !line.includes(' -- "$@"'));
    expect(fullLint).toBeDefined();
    expect(fullLint).toContain('eslint .');
    expect(fullLint).toContain('--max-warnings 0');
    expect(fullLint).toContain('--config eslint.ci.config.mjs');
    expect(fullLint).toContain('--no-warn-ignored');
    expect(fullLint).toContain('--concurrency 2');
    expect(hook).toContain(
      'pnpm exec eslint . --max-warnings 0 --config eslint.ci.config.mjs --no-warn-ignored --concurrency 2',
    );
    expect(hook).toContain(
      '^(package\\.json|pnpm-lock\\.yaml|pnpm-workspace\\.yaml|\\.npmrc|eslint\\.config\\.mjs|eslint\\.ci\\.config\\.mjs|tsconfig[^/]*\\.json)$',
    );
    expect(hook).toContain('pre-commit: skip full-repo eslint (no lint toolchain paths staged)');
  });
});
