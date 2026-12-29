#!/usr/bin/env node
// SPDX-FileCopyrightText: 2026 mesh-client contributors
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Fetch the pinned quantlinks sources into `.quantlinks/` and build or test
 * `quantlinks-sidecar`. Cargo cannot resolve git dependencies from a SHA-256
 * repository, so git itself fetches one exact commit.
 *
 * Usage: node scripts/quantlinks-sidecar.mjs [fetch|build|test]
 *
 * Failure point: an unreachable commit, or local changes in `.quantlinks/`.
 * The script exits non-zero and leaves local work untouched.
 * Fallback: none. `MESH_CLIENT_QUANTLINKS_LOCAL=1` accepts an unpinned or
 * linked checkout for local development; CI and release builds refuse it.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, rmdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { withoutLocalGitEnv } from './lib/git-local-env.mjs';
import { joinUnderRoot } from './lib/path-under-root.mjs';

const LABEL = 'quantlinks-sidecar';
const REPOSITORY = 'https://github.com/quantlinks/quantlinks.git';
// Branch feat/access-onboarding of quantlinks, until the access crates are released.
export const QUANTLINKS_PIN = '8b2372ce1509c86b175454be14c728d88d90bd967a2a2920bce5177c90b96f11';

const CARGO = {
  build: ['build', '--locked'],
  test: ['test', '--locked'],
};

function git(cwd, env, args) {
  const result = spawnSync('git', args, { cwd, env, encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`git ${args[0]} failed: ${result.error?.message ?? result.stderr.trim()}`);
  }
  return result.stdout.trim();
}

function head(dir, env) {
  const result = spawnSync('git', ['rev-parse', '--verify', '--quiet', 'HEAD'], {
    cwd: dir,
    env,
    encoding: 'utf8',
  });
  // Null on a fresh repository whose first fetch failed.
  return result.status === 0 ? result.stdout.trim() : null;
}

/**
 * Makes `dir` a clean checkout of `pin`.
 * @param {{ dir: string, repository?: string, pin?: string, env?: NodeJS.ProcessEnv }} opts
 */
export function provisionCheckout({
  dir,
  repository = REPOSITORY,
  pin = QUANTLINKS_PIN,
  env = process.env,
}) {
  const present = lstatSync(dir, { throwIfNoEntry: false });
  if (env.MESH_CLIENT_QUANTLINKS_LOCAL === '1') {
    if (env.CI || env.GITHUB_ACTIONS || env.MESH_CLIENT_BUILD_CHANNEL === 'release') {
      throw new Error('MESH_CLIENT_QUANTLINKS_LOCAL is refused in CI and release builds');
    }
    if (!existsSync(dir))
      throw new Error(`MESH_CLIENT_QUANTLINKS_LOCAL needs a checkout at ${dir}`);
    console.error(`${LABEL}: using the local checkout at ${dir} without checking the pin`);
    return;
  }
  if (present?.isSymbolicLink()) {
    throw new Error(`${dir} is a link; set MESH_CLIENT_QUANTLINKS_LOCAL=1 to build against it`);
  }
  if (!/^[0-9a-f]{64}$/.test(pin)) throw new Error('the quantlinks pin must be a full SHA-256 id');
  const gitEnv = withoutLocalGitEnv(LABEL, { env });
  if (!gitEnv) throw new Error('cannot prepare the git environment');

  if (!present) {
    mkdirSync(dir);
    try {
      git(dir, gitEnv, ['init', '--quiet', '--object-format=sha256']);
    } catch (err) {
      rmdirSync(dir);
      throw err;
    }
  } else if (!existsSync(joinUnderRoot(dir, '.git'))) {
    throw new Error(`${dir} exists and is not a git checkout`);
  }
  if (git(dir, gitEnv, ['status', '--porcelain'])) {
    throw new Error(`${dir} has local changes; commit them or set MESH_CLIENT_QUANTLINKS_LOCAL=1`);
  }
  if (head(dir, gitEnv) === pin) return;
  console.error(`${LABEL}: fetching quantlinks ${pin}`);
  git(dir, gitEnv, ['fetch', '--quiet', '--depth=1', '--no-tags', repository, pin]);
  git(dir, gitEnv, ['checkout', '--quiet', '--detach', pin]);
  const now = head(dir, gitEnv);
  if (now !== pin) throw new Error(`expected ${pin} but checked out ${now}`);
}

export function main(argv, root) {
  const [command = 'build'] = argv;
  if (argv.length > 1 || (command !== 'fetch' && !Object.hasOwn(CARGO, command))) {
    console.error(`Usage: node scripts/${LABEL}.mjs [fetch|build|test]`);
    return 2;
  }
  try {
    provisionCheckout({ dir: joinUnderRoot(root, '.quantlinks') });
  } catch (err) {
    console.error(`${LABEL}: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
  if (command === 'fetch') return 0;
  const built = spawnSync('cargo', CARGO[command], {
    cwd: joinUnderRoot(root, 'quantlinks-sidecar'),
    stdio: 'inherit',
  });
  if (built.error) console.error(`${LABEL}: cannot run cargo: ${built.error.message}`);
  return built.status ?? 1;
}

const self = fileURLToPath(import.meta.url);
if (process.argv[1] && path.basename(process.argv[1]) === path.basename(self)) {
  process.exitCode = main(process.argv.slice(2), path.dirname(path.dirname(self)));
}
