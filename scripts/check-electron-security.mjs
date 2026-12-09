#!/usr/bin/env node
/**
 * Pre-commit / CI check for Electron security anti-patterns.
 *
 * Checks src/main/index.ts for security misconfigurations:
 * - Missing nodeIntegration: false
 * - Missing contextIsolation: true
 * - Missing sandbox: true
 * - Unsafe shell.openExternal without URL validation
 * - Missing will-navigate handler
 * - Missing setWindowOpenHandler
 * - experimentalFeatures without permission handlers
 *
 * Run: node scripts/check-electron-security.mjs
 * Or: pnpm run check:electron-security
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const MAIN_FILE = path.join(REPO_ROOT, 'src', 'main', 'index.ts');

const REGEX_PRECEDER =
  /(?:^|[^A-Za-z0-9_$\])'"'])(?:return|case|throw|void|typeof|delete|await|yield|else|do|in|of)\s*$/;

/** True when a `/` at `index` starts a regex literal rather than a comment or division. */
function isRegexStart(source, index) {
  let j = index - 1;
  while (j >= 0 && /\s/.test(source[j])) j -= 1;
  if (j < 0) return true;
  const prev = source[j];
  if ('([{=,:;!&|?+-*%^~<>'.includes(prev)) return true;
  return REGEX_PRECEDER.test(source.slice(Math.max(0, index - 24), index));
}

/**
 * Replace comments with spaces and keep newlines so later line numbers still match.
 * String, template, and regex literals are left intact so `/*` inside them is not a comment.
 * @param {string} source
 */
export function stripJsComments(source) {
  let out = '';
  let i = 0;
  let state = 'code';
  let regexClass = false;
  while (i < source.length) {
    const c = source[i];
    const n = source[i + 1];
    if (state === 'code') {
      if (c === '/' && n === '/') {
        state = 'line';
        out += '  ';
        i += 2;
        continue;
      }
      // Block comments win over regex detection. `{` and `;` also precede regex
      // literals, so checking isRegexStart first hides `/* ... */` after them.
      if (c === '/' && n === '*') {
        state = 'block';
        out += '  ';
        i += 2;
        continue;
      }
      if (c === '/' && isRegexStart(out, out.length)) {
        state = 'regex';
        regexClass = false;
        out += c;
        i += 1;
        continue;
      }
      if (c === "'" || c === '"' || c === '`') {
        state = c;
        out += c;
        i += 1;
        continue;
      }
      out += c;
      i += 1;
      continue;
    }
    if (state === 'regex') {
      out += c;
      if (c === '\\' && n != null) {
        out += n;
        i += 2;
        continue;
      }
      if (c === '[') regexClass = true;
      else if (c === ']') regexClass = false;
      else if (c === '/' && !regexClass) state = 'code';
      i += 1;
      continue;
    }
    if (state === 'line') {
      if (c === '\n') {
        state = 'code';
        out += '\n';
      } else {
        out += ' ';
      }
      i += 1;
      continue;
    }
    if (state === 'block') {
      if (c === '*' && n === '/') {
        state = 'code';
        out += '  ';
        i += 2;
        continue;
      }
      out += c === '\n' ? '\n' : ' ';
      i += 1;
      continue;
    }
    out += c;
    if (c === '\\') {
      const escaped = source[i + 1];
      if (escaped != null) {
        out += escaped;
        i += 2;
        continue;
      }
    }
    if (c === state) state = 'code';
    i += 1;
  }
  return out;
}

/** Replace string and template bodies with spaces so names inside them are not calls. */
function maskStringLiterals(source) {
  let out = '';
  let i = 0;
  let state = 'code';
  while (i < source.length) {
    const c = source[i];
    const n = source[i + 1];
    if (state === 'code') {
      if (c === "'" || c === '"' || c === '`') {
        state = c;
        out += c;
        i += 1;
        continue;
      }
      out += c;
      i += 1;
      continue;
    }
    if (c === '\\' && n != null) {
      out += '  ';
      i += 2;
      continue;
    }
    if (c === state) {
      state = 'code';
      out += c;
      i += 1;
      continue;
    }
    out += c === '\n' ? '\n' : ' ';
    i += 1;
  }
  return out;
}

const CONTROL_NAMES = new Set(['if', 'for', 'while', 'switch', 'catch', 'with']);

function braceOpensFunction(before) {
  if (/\bfunction\b[^}{]*$/.test(before) || /=>\s*$/.test(before)) return true;
  const trimmed = before.trimEnd();
  if (!trimmed.endsWith(')')) return false;
  let depth = 0;
  let paren = trimmed.length - 1;
  for (; paren >= 0; paren -= 1) {
    const ch = trimmed[paren];
    if (ch === ')') depth += 1;
    else if (ch === '(') {
      depth -= 1;
      if (depth === 0) break;
    }
  }
  if (paren < 0 || depth !== 0) return false;
  const head = trimmed.slice(0, paren).trimEnd();
  const name = head.match(/([A-Za-z_$][\w$]*)$/);
  return name != null && !CONTROL_NAMES.has(name[1]);
}

