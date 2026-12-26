#!/usr/bin/env node
/**
 * Pre-commit/CI CodeQL parity guard:
 * - Ensures embedded CodeQL model pack layout under .github/codeql/extensions so
 *   default setup continues to load barrier models for log-service sanitizers.
 * - Rejects path metadata-check→read/open TOCTOU (js/file-system-race).
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

import ts from 'typescript';

import { joinUnderRoot } from './lib/path-under-root.mjs';
import { collectPolicyFiles } from './lib/scan-roots.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const EXT_ROOT = joinUnderRoot(ROOT, '.github', 'codeql', 'extensions');
const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];
const FS_CHECK_NAMES = new Set(['statSync', 'lstatSync', 'accessSync']);
const FS_READ_NAMES = new Set(['openSync', 'readFileSync', 'readFile', 'createReadStream']);
const FS_CHECK_RE = /\b(?:statSync|lstatSync|accessSync)\s*\(/;
const FS_READ_RE = /\b(?:openSync|readFileSync|readFile|createReadStream)\s*\(/;

function readText(p) {
  return fs.readFileSync(p, 'utf8');
}

/**
 * @param {ts.Expression} expr
 * @param {ts.SourceFile} sf
 * @returns {string}
 */
function calleeName(expr, sf) {
  const text = expr.getText(sf).replace(/\s+/g, '');
  const dot = text.lastIndexOf('.');
  return dot === -1 ? text : text.slice(dot + 1);
}

/**
 * @param {ts.CallExpression} call
 * @param {ts.SourceFile} sf
 * @returns {string | null}
 */
function firstPathArgument(call, sf) {
  const arg = call.arguments[0];
  if (!arg) return null;
  return arg.getText(sf).replace(/\s+/g, ' ').trim();
}

/**
 * Find same-scope path metadata checks followed by a path-based read/open.
 * CodeQL js/file-system-race flags this as TOCTOU; open once and fstat/read from
 * the same descriptor instead.
 *
 * @param {string} filePath
 * @param {string} source
 * @returns {Array<{ line: number, checkName: string, checkLine: number, useName: string, path: string }>}
 */
