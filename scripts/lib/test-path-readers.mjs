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
/**
 * @param {string} text
 * @param {number} start
 * @param {(state: { i: number; c: string; depth: number; quote: string | null }, controls: { setDepth: (n: number) => void; setQuote: (q: string | null) => void; stop: (value: unknown) => void }) => void} onChar
 * @returns {unknown}
 */
function walkCode(text, start, onChar) {
  let depth = 0;
  let quote = null;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === '\\' && quote !== '`') {
        i += 1;
        continue;
      }
      if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') {
      quote = c;
      continue;
    }
    let stopped;
    onChar(
      { i, c, depth, quote },
      {
        setDepth: (n) => {
          depth = n;
        },
        setQuote: (q) => {
          quote = q;
        },
        stop: (value) => {
          stopped = value;
        },
      },
    );
    if (stopped !== undefined) return stopped;
  }
  return null;
}

function balancedInner(text, openIndex) {
  return walkCode(text, openIndex, (state, controls) => {
    if (state.c === '(') controls.setDepth(state.depth + 1);
    else if (state.c === ')') {
      const next = state.depth - 1;
      controls.setDepth(next);
      if (next === 0) controls.stop(text.slice(openIndex + 1, state.i));
    }
  });
}

function splitTopLevelArgs(src) {
  const args = [];
  let start = 0;
  walkCode(src, 0, (state, controls) => {
    if (state.c === '(') controls.setDepth(state.depth + 1);
    else if (state.c === ')') controls.setDepth(state.depth - 1);
    else if (state.c === ',' && state.depth === 0) {
      args.push(src.slice(start, state.i).trim());
      start = state.i + 1;
    }
  });
  const last = src.slice(start).trim();
  if (last) args.push(last);
  return args;
}

function stringLiteral(arg) {
  const match = /^(['"])([\s\S]*)\1$/.exec(arg);
  return match ? match[2] : null;
}

/**
 * Paths built as `join` / `joinUnderRoot` / `path.resolve` of `__dirname` or `ROOT`
 * plus string literals. Single-arg joins are already covered by token matching.
 * @param {string} testPath
 * @param {string} text
 * @returns {string[]}
 */
function resolvedJoinPaths(testPath, text) {
  const testDir = path.posix.dirname(testPath);
  /** @type {Map<string, string>} */
  const aliases = new Map();

  const baseOf = (expr) => {
    const compact = expr.trim().replace(/\s+/g, '');
    if (compact === '__dirname' || compact === 'import.meta.dirname') return testDir;
    if (compact === 'dirname(__dirname)') return path.posix.dirname(testDir);
    if (compact === 'path.dirname(fileURLToPath(import.meta.url))') return testDir;
    if (aliases.has(expr.trim())) return aliases.get(expr.trim());
    if (compact === 'ROOT') return '';
    return null;
  };

  const tryCall = (args) => {
    if (args.length < 2) return null;
    const base = baseOf(args[0]);
    if (base == null) return null;
    const parts = [];
    for (const arg of args.slice(1)) {
      const lit = stringLiteral(arg);
      if (lit == null) return null;
      parts.push(lit);
    }
    const joined = path.posix.normalize(path.posix.join(base, ...parts));
    // Node reports a walk up to the relative root as `.` (`join('src/main', '..', '..')`).
    if (joined === '.' || joined === '') return '';
    if (joined.startsWith('../') || joined === '..') return null;
    return joined;
  };

  const assignRe = /(?:const|let)\s+([A-Za-z_]\w*)\s*=\s*(?:path\.)?(?:join|resolve)\s*\(/g;
  let assignMatch;
  while ((assignMatch = assignRe.exec(text))) {
    const inner = balancedInner(text, assignRe.lastIndex - 1);
    if (inner == null) continue;
    const value = tryCall(splitTopLevelArgs(inner));
    if (value != null) aliases.set(assignMatch[1], value);
  }

  const paths = [];
  const callRe = /\b(?:path\.)?(?:joinUnderRoot|join)\s*\(/g;
  while (callRe.exec(text) !== null) {
    const inner = balancedInner(text, callRe.lastIndex - 1);
    if (inner == null) continue;
    const value = tryCall(splitTopLevelArgs(inner));
    if (value) paths.push(value);
  }
  return paths;
}

export function resolveRelativeToken(testPath, token) {
  const cleaned = token.replace(/\.+$/, '');
  if (!/[./]/.test(cleaned)) return null;
  const isRepoAbsolute = cleaned.startsWith('/');
  const base = isRepoAbsolute ? '' : path.posix.dirname(testPath);
  const resolved = path.posix.normalize(path.posix.join(base, cleaned.replace(/^\/+/, '')));
  return resolved.startsWith('../') || resolved === '..' ? null : resolved;
}

/**
 * Build a zero-false-negative prefilter for {@link findPathReaderTests}.
 *
 * Every path matched by token normalization, relative resolution, or `path.join` /
 * `joinUnderRoot` carries its final segment verbatim in either the test source text
 * (literal token or string argument — `path.posix.join` never concatenates across
 * segments) or the test's own path (when `'.'` / `'..'` resolves to an ancestor
 * directory of `testPath`). Files that match neither can be skipped before splitting
 * tokens or scanning `join(...)` calls, avoiding millions of allocations per call.
 *
 * @param {Set<string>} searched
 * @returns {{ basenames: string[], ancestorPrefixes: string[] } | null}
 */
function buildCandidatePrefilter(searched) {
  /** @type {string[]} */
  const basenames = [];
  const seenBasenames = new Set();
  /** @type {string[]} */
  const ancestorPrefixes = [];
  for (const target of searched) {
    const trimmed = target.replace(/\/+$/, '');
    const base = path.posix.basename(trimmed);
    if (!base || base === '.' || base === '..') return null;
    if (!seenBasenames.has(base)) {
      seenBasenames.add(base);
      basenames.push(base);
    }
    ancestorPrefixes.push(`${trimmed}/`);
  }
  return { basenames, ancestorPrefixes };
}

/**
 * @param {string} testPath
 * @param {string} text
 * @param {{ basenames: string[], ancestorPrefixes: string[] }} prefilter
 * @returns {boolean}
 */
function mightReferenceTarget(testPath, text, prefilter) {
  const { basenames, ancestorPrefixes } = prefilter;
  for (const base of basenames) {
    if (text.includes(base)) return true;
  }
  for (const prefix of ancestorPrefixes) {
    if (testPath.startsWith(prefix)) return true;
  }
  return false;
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

  const prefilter = buildCandidatePrefilter(searched);
  const readers = new Set();
  for (const [testPath, text] of testSources) {
    // A changed test is already selected; it is not a reader of itself.
    if (changed.has(testPath)) continue;
    if (prefilter && !mightReferenceTarget(testPath, text, prefilter)) continue;
    let matched = false;
    for (const token of text.split(PATH_TOKEN_SPLIT_RE)) {
      if (
        searched.has(normalizePathToken(token)) ||
        searched.has(resolveRelativeToken(testPath, token))
      ) {
        matched = true;
        break;
      }
    }
    if (!matched) {
      for (const joined of resolvedJoinPaths(testPath, text)) {
        if (searched.has(joined)) {
          matched = true;
          break;
        }
      }
    }
    if (matched) readers.add(testPath);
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
