#!/usr/bin/env node
/**
 * Rename electron-builder Windows zip outputs to arch-qualified portable names.
 *
 * Default Windows zip names are `Mesh-client-${version}-win.zip` and
 * `Mesh-client-${version}-arm64-win.zip`. `win.artifactName` would also rename
 * the NSIS installers, and a top-level `zip.artifactName` would rename macOS and
 * Linux zips. This script runs after `electron-builder --win` and before
 * `verify-win-packaging.mjs`.
 */
import { readdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { joinUnderRoot } from './lib/path-under-root.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * @param {string} version
 * @returns {{ x64: string, arm64: string }}
 */
export function canonicalWinZipNames(version) {
  return {
    x64: `Mesh-client-${version}-win-x64.zip`,
    arm64: `Mesh-client-${version}-win-arm64.zip`,
  };
}

/**
 * @param {string} name
 * @param {string} version
 * @returns {'x64' | 'arm64' | null}
 */
export function winZipArchFromBuilderName(name, version) {
  const canonical = canonicalWinZipNames(version);
  if (name === canonical.x64 || name === `Mesh-client-${version}-win.zip`) return 'x64';
  if (name === canonical.arm64 || name === `Mesh-client-${version}-arm64-win.zip`) {
    return 'arm64';
  }
  return null;
}

/**
 * Find the one Windows zip for `arch`, accepting `-run{N}` test-build stamps.
 * @param {string} version
 * @param {'x64' | 'arm64'} arch
 * @param {string[]} names
 * @returns {string}
 */
export function findWinZip(version, arch, names) {
  const expected = canonicalWinZipNames(version)[arch];
  const hits = names.filter(
    (name) => name.replace(/-run\d+(?=-arm64\.zip$|\.zip$)/, '') === expected,
  );
  if (hits.length !== 1) {
    throw new Error(
      `Expected exactly one ${arch} Windows zip, found ${hits.length}: ${hits.join(', ') || '(none)'}`,
    );
  }
  return hits[0];
}

/**
 * @param {string} releaseDir
 * @param {string} version
 * @returns {string[]} canonical names now present
 */
export function renameWinZipArtifacts(releaseDir, version) {
  const canonical = canonicalWinZipNames(version);
  const names = readdirSync(releaseDir, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name);
  /** @type {string[]} */
  const renamed = [];
  for (const arch of /** @type {const} */ (['x64', 'arm64'])) {
    const toName = canonical[arch];
    const hits = names.filter((name) => winZipArchFromBuilderName(name, version) === arch);
    if (hits.length === 0) {
      throw new Error(`Missing ${arch} Windows zip for ${version} in ${releaseDir}`);
    }
    const builderName = hits.find((name) => name !== toName);
    if (builderName) {
      const toPath = joinUnderRoot(releaseDir, toName);
      // A fresh builder output replaces a stale canonical zip from an earlier local build.
      rmSync(toPath, { force: true });
      renameSync(joinUnderRoot(releaseDir, builderName), toPath);
    }
    renamed.push(toName);
  }
  return renamed;
}

function main() {
  const { version } = JSON.parse(readFileSync(joinUnderRoot(ROOT, 'package.json'), 'utf-8'));
  if (typeof version !== 'string' || version.length === 0) {
    throw new Error('package.json version is required to rename Windows zip artifacts');
  }
  const renamed = renameWinZipArtifacts(joinUnderRoot(ROOT, 'release'), version);
  console.debug(`[rename-win-zip-artifacts] ${renamed.join(', ')}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    main();
  } catch (error) {
    console.error(
      `[rename-win-zip-artifacts] ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(1);
  }
}