function endOfExpression(source, start) {
  let depth = 0;
  let state = 'code';
  let i = start;
  while (i < source.length) {
    const c = source[i];
    const n = source[i + 1];
    if (state === 'code') {
      if (c === '/' && n === '/') break;
      if (c === '/' && n === '*') {
        state = 'block';
        i += 2;
        continue;
      }
      if (c === '/' && isRegexStart(source, i)) {
        state = 'regex';
        i += 1;
        continue;
      }
      if (c === "'" || c === '"' || c === '`') {
        state = c;
        i += 1;
        continue;
      }
      if (c === '(' || c === '[' || c === '{') depth += 1;
      else if (c === ')' || c === ']' || c === '}') {
        if (depth === 0) return i;
        depth -= 1;
      } else if ((c === ';' || c === ',' || c === '\n') && depth === 0) {
        return i;
      }
      i += 1;
      continue;
    }
    if (state === 'regex') {
      if (c === '\\') {
        i += 2;
        continue;
      }
      if (c === '/') state = 'code';
      i += 1;
      continue;
    }
    if (state === 'line') {
      if (c === '\n') return i;
      i += 1;
      continue;
    }
    if (state === 'block') {
      if (c === '*' && n === '/') {
        state = 'code';
        i += 2;
        continue;
      }
      i += 1;
      continue;
    }
    if (c === '\\') {
      i += 2;
      continue;
    }
    if (c === state) state = 'code';
    i += 1;
  }
  return i;
}

function expressionArrowRanges(source) {
  /** @type {{ start: number, end: number }[]} */
  const ranges = [];
  let i = 0;
  let state = 'code';
  while (i < source.length - 1) {
    const c = source[i];
    const n = source[i + 1];
    if (state === 'code') {
      if (c === '/' && n === '/') {
        state = 'line';
        i += 2;
        continue;
      }
      if (c === '/' && isRegexStart(source, i)) {
        state = 'regex';
        i += 1;
        continue;
      }
      if (c === '/' && n === '*') {
        state = 'block';
        i += 2;
        continue;
      }
      if (c === "'" || c === '"' || c === '`') {
        state = c;
        i += 1;
        continue;
      }
      if (c === '=' && n === '>') {
        let j = i + 2;
        while (j < source.length && /\s/.test(source[j])) j += 1;
        if (source[j] !== '{') {
          const end = endOfExpression(source, j);
          if (end > j) ranges.push({ start: j, end });
        }
        i += 2;
        continue;
      }
      i += 1;
      continue;
    }
    if (state === 'regex') {
      if (c === '\\') {
        i += 2;
        continue;
      }
      if (c === '/') state = 'code';
      i += 1;
      continue;
    }
    if (state === 'line') {
      if (c === '\n') state = 'code';
      i += 1;
      continue;
    }
    if (state === 'block') {
      if (c === '*' && n === '/') {
        state = 'code';
        i += 2;
        continue;
      }
      i += 1;
      continue;
    }
    if (c === '\\') {
      i += 2;
      continue;
    }
    if (c === state) state = 'code';
    i += 1;
  }
  return ranges;
}

/**
 * Innermost function range that contains `offset`, or null when none is recognized.
 * Block functions, methods, and expression-bodied arrows count.
 * @param {string} source
 * @param {number} offset
 * @returns {{ start: number, end: number } | null}
 */
function enclosingFunctionRange(source, offset) {
  /** @type {{ start: number, end: number }[]} */
  const ranges = [];
  /** @type {{ start: number, depth: number }[]} */
  const stack = [];
  let depth = 0;
  let state = 'code';
  let i = 0;
  while (i < source.length) {
    const c = source[i];
    const n = source[i + 1];
    if (state === 'code') {
      if (c === '/' && n === '/') {
        state = 'line';
        i += 2;
        continue;
      }
      if (c === '/' && n === '*') {
        state = 'block';
        i += 2;
        continue;
      }
      if (c === "'" || c === '"' || c === '`') {
        state = c;
        i += 1;
        continue;
      }
      if (c === '{') {
        const before = source.slice(Math.max(0, i - 120), i);
        depth += 1;
        if (braceOpensFunction(before)) stack.push({ start: i, depth });
      } else if (c === '}') {
        depth -= 1;
        while (stack.length > 0 && stack[stack.length - 1].depth > depth) {
          const fn = stack.pop();
          ranges.push({ start: fn.start, end: i + 1 });
        }
      }
      i += 1;
      continue;
    }
    if (state === 'line') {
      if (c === '\n') state = 'code';
      i += 1;
      continue;
    }
    if (state === 'block') {
      if (c === '*' && n === '/') {
        state = 'code';
        i += 2;
        continue;
      }
      i += 1;
      continue;
    }
    if (c === '\\') {
      i += 2;
      continue;
    }
    if (c === state) state = 'code';
    i += 1;
  }
  ranges.push(...expressionArrowRanges(source));
  let best = null;
  for (const range of ranges) {
    if (offset < range.start || offset >= range.end) continue;
    if (!best || range.end - range.start < best.end - best.start) best = range;
  }
  return best;
}

