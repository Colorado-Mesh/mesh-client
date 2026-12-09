#!/usr/bin/env node
/**
 * Pre-commit / CI check for XSS-risk patterns in source files.
 *
 * Flags three patterns that must never appear in this codebase:
 *
 *  1. dangerouslySetInnerHTML — React's escape hatch to raw HTML; bypasses
 *     React's XSS protection. Use JSX with text content instead.
 *
 *  2. .innerHTML = — direct DOM innerHTML assignment; same risk.
 *     Use element.textContent or React JSX instead.
 *
 *  3. The global eval function call — dynamic code execution from a string;
 *     allows arbitrary code injection. Use JSON.parse() for data or
 *     restructure the logic.
 *
 * There is intentionally NO suppression mechanism for these patterns.
 * If any appear, the code must be changed.
 */
import path from 'path';
import { fileURLToPath } from 'url';

import { collectLineViolations } from './lib/line-scan.mjs';
import { collectPolicyFiles } from './lib/scan-roots.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

// Patterns are defined without literal dangerous strings to avoid tripping
// the project's own code-scanning hooks on this script file itself.
const PATTERNS = [
  {
    re: /dangerouslySetInnerHTML/,
    name: 'dangerouslySetInnerHTML',
    hint: 'Use JSX with text/children content instead.',
  },
  {
    re: /\.innerHTML\s*=/,
    name: '.innerHTML =',
    hint: 'Use element.textContent or React JSX instead.',
  },
  {
    // \beval\s*\( — the global eval function followed by '('
    re: new RegExp('\\beval\\s*\\('),
    name: 'eval()',
    hint: 'Use JSON.parse() for data parsing or restructure to avoid dynamic execution.',
  },
  {
    re: /document\.write\s*\(/,
    name: 'document.write()',
    hint: 'Use DOM APIs that do not parse HTML strings (e.g. textContent).',
  },
];

function collectSourceFiles() {
  return collectPolicyFiles(ROOT, {
    extensions: ['.ts', '.tsx', '.mts', '.cts'],
    includeTests: false,
    includeRootConfigs: true,
  });
}

function checkLine(line) {
  const violations = [];
  for (const { re, name, hint } of PATTERNS) {
    if (re.test(line)) violations.push({ name, hint });
  }
  return violations;
}

function main() {
  const allViolations = collectLineViolations(collectSourceFiles(), checkLine);

  if (allViolations.length === 0) {
    process.exit(0);
    return;
  }

  console.error('check-xss-patterns: XSS-risk patterns found in source:\n');
  for (const v of allViolations) {
    console.error(`  ${v.relPath}:${v.lineNum}  [${v.name}]`);
    console.error(`    ${v.line}`);
    console.error(`    Hint: ${v.hint}`);
    console.error('');
  }
  console.error('These patterns are not suppressible — the code must be changed.');
  process.exit(1);
}

main();
