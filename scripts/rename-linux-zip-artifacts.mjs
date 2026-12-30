#!/usr/bin/env node
/**
 * Rename electron-builder Linux zip outputs to arch-qualified portable names.
 *
 * Default Linux zip names are `${name}-${version}.zip` (x64, no arch) and
 * `${name}-${version}-arm64.zip`. A top-level `zip.artifactName` would also
 * rename macOS `*-mac.zip` archives, and `linux.artifactName` would rename
 * AppImage/deb/rpm. This script runs after `electron-builder --linux` and
 * before `verify-linux-packaging.mjs`.
 */
import { existsSync, readdirSync, readFileSync, renameSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * @param {string} version
 * @returns {{ x64: string, arm64: string }}
 */
export function canonicalLinuxZipNames(version) {
  return {
    x64: `Mesh-client-${version}-linux-x64.zip`,
    arm64: `Mesh-client-${version}-linux-arm64.zip`,
  };
}

/**
 * @param {string} name
 * @param {string} version
 * @returns {'x64' | 'arm64' | null}
 */
export function linuxZipArchFromBuilderName(name, version) {
  const canonical = canonicalLinuxZipNames(version);
  if (name === canonical.x64) return 'x64';
  if (name === canonical.arm64) return 'arm64';
  if (name === `mesh-client-${version}.zip` || name === `Mesh-client-${version}.zip`) return 'x64';
  if (name === `mesh-client-${version}-arm64.zip` || name === `Mesh-client-${version}-arm64.zip`) {
    return 'arm64';
  }
  return null;
}

/**
 * @param {string} releaseDir
 * @param {string} version
 * @returns {string[]} renamed destinations
 */
export function renameLinuxZipArtifacts(releaseDir, version) {
  if (!existsSync(releaseDir)) {
    throw new Error(`Missing release directory: ${releaseDir}`);
  }
  const canonical = canonicalLinuxZipNames(version);
  const names = readdirSync(releaseDir, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name);
  /** @type {Record<'x64' | 'arm64', string[]>} */
  const found = { x64: [], arm64: [] };
  for (const name of names) {
    const arch = linuxZipArchFromBuilderName(name, version);
    if (arch) found[arch].push(name);
  }
  /** @type {string[]} */
  const renamed = [];
  for (const arch of /** @type {const} */ (['x64', 'arm64'])) {
    const hits = found[arch];
    const toName = canonical[arch];
    const builderHits = hits.filter((name) => name !== toName);
    if (builderHits.length > 1) {
      throw new Error(
        `Expected at most one ${arch} Linux builder zip for ${version}, found ${
          builderHits.length
        }: ${builderHits.join(', ')}`,
      );
    }
    if (builderHits.length === 1) {
      const fromName = builderHits[0];
      const fromPath = path.join(releaseDir, fromName);
      const toPath = path.join(releaseDir, toName);
      try {
        unlinkSync(toPath);
      } catch (error) {
        if (!(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')) {
          throw error;
        }
      }
      renameSync(fromPath, toPath);
      renamed.push(toName);
      continue;
    }
    if (hits.includes(toName)) {
      renamed.push(toName);
      continue;
    }
    throw new Error(
      `Expected exactly one ${arch} Linux zip for ${version}, found ${hits.length}: ${
        hits.join(', ') || '(none)'
      }`,
    );
  }
  return renamed;
}

function readVersion() {
  const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf-8'));
  if (typeof pkg.version !== 'string' || pkg.version.length === 0) {
    throw new Error('package.json version is required to rename Linux zip artifacts');
  }
  return pkg.version;
}

function main() {
  const renamed = renameLinuxZipArtifacts(path.join(ROOT, 'release'), readVersion());
  console.debug(`[rename-linux-zip-artifacts] ${renamed.join(', ')}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    main();
  } catch (error) {
    console.error(
      `[rename-linux-zip-artifacts] ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(1);
  }
}