/** @param {string} source @param {number} offset */
export function enclosingFunctionBody(source, offset) {
  const range = enclosingFunctionRange(source, offset);
  return range ? source.slice(range.start, range.end) : '';
}

/**
 * Validator must appear before this launch or inside its argument list.
 * A call later in the same function does not cover an earlier launch.
 * @param {string} body
 * @param {number} openRel
 */
function openExternalIsGuarded(body, openRel) {
  let end = body.length;
  const paren = body.indexOf('(', openRel);
  if (paren >= 0) {
    let depth = 0;
    for (let i = paren; i < body.length; i += 1) {
      const c = body[i];
      if (c === '(') depth += 1;
      else if (c === ')') {
        depth -= 1;
        if (depth === 0) {
          end = i + 1;
          break;
        }
      }
    }
  }
  const guarded = body.slice(0, end);
  return /parseHttpOrHttpsUrl\s*\(/.test(guarded) || /validateUrl\s*\(/.test(guarded);
}

/**
 * @param {string} content
 * @returns {string[]}
 */
export function analyzeElectronSecurity(content) {
  const stripped = stripJsComments(content);
  const lines = stripped.split('\n');
  /** @type {string[]} */
  const findings = [];
  const warn = (message, lineNum) => {
    const loc = lineNum ? `:${lineNum}` : '';
    findings.push(`SECURITY${loc}: ${message}`);
  };

  let inWebPreferences = false;
  let webPrefsIndent = 0;
  let foundNodeIntegration = false;
  let foundContextIsolation = false;
  let foundSandbox = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNum = i + 1;

    if (line.includes('webPreferences:')) {
      inWebPreferences = true;
      webPrefsIndent = line.match(/^\s*/)[0].length;
      continue;
    }

    if (inWebPreferences && line.trim() && !line.startsWith(' '.repeat(webPrefsIndent))) {
      inWebPreferences = false;
    }

    if (inWebPreferences) {
      if (line.includes('nodeIntegration:')) {
        if (line.includes('false')) foundNodeIntegration = true;
        else warn('nodeIntegration should be false', lineNum);
      }
      if (line.includes('contextIsolation:')) {
        if (line.includes('true')) foundContextIsolation = true;
        else warn('contextIsolation should be true', lineNum);
      }
      if (line.includes('sandbox:')) {
        if (line.includes('true')) foundSandbox = true;
        else warn('sandbox should be true', lineNum);
      }
    }

    const openAt = line.search(/\bshell\.openExternal\b/);
    if (openAt >= 0) {
      const offset = lines.slice(0, i).join('\n').length + (i > 0 ? 1 : 0) + openAt;
      const range = enclosingFunctionRange(stripped, offset);
      const guarded =
        range != null &&
        openExternalIsGuarded(stripped.slice(range.start, range.end), offset - range.start);
      if (!guarded) warn('shell.openExternal without URL validation', lineNum);
    }

    if (/on\(\s*['"]will-navigate['"]/.test(line)) {
      const block = lines.slice(i, i + 5).join('\n');
      if (!block.includes('preventDefault')) {
        warn('will-navigate handler should call preventDefault()', lineNum);
      }
    }

    if (line.includes('setWindowOpenHandler')) {
      const block = lines.slice(i, i + 8).join('\n');
      if (!block.includes('deny')) {
        warn('setWindowOpenHandler should deny unexpected windows', lineNum);
      }
    }
  }

  if (stripped.includes('experimentalFeatures: true')) {
    const code = maskStringLiterals(stripped);
    const hasCheck = /setPermissionCheckHandler\s*\(/.test(code);
    const hasRequest = /setPermissionRequestHandler\s*\(/.test(code);
    if (!hasCheck || !hasRequest) {
      warn('experimentalFeatures enabled without permission handlers');
    }
  }

  if (!foundNodeIntegration) warn('nodeIntegration: false not found in webPreferences');
  if (!foundContextIsolation) warn('contextIsolation: true not found in webPreferences');
  if (!foundSandbox) warn('sandbox: true not found in webPreferences');
  return findings;
}

function main() {
  console.log('Checking Electron security configuration...\n');

  if (!fs.existsSync(MAIN_FILE)) {
    console.error(`ERROR: Main file not found: ${MAIN_FILE}`);
    process.exit(1);
  }

  const findings = analyzeElectronSecurity(fs.readFileSync(MAIN_FILE, 'utf8'));
  if (findings.length > 0) {
    console.error('FAILED — Electron security issues found:\n');
    findings.forEach((f) => console.error(`  ${f}`));
    console.error('');
    process.exit(1);
  }

  console.log('PASSED — No Electron security issues found');
  process.exit(0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
