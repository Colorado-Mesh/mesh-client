/**
 * Shared scan roots for the repo's local policy checks.
 *
 * Every `scripts/check-*.mjs` policy gate used to hard-code its own directory
 * list, which is how `mobile/` and root-level build configs stayed outside the
 * gates while CodeQL still scanned them. Add new source areas here once instead
 * of editing each checker.
 */
import fs from 'node:fs';
import path from 'node:path';

import { joinUnderRoot } from './path-under-root.mjs';

/**
 * Directories scanned by policy checks, relative to the repo root.
 *
 * `mobile/` only exists on branches that add the mobile app; missing roots are
 * skipped so the same list works on every branch.
 */
export const SOURCE_ROOT_NAMES = ['src', 'scripts', 'mobile'];

/**
 * Directories that never contain authored source. Walkers must skip these or
 * a checkout with build output produces false findings.
 */
const SKIP_DIR_NAMES = new Set([
  'node_modules',
  'dist',
  'dist-electron',
  'coverage',
  '.git',
  'target',
  'release',
  'test-results',
]);

/**
 * Root-level build/test configs that ship runtime behavior and are scanned by
 * CodeQL. Kept narrow: only configs that can contain executable logic.
 */
const ROOT_CONFIG_RE = /^(?:vite|vitest|playwright|esbuild)[\w.-]*\.(?:mts|cts|ts|mjs|cjs)$/;

/** Test files are still authored source; callers decide whether to include them. */
const TEST_FILE_RE = /\.(?:test|spec)\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;

/**
 * @param {string} name
 * @returns {boolean}
 */
export function isTestFileName(name) {
  return TEST_FILE_RE.test(name);
}

/**
 * @param {string} name
 * @returns {boolean}
 */
export function isRootConfigFileName(name) {
  return ROOT_CONFIG_RE.test(name);
}

/**
 * Resolve a list of root-relative directories, dropping ones that do not exist.
 *
 * @param {string} root Absolute repo root.
 * @param {string[]} names Root-relative directory names.
 * @returns {string[]} Absolute paths that exist.
 */
export function existingDirs(root, names) {
  return names
    .map((name) => joinUnderRoot(root, ...name.split('/')))
    .filter((dir) => fs.existsSync(dir));
}

/**
 * Resolve the existing source roots under `root`.
 *
 * @param {string} root Absolute repo root.
 * @returns {string[]} Absolute paths that exist.
 */
export function resolveSourceRoots(root) {
  return existingDirs(root, SOURCE_ROOT_NAMES);
}

/**
 * Resolve root-level build/test configs that exist.
 *
 * @param {string} root Absolute repo root.
 * @returns {string[]} Absolute paths that exist.
 */
export function resolveRootConfigFiles(root) {
  const files = [];
  for (const ent of fs.readdirSync(root, { withFileTypes: true })) {
    if (!ent.isFile() || !isRootConfigFileName(ent.name)) continue;
    files.push(joinUnderRoot(root, ent.name));
  }
  return files;
}

/**
 * Walk `dir` and collect files whose name matches `accept`.
 *
 * @param {string} dir Absolute directory.
 * @param {(name: string) => boolean} accept
 * @param {Set<string>} [skipDirNames]
 * @returns {string[]} Absolute file paths.
 */
export function collectFilesInDir(dir, accept, skipDirNames = SKIP_DIR_NAMES) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.isDirectory()) {
      if (skipDirNames.has(ent.name)) continue;
      results.push(...collectFilesInDir(joinUnderRoot(dir, ent.name), accept, skipDirNames));
    } else if (ent.isFile() && accept(ent.name)) {
      results.push(joinUnderRoot(dir, ent.name));
    }
  }
  return results;
}

/**
 * Build an extension predicate, e.g. `byExtensions(['.ts', '.tsx'])`.
 *
 * @param {string[]} extensions Extensions including the leading dot.
 * @returns {(name: string) => boolean}
 */
function byExtensions(extensions) {
  return (name) => extensions.some((ext) => name.endsWith(ext));
}

/**
 * Collect every source file under the given roots.
 *
 * @param {string[]} roots Absolute directories.
 * @param {{ extensions: string[], includeTests?: boolean }} options
 * @returns {string[]} Absolute file paths.
 */
export function collectSourceFiles(roots, { extensions, includeTests = true }) {
  const accept = (name) => {
    if (!byExtensions(extensions)(name)) return false;
    if (!includeTests && isTestFileName(name)) return false;
    return true;
  };
  const files = [];
  for (const root of roots) files.push(...collectFilesInDir(root, accept));
  return files;
}

/**
 * Collect every file a policy check should scan: the shared source roots plus,
 * optionally, root-level build configs.
 *
 * @param {string} root Absolute repo root.
 * @param {{ extensions: string[], includeTests?: boolean, includeRootConfigs?: boolean }} options
 * @returns {string[]} Absolute file paths.
 */
export function collectPolicyFiles(
  root,
  { extensions, includeTests = true, includeRootConfigs = false },
) {
  const files = collectSourceFiles(resolveSourceRoots(root), { extensions, includeTests });
  if (!includeRootConfigs) return files;
  const byExtension = byExtensions(extensions);
  const accept = (name) => {
    if (!byExtension(name)) return false;
    if (!includeTests && isTestFileName(name)) return false;
    return true;
  };
  for (const file of resolveRootConfigFiles(root)) {
    if (accept(path.basename(file))) files.push(file);
  }
  return files;
}
