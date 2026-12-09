#!/usr/bin/env node
/**
 * Pre-commit / CI check mirroring CodeQL js/incomplete-url-substring-sanitization.
 *
 * Flags .includes() / .indexOf() with a hostname-shaped string literal on lines
 * that look URL-related (href, url, fetch, address, etc.). Use parsed hostname
 * checks instead: new URL(...).hostname === 'allowed.example' or a Set lookup.
 *
 * To suppress a false positive, add // url-hostname-check-ok with a short reason.
 */
import path from 'path';
import { fileURLToPath } from 'url';

import { collectLineViolations } from './lib/line-scan.mjs';
import { collectPolicyFiles } from './lib/scan-roots.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const SUBSTRING_ON_LITERAL = /\.(?:includes|indexOf)\s*\(\s*['"]([^'"]+)['"]\s*[,)]/g;

/** At least label.tld — excludes decimals like scale(0.4167) and paths like 2/e/. */
function isHostnameLikeLiteral(literal) {
  const labels = literal.split('.');
  if (labels.length < 2) return false;
  return labels.every((label) => {
    if (label.length === 0) return false;
    if (!/^[a-z0-9-]+$/i.test(label)) return false;
    return /^[a-z0-9]/i.test(label) && /[a-z0-9]$/i.test(label);
  });
}
const URL_CONTEXT =
  /\b(?:url|href|uri|hostname|host|address|fetch|redirect|location|origin|endpoint|opengraph)\b/i;
const SUPPRESSED = /\/\/\s*url-hostname-check-ok\b/;
const SKIP_LITERAL = /^(?:text\/html|application\/|image\/|audio\/|video\/)/i;

/**
 * @returns {Array<{ name: string, literal: string, hint: string }>}
 */
export function checkLine(line) {
  if (SUPPRESSED.test(line)) return [];

  const violations = [];
  let match;
  SUBSTRING_ON_LITERAL.lastIndex = 0;
  while ((match = SUBSTRING_ON_LITERAL.exec(line)) !== null) {
    const literal = match[1];
    if (!isHostnameLikeLiteral(literal)) continue;
    if (SKIP_LITERAL.test(literal)) continue;
    if (!URL_CONTEXT.test(line)) continue;
    violations.push({
      name: 'hostname substring URL check',
      literal,
      hint: `Use new URL(...).hostname (or .hostname.toLowerCase()) instead of .includes('${literal}'). See CodeQL js/incomplete-url-substring-sanitization.`,
    });
  }
  return violations;
}

function collectSourceFiles() {
  return collectPolicyFiles(ROOT, {
    extensions: ['.ts', '.tsx', '.mts', '.cts'],
    includeRootConfigs: true,
  });
}

function main() {
  const allViolations = collectLineViolations(collectSourceFiles(), checkLine);

  if (allViolations.length === 0) {
    process.exit(0);
    return;
  }

  console.error('check-url-hostname-sanitization: incomplete URL host checks (CodeQL CWE-020):\n');
  for (const v of allViolations) {
    console.error(`  ${v.relPath}:${v.lineNum}  [${v.name}] literal "${v.literal}"`);
    console.error(`    ${v.line}`);
    console.error(`    Hint: ${v.hint}`);
    console.error('');
  }
  console.error(
    'To suppress a false positive, add // url-hostname-check-ok with a reason on the same line.',
  );
  process.exit(1);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main();
}
