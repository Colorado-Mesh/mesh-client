#!/usr/bin/env node
/**
 * Keep package.json `engines.node` aligned with locked dependency requirements.
 *
 * A plain `>=` floor in package.json can drift below what a freshly locked package
 * accepts (for example jsdom requiring `^22.22.2 || ^24.15.0 || >=26.0.0`), letting
 * `check:environment` pass on a Node release that `pnpm install` rejects. This check
 * compares the lowest version allowed by `engines.node` with every `engines.node`
 * range in `pnpm-lock.yaml`.
 *
 * Offline and deterministic; called from scripts/update.sh after dependency updates.
 * Exit codes: 0 = aligned, 10 = package.json floor rejected by a locked dependency,
 * 1 = invalid/missing inputs.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import semver from 'semver';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PACKAGE_JSON = path.join(ROOT, 'package.json');
const LOCKFILE = path.join(ROOT, 'pnpm-lock.yaml');

export const DRIFT_EXIT_CODE = 10;

function unquote(value) {
  const trimmed = value.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith("'") && trimmed.endsWith("'")) ||
      (trimmed.startsWith('"') && trimmed.endsWith('"')))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

/**
 * Extract each locked package's single-line `engines: {node: ...}` declaration.
 *
 * @param {string} lockText
 * @returns {{ packageName: string, range: string }[]}
 */
export function parseLockedNodeEngines(lockText) {
  const entries = [];
  let currentPackage = null;

  for (const line of lockText.split('\n')) {
    const header = /^ {2}([^ ].*?):\s*$/.exec(line);
    if (header) {
      currentPackage = unquote(header[1]);
      continue;
    }
    const match = /^\s+engines:\s*\{\s*node:\s*(?:'([^']*)'|"([^"]*)"|([^,}]+))/.exec(line);
    if (!match || !currentPackage) continue;
    const range = (match[1] ?? match[2] ?? match[3] ?? '').trim();
    if (range) entries.push({ packageName: currentPackage, range });
  }

  return entries;
}

/**
 * Compare the lowest Node version allowed by package.json with every locked
 * dependency's Node engine range.
 *
 * @param {{ declaredEngine: string, lockedEngines: { packageName: string, range: string }[] }} input
 * @returns {{
 *   error: string | null,
 *   floor: string | null,
 *   declaredRange: string | null,
 *   drifts: { packageName: string, range: string }[],
 *   skipped: { packageName: string, range: string }[],
 * }}
 */
export function evaluateNodeEngineFloor({ declaredEngine, lockedEngines }) {
  const declaredRange = semver.validRange((declaredEngine ?? '').trim());
  if (!declaredRange) {
    return {
      error: `invalid package.json engines.node "${declaredEngine ?? ''}"`,
      floor: null,
      declaredRange: null,
      drifts: [],
      skipped: [],
    };
  }

  const floor = semver.minVersion(declaredRange);
  if (!floor) {
    return {
      error: `could not determine minimum Node version from "${declaredEngine}"`,
      floor: null,
      declaredRange,
      drifts: [],
      skipped: [],
    };
  }

  const seen = new Set();
  const drifts = [];
  const skipped = [];
  for (const entry of lockedEngines) {
    const key = `${entry.packageName}\0${entry.range}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const range = semver.validRange(entry.range);
    if (!range) {
      skipped.push(entry);
      continue;
    }
    if (!semver.satisfies(floor, range)) {
      drifts.push(entry);
    }
  }

  return {
    error: null,
    floor: floor.version,
    declaredRange,
    drifts,
    skipped,
  };
}

function main() {
  if (!fs.existsSync(PACKAGE_JSON) || !fs.existsSync(LOCKFILE)) {
    console.error('check-node-engine: package.json or pnpm-lock.yaml missing.');
    return 1;
  }

  let pkg;
  try {
    pkg = JSON.parse(fs.readFileSync(PACKAGE_JSON, 'utf8'));
  } catch (error) {
    console.error(
      `check-node-engine: failed to parse package.json (${error instanceof Error ? error.message : String(error)})`,
    );
    return 1;
  }

  const declaredEngine = pkg.engines?.node;
  const lockedEngines = parseLockedNodeEngines(fs.readFileSync(LOCKFILE, 'utf8'));
  const result = evaluateNodeEngineFloor({
    declaredEngine: typeof declaredEngine === 'string' ? declaredEngine : '',
    lockedEngines,
  });

  console.log('');
  console.log('Checking package.json engines.node against locked dependency requirements...');

  if (result.error) {
    console.error(`  ${result.error}`);
    console.error('  Set package.json engines.node to a valid Node octothorpe range.');
    return 1;
  }

  console.log(`  package.json engines.node: ${declaredEngine} (minimum ${result.floor})`);
  for (const skipped of result.skipped) {
    console.log(
      `  ${skipped.packageName}: unparsable engines.node range "${skipped.range}" — skipped`,
    );
  }

  if (result.drifts.length === 0) {
    console.log('  Minimum Node version satisfies every locked dependency.');
    return 0;
  }

  console.log(
    `  package.json floor ${result.floor} is rejected by ${result.drifts.length} locked dependency engine range(s):`,
  );
  for (const drift of result.drifts) {
    console.log(`    ${drift.packageName}: ${drift.range}`);
  }
  console.log('    Raise package.json engines.node to a shared supported Node version, then align');
  console.log(
    '    check-environment fallback, docs, CI/Flatpak/Nix Node pins, and tests in the same change.',
  );
  return DRIFT_EXIT_CODE;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exit(main());
}
