// @vitest-environment node
/**
 * packaging-smoke checks out the repo and runs Node scripts with no `pnpm install`.
 * Those entry points (and their relative imports) must stay on Node builtins.
 */
import { existsSync, readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BUILTIN = new Set([...builtinModules, ...builtinModules.map((name) => `node:${name}`)]);

const SMOKE_ENTRY_SCRIPTS = [
  'scripts/assert-update-yml-artifacts.mjs',
  'scripts/verify-mac-packaging.mjs',
  'scripts/verify-linux-packaging.mjs',
  'scripts/test-linux-appimage-reticulum-sidecar.mjs',
  'scripts/test-linux-appimage-launch.mjs',
  'scripts/test-win-nsis-install.mjs',
  'scripts/test-win-zip-launch.mjs',
  'scripts/test-mac-app-launch.mjs',
  'scripts/write-smoke-artifact-digests.mjs',
];

const IMPORT_SPECIFIER = /(?:from\s+|import\s*\(\s*|import\s+|require\s*\(\s*)['"]([^'"]+)['"]/g;
const TEMPLATE_IMPORT = /import\s*\(\s*`([^`$]+)`\s*\)/g;

/**
 * @param {string} specifier
 * @returns {boolean}
 */
function isAllowedSpecifier(specifier) {
  return specifier.startsWith('.') || specifier.startsWith('node:') || BUILTIN.has(specifier);
}

/**
 * @param {string} filePath
 * @param {Set<string>} seen
 * @param {string[]} violations
 */
function walkSmokeModule(filePath, seen, violations) {
  const resolved = path.resolve(filePath);
  if (seen.has(resolved)) return;
  seen.add(resolved);
  const source = readFileSync(resolved, 'utf-8');
  IMPORT_SPECIFIER.lastIndex = 0;
  TEMPLATE_IMPORT.lastIndex = 0;
  const specifiers = [
    ...source.matchAll(IMPORT_SPECIFIER),
    ...source.matchAll(TEMPLATE_IMPORT),
  ].map((match) => match[1]);
  for (const specifier of specifiers) {
    if (!specifier) continue;
    if (!isAllowedSpecifier(specifier)) {
      violations.push(`${path.relative(ROOT, resolved)} imports ${specifier}`);
      continue;
    }
    if (!specifier.startsWith('.')) continue;
    const next = path.resolve(path.dirname(resolved), specifier);
    if (!existsSync(next)) {
      violations.push(`${path.relative(ROOT, resolved)} imports missing ${specifier}`);
      continue;
    }
    walkSmokeModule(next, seen, violations);
  }
}

describe('packaging-smoke scripts', () => {
  it('run without node_modules (Node builtins and relative imports only)', () => {
    /** @type {string[]} */
    const violations = [];
    const seen = new Set();
    for (const relative of SMOKE_ENTRY_SCRIPTS) {
      walkSmokeModule(path.join(ROOT, relative), seen, violations);
    }
    expect(violations).toEqual([]);
  });
});
