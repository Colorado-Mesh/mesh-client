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

/**
 * Replace comments with spaces and keep newlines so later line numbers still match.
 * String and template literals are left intact.
 * @param {string} source
 */
export function stripJsComments(source) {
  let out = '';
  let i = 0;
  let state = 'code';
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
      if (c === '/' && n === '*') {
        state = 'block';
        out += '  ';
        i += 2;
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

/**
 * Innermost function body that contains `offset`, or the whole source when none is found.
 * The slice stops at that function's closing brace so a later function cannot satisfy the check.
 * @param {string} source
 * @param {number} offset
 */
export function enclosingFunctionBody(source, offset) {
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
        const before = source.slice(Math.max(0, i - 80), i);
        const isFunction = /\bfunction\b[^}{]*$/.test(before) || /=>\s*$/.test(before);
        depth += 1;
        if (isFunction) stack.push({ start: i, depth });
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
  let best = null;
  for (const range of ranges) {
    if (offset < range.start || offset >= range.end) continue;
    if (!best || range.end - range.start < best.end - best.start) best = range;
  }
  return best ? source.slice(best.start, best.end) : source;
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
      const body = enclosingFunctionBody(stripped, offset);
      const validated = /parseHttpOrHttpsUrl\s*\(/.test(body) || /validateUrl\s*\(/.test(body);
      if (!validated) warn('shell.openExternal without URL validation', lineNum);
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
    const hasCheck = /setPermissionCheckHandler\s*\(/.test(stripped);
    const hasRequest = /setPermissionRequestHandler\s*\(/.test(stripped);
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
