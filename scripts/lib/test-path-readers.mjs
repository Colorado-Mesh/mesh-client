/**
 * Find Vitest tests that read a changed file by its repo path (workflow YAML,
 * copied scripts, docs, production sources). `vitest related` only follows the
 * import graph, so source-reading contract tests are invisible unless we find
 * them here.
 *
 * Tokens are matched as repo paths and also resolved relative to the test file
 * that contains them, because contract tests read sources with
 * `readFileSync(join(__dirname, '../../main/tak-server-manager.ts'))` — a path
 * shape that never appears verbatim in the changed-file list.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

/** Test files the three Vitest projects collect. */
export const VITEST_TEST_PATH_RE =
  /^(?:src\/.+\.test\.tsx?|scripts\/.+\.test\.mjs|vitest\.harness\.test\.ts)$/;
/** Splits test source into runs of characters a repo path can contain. */
const PATH_TOKEN_SPLIT_RE = /[^\w./@+-]+/;

/**
 * Strip the `./`, `../` or `/` a test puts before a repo path (`'./flake.nix'`,
 * `` `${ROOT}/docs/ci-cd.md` ``) and a sentence-ending dot after it.
 * @param {string} token
 * @returns {string}
 */
function normalizePathToken(token) {
  let start = 0;
  for (;;) {
    if (token.startsWith('../', start)) start += 3;
    else if (token.startsWith('./', start)) start += 2;
    else if (token.startsWith('/', start)) start += 1;
    else break;
  }
  let end = token.length;
  while (end > start && token[end - 1] === '.') end -= 1;
  return token.slice(start, end);
}

/**
 * Resolve a path-like token against the directory of the test file that contains
 * it, so both `join(__dirname, 'log-service.ts')` and
 * `join(__dirname, '../../main/tak-server-manager.ts')` match the production
 * source they read. Absolute-style tokens (`/main/foo.ts` inside a `join`)
 * resolve from the repo root, matching `join(ROOT, '/main/foo.ts')`.
 * @param {string} testPath repo-relative, forward slashes
 * @param {string} token
 * @returns {string | null} repo-relative path, or null when the token is not
 *   path-like or escapes the repo
 */
export function resolveRelativeToken(testPath, token) {
  const cleaned = token.replace(/\.+$/, '');
  if (!/[./]/.test(cleaned)) return null;
  const isRepoAbsolute = cleaned.startsWith('/');
  const base = isRepoAbsolute ? '' : path.posix.dirname(testPath);
  const resolved = path.posix.normalize(path.posix.join(base, cleaned.replace(/^\/+/, '')));
  return resolved.startsWith('../') || resolved === '..' ? null : resolved;
}

/**
 * @param {string[]} changedPaths repo-relative, forward slashes
 * @param {Iterable<[string, string]>} testSources [test path, source text]
 * @returns {string[]} sorted test paths
 */
export function findPathReaderTests(changedPaths, testSources) {
  const changed = new Set(changedPaths.map((file) => file.replace(/\\/g, '/')));
  const searched = new Set([...changed].filter((file) => /[./]/.test(file)));
  if (searched.size === 0) return [];

  const readers = new Set();
  for (const [testPath, text] of testSources) {
    // A changed test is already selected; it is not a reader of itself.
    if (changed.has(testPath)) continue;
    for (const token of text.split(PATH_TOKEN_SPLIT_RE)) {
      if (
        searched.has(normalizePathToken(token)) ||
        searched.has(resolveRelativeToken(testPath, token))
      ) {
        readers.add(testPath);
        break;
      }
    }
  }
  return [...readers].sort();
}

/**
 * Read every tracked Vitest test file. Returns null when git or a read fails, so the caller
 * can fail closed instead of silently selecting fewer tests.
 * @param {{
 *   root: string,
 *   spawnSyncFn?: typeof spawnSync,
 *   readFileFn?: typeof readFileSync,
 * }} options
 * @returns {[string, string][] | null}
 */
export function readVitestTestSources({
  root,
  spawnSyncFn = spawnSync,
  readFileFn = readFileSync,
}) {
  const listing = spawnSyncFn('git', ['ls-files', '-z'], {
    cwd: root,
    encoding: 'buffer',
    maxBuffer: 32 * 1024 * 1024,
  });
  if (listing.status !== 0) return null;

  const output = Buffer.isBuffer(listing.stdout)
    ? listing.stdout.toString('utf8')
    : String(listing.stdout ?? '');
  const sources = [];
  for (const file of output.split('\0')) {
    if (!VITEST_TEST_PATH_RE.test(file)) continue;
    try {
      sources.push([file, readFileFn(path.join(root, file), 'utf8')]);
    } catch (error) {
      console.warn(`test-path-readers: cannot read ${file}: ${error?.message ?? error}`);
      return null;
    }
  }
  return sources;
}
