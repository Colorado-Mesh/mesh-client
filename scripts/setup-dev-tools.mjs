#!/usr/bin/env node
/**
 * Soft prepare entrypoint: set core.hooksPath, then optionally run the Bash
 * helper for Graphify/codegraph warn-only checks when Bash is available.
 * Always exits 0 — never fails pnpm install / prepare.
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { planHooksPathFix } from './setup-dev.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..');

/**
 * @param {string} command
 * @param {string[]} args
 * @param {{ inherit?: boolean }} [opts]
 * @returns {{ status: number, stdout: string }}
 */
function run(command, args, opts = {}) {
  const res = spawnSync(command, args, {
    cwd: repoRoot,
    encoding: 'utf8',
    stdio: opts.inherit === false ? 'pipe' : 'inherit',
  });
  return {
    status: res.status ?? 1,
    stdout: ((res.stdout || '') + (res.stderr || '')).trim(),
  };
}

/**
 * @param {string} command
 * @param {string[]} args
 * @returns {string | null}
 */
function commandOutput(command, args) {
  const res = spawnSync(command, args, { encoding: 'utf8', stdio: 'pipe' });
  if (res.status !== 0) return null;
  return (res.stdout || res.stderr || '').trim();
}

function ensureHooksPath() {
  const gitDirExists = existsSync(join(repoRoot, '.git'));
  const current = commandOutput('git', ['config', '--get', 'core.hooksPath']);
  const plan = planHooksPathFix({
    gitDirExists,
    currentHooksPath: current,
    repoHooksPathResolved: resolve(join(repoRoot, '.githooks')),
  });
  if (plan.action === 'skip-no-git') {
    console.log('setup-dev-tools: no .git directory — skipping hooksPath');
    return;
  }
  if (plan.action === 'ok') {
    console.log(`setup-dev-tools: core.hooksPath already ${plan.target}`);
    return;
  }
  const res = run('git', ['config', 'core.hooksPath', plan.target], { inherit: true });
  if (res.status !== 0) {
    console.warn(
      'setup-dev-tools: could not set core.hooksPath=.githooks — run: git config core.hooksPath .githooks',
    );
    return;
  }
  console.log('setup-dev-tools: set git config core.hooksPath .githooks');
}

/**
 * @returns {string | null} bash executable or null
 */
function resolveBash() {
  const lookup =
    process.platform === 'win32'
      ? commandOutput('where.exe', ['bash'])
      : commandOutput('which', ['bash']);
  if (lookup) {
    const first = lookup
      .split(/\r?\n/)
      .map((s) => s.trim())
      .find(Boolean);
    if (first) return first;
  }
  // Common Git-for-Windows path when bash is not on PATH in some shells.
  const gitBash = 'C:\\Program Files\\Git\\bin\\bash.exe';
  if (process.platform === 'win32' && existsSync(gitBash)) return gitBash;
  return null;
}

function runOptionalBashHelper() {
  const helper = join(repoRoot, 'scripts', 'setup-dev-tools.sh');
  if (!existsSync(helper)) {
    console.warn('setup-dev-tools: optional helper scripts/setup-dev-tools.sh missing — skipping');
    return;
  }
  const bash = resolveBash();
  if (!bash) {
    console.warn(
      'setup-dev-tools: Bash not found — skipping optional Graphify/codegraph warn helper (hooks already handled)',
    );
    return;
  }
  const res = run(bash, [helper], { inherit: true });
  if (res.status !== 0) {
    console.warn('setup-dev-tools: optional Bash helper exited non-zero (continuing)');
  }
}

ensureHooksPath();
runOptionalBashHelper();
process.exit(0);