export function findFileSystemReadRaces(filePath, source) {
  if (!FS_CHECK_RE.test(source) || !FS_READ_RE.test(source)) return [];
  const sf = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true);
  /** @type {Array<{ line: number, checkName: string, checkLine: number, useName: string, path: string }>} */
  const violations = [];

  /**
   * @param {ts.Node} body
   */
  function analyzeScope(body) {
    /** @type {Array<{ kind: 'check' | 'read', name: string, arg: string, start: number, line: number }>} */
    const calls = [];
    /** @param {ts.Node} node */
    function visit(node) {
      if (node !== body && ts.isFunctionLike(node)) return;
      if (ts.isCallExpression(node)) {
        const name = calleeName(node.expression, sf);
        if (FS_CHECK_NAMES.has(name) || FS_READ_NAMES.has(name)) {
          const arg = firstPathArgument(node, sf);
          if (arg != null) {
            const start = node.getStart(sf);
            calls.push({
              kind: FS_CHECK_NAMES.has(name) ? 'check' : 'read',
              name,
              arg,
              start,
              line: sf.getLineAndCharacterOfPosition(start).line + 1,
            });
          }
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(body);

    for (const read of calls) {
      if (read.kind !== 'read') continue;
      const check = calls.find(
        (candidate) =>
          candidate.kind === 'check' && candidate.arg === read.arg && candidate.start < read.start,
      );
      if (!check) continue;
      violations.push({
        line: read.line,
        checkName: check.name,
        checkLine: check.line,
        useName: read.name,
        path: read.arg,
      });
    }
  }

  /** @param {ts.Node} node */
  function walk(node) {
    if (ts.isFunctionLike(node) && node.body) {
      analyzeScope(node.body);
    }
    ts.forEachChild(node, walk);
  }

  // Module-level calls (outside functions) are part of the same flow.
  analyzeScope(sf);
  walk(sf);
  return violations;
}

const BACKSLASH_DOLLAR_SOURCE_RE =
  /(?:\\\\|\\(?:x5c|u005c|u\{0*5c\}|134))(?:\\(?:\r\n|[\r\n\u2028\u2029]))*(?:\\?\$|\\(?:x24|u0024|u\{0*24\}|0?44))/i;

/**
 * Detect `.replace(regex, '\\$1')` style escaping that does not escape input backslashes first
 * (CodeQL js/incomplete-sanitization). A regex that itself matches backslashes, or a preceding
 * `.replace(/\\/g, '\\\\')` in the same chain, counts as handled.
 *
 * @param {string} filePath
 * @param {string} source
 * @returns {Array<{ line: number }>}
 */
export function findIncompleteStringEscapes(filePath, source) {
  if (
    !source.includes('replace') ||
    !source.includes('\\') ||
    !BACKSLASH_DOLLAR_SOURCE_RE.test(source)
  ) {
    return [];
  }
  const sf = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true);
  /** @type {Array<{ line: number }>} */
  const violations = [];

  /**
   * @param {ts.Expression} expr
   * @returns {boolean}
   */
  function chainEscapesBackslashes(expr) {
    if (
      ts.isCallExpression(expr) &&
      ts.isPropertyAccessExpression(expr.expression) &&
      expr.expression.name.text === 'replace'
    ) {
      const pattern = expr.arguments[0];
      if (pattern && ts.isRegularExpressionLiteral(pattern) && pattern.text.includes('\\\\')) {
        return true;
      }
      return chainEscapesBackslashes(expr.expression.expression);
    }
    return false;
  }

  /**
   * @param {ts.Expression} arg
   * @returns {boolean}
   */
  function replacementAddsBackslashEscape(arg) {
    if (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)) {
      return arg.text.includes('\\$');
    }
    if (ts.isTemplateExpression(arg)) {
      return arg.head.text.includes('\\$');
    }
    return false;
  }

  /** @param {ts.Node} node */
  function visit(node) {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'replace'
    ) {
      const pattern = node.arguments[0];
      const replacement = node.arguments[1];
      if (
        pattern &&
        replacement &&
        ts.isRegularExpressionLiteral(pattern) &&
        !pattern.text.includes('\\\\') &&
        replacementAddsBackslashEscape(replacement) &&
        !chainEscapesBackslashes(node.expression.expression)
      ) {
        violations.push({
          line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
        });
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sf);
  return violations;
}

/**
 * Single pass over policy source files for both CodeQL AST checks (avoids walking and reading
 * every file in the repository twice).
 *
 * @returns {{
 *   escapeViolations: Array<{ file: string, line: number }>,
 *   raceViolations: Array<{ file: string, line: number, checkName: string, checkLine: number, useName: string, path: string }>,
 * }}
 */
function collectAstCodeqlViolations() {
  const escapeViolations = [];
  const raceViolations = [];
  const files = collectPolicyFiles(ROOT, {
    extensions: SOURCE_EXTENSIONS,
    includeRootConfigs: true,
  });
  for (const filePath of files) {
    const relative = path.relative(ROOT, filePath).replace(/\\/g, '/');
    if (relative.startsWith('scripts/semgrep-tests-run/')) continue;
    const source = readText(filePath);
    for (const violation of findIncompleteStringEscapes(relative, source)) {
      escapeViolations.push({ file: relative, ...violation });
    }
    for (const violation of findFileSystemReadRaces(relative, source)) {
      raceViolations.push({ file: relative, ...violation });
    }
  }
  return { escapeViolations, raceViolations };
}

function main() {
  if (!fs.existsSync(EXT_ROOT)) {
    console.error('check-codeql-extensions: missing', EXT_ROOT);
    process.exit(1);
  }

  const packs = fs
    .readdirSync(EXT_ROOT, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => joinUnderRoot(EXT_ROOT, d.name));

  if (packs.length === 0) {
    console.error('check-codeql-extensions: no packs under', EXT_ROOT);
    process.exit(1);
  }

  let foundBarriers = false;
  let foundPackMeta = false;
  for (const dir of packs) {
    const qlpack = joinUnderRoot(dir, 'qlpack.yml');
    const codeqlPack = joinUnderRoot(dir, 'codeql-pack.yml');
    const metaFiles = [qlpack, codeqlPack].filter((p) => fs.existsSync(p));
    if (metaFiles.length === 0) continue;

    for (const metaPath of metaFiles) {
      foundPackMeta = true;
      const yml = readText(metaPath);
      if (!yml.includes('library: true')) {
        console.error(`check-codeql-extensions: ${metaPath} must declare library: true`);
        process.exit(1);
      }
      if (!yml.includes('extensionTargets:') || !yml.includes('dataExtensions:')) {
        console.error(
          `check-codeql-extensions: ${metaPath} must declare extensionTargets and dataExtensions`,
        );
        process.exit(1);
      }
      if (/codeql\/javascript-all:\s*['"]?\*['"]?(\s|$)/m.test(yml)) {
        console.error(
          `check-codeql-extensions: ${metaPath} must not use '*' for codeql/javascript-all (pack may be skipped)`,
        );
        process.exit(1);
      }
    }

    const modelsDir = joinUnderRoot(dir, 'models');
    if (!fs.existsSync(modelsDir)) continue;
    for (const ent of fs.readdirSync(modelsDir, { withFileTypes: true })) {
      if (!ent.isFile() || !ent.name.endsWith('.yml')) continue;
      const body = readText(joinUnderRoot(modelsDir, ent.name));
      if (body.includes('extensible: barrierModel')) {
        foundBarriers = true;
        if (
          !body.includes('sanitizeLogPayloadForDisk') ||
          !body.includes('sanitizeForLogSink') ||
          !body.includes('sanitizeLogMessage') ||
          !body.includes('sanitizeForConsoleEcho')
        ) {
          console.error(
            `check-codeql-extensions: ${ent.name} must model mesh-client log sanitizers as barriers`,
          );
          process.exit(1);
        }
        // MaD barrier kinds are validated like sink kinds; query ids are not valid.
        if (body.includes('http-to-file-access') || body.includes('js/http-to-file-access')) {
          console.error(
            `check-codeql-extensions: ${ent.name} must not use http-to-file-access / js/http-to-file-access as barrier kinds (invalid MaD kind). Use file-content-store for disk body sinks.`,
          );
          process.exit(1);
        }
        if (!body.includes('file-content-store')) {
          console.error(
            `check-codeql-extensions: ${ent.name} must declare file-content-store barriers for sanitizeLogPayloadForDisk`,
          );
          process.exit(1);
        }
      }
    }
  }

  if (!foundBarriers) {
    console.error('check-codeql-extensions: no barrierModel extensions found under models/');
    process.exit(1);
  }

  if (!foundPackMeta) {
    console.error(
      'check-codeql-extensions: no qlpack.yml or codeql-pack.yml under extension packs',
    );
    process.exit(1);
  }

  // Intentionally vulnerable Semgrep fixtures must stay out of CodeQL analysis,
  // otherwise they raise js/file-system-race (and similar) on every PR.
  const fixtureDir = joinUnderRoot(ROOT, 'scripts', 'semgrep-tests');
  if (fs.existsSync(fixtureDir)) {
    // Default CodeQL setup has no path filters, so fixtures must not be analyzable source.
    const analyzable = fs.readdirSync(fixtureDir).filter((name) => /\.(?:c|m)?[jt]sx?$/.test(name));
    if (analyzable.length > 0) {
      console.error(
        `check-codeql-extensions: scripts/semgrep-tests fixtures must be .txt (materialized at run time); found ${analyzable.join(', ')}`,
      );
      process.exit(1);
    }
    const gitignore = readText(joinUnderRoot(ROOT, '.gitignore'));
    if (!gitignore.includes('scripts/semgrep-tests-run/')) {
      console.error(
        'check-codeql-extensions: .gitignore must ignore scripts/semgrep-tests-run/ (materialized fixtures)',
      );
      process.exit(1);
    }

    const workflowPath = joinUnderRoot(ROOT, '.github', 'workflows', 'codeql.yaml');
    const workflow = fs.existsSync(workflowPath) ? readText(workflowPath) : '';
    if (!workflow.includes('scripts/semgrep-tests/**')) {
      console.error(
        'check-codeql-extensions: scripts/semgrep-tests holds intentionally vulnerable fixtures; add scripts/semgrep-tests/** to paths-ignore in .github/workflows/codeql.yaml',
      );
      process.exit(1);
    }
  }

  const { escapeViolations, raceViolations } = collectAstCodeqlViolations();
  if (escapeViolations.length > 0) {
    console.error(
      'check-codeql-extensions: incomplete backslash escaping in .replace() (CodeQL js/incomplete-sanitization):\n',
    );
    for (const v of escapeViolations) {
      console.error(`  ${v.file}:${v.line}`);
    }
    console.error(
      "\nEscape backslashes first (e.g. .replace(/\\\\/g, '\\\\\\\\')) or match \\\\ in the regex; see .github/codeql/README.md.",
    );
    process.exit(1);
  }

  if (raceViolations.length > 0) {
    console.error(
      'check-codeql-extensions: statSync/lstatSync/accessSync then path-based read/open in the same scope (CodeQL js/file-system-race):\n',
    );
    for (const v of raceViolations) {
      console.error(
        `  ${v.file}:${v.line} ${v.useName}(${v.path}) after ${v.checkName}(${v.path}) at line ${v.checkLine}`,
      );
    }
    console.error(
      '\nOpen the path once, fstat the descriptor, and read from that same handle (handle ENOENT from the operation). See .github/codeql/README.md.',
    );
    process.exit(1);
  }

  process.exit(0);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main();
}
