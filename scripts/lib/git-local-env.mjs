import { spawnSync } from 'node:child_process';

/**
 * Environment for a child process that must not act on the caller's repository.
 *
 * Git exports repository locations to hooks (GIT_INDEX_FILE on commit, GIT_DIR from a linked
 * worktree). They override the working directory, so a test fixture that inherits them runs
 * its `git init`, `git config`, `git commit` and `git tag` in the developer's repository.
 *
 * @param {string} label log prefix of the calling script
 * @param {{ env?: NodeJS.ProcessEnv, platform?: NodeJS.Platform }} [opts]
 * @returns {NodeJS.ProcessEnv | null} null, after logging, when Git cannot name the variables;
 *   the caller must then fail instead of starting the child
 */
export function withoutLocalGitEnv(label, opts = {}) {
  const { env = process.env, platform = process.platform } = opts;
  const localEnvVars = spawnSync('git', ['rev-parse', '--local-env-vars'], { encoding: 'utf8' });
  if (localEnvVars.error || localEnvVars.status !== 0) {
    console.error(
      `${label}: failed to identify Git environment variables:`,
      localEnvVars.error?.message ?? localEnvVars.stderr,
    );
    return null;
  }
  // OS-specific: Windows environment names are case-insensitive, including Git's.
  const normalizeEnvName = (name) => (platform === 'win32' ? name.toUpperCase() : name);
  const localNames = new Set(localEnvVars.stdout.trim().split(/\r?\n/).map(normalizeEnvName));
  return Object.fromEntries(
    Object.entries(env).filter(([key]) => !localNames.has(normalizeEnvName(key))),
  );
}
