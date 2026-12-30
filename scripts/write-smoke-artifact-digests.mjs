#!/usr/bin/env node
/**
 * Hash the final installer files downloaded by packaging-smoke, so the protected
 * manifest-signing job can prove the draft assets it signs are the exact bytes
 * that passed the smoke tests in this workflow run.
 */
import { createHash } from 'node:crypto';
import {
  createReadStream,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { isAttestedReleaseArtifactFileName } from './lib/update-manifest.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

async function hashFileSha256(filePath) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk);
  }
  return hash.digest('hex');
}

function collectFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectFiles(full));
    } else if (entry.isFile()) {
      out.push({ name: entry.name, path: full });
    }
  }
  return out;
}

export async function writeSmokeArtifactDigests({ rootDir, outPath, version }) {
  if (typeof rootDir !== 'string' || !rootDir) throw new Error('rootDir is required');
  if (typeof outPath !== 'string' || !outPath) throw new Error('outPath is required');
  if (typeof version !== 'string' || !SEMVER_RE.test(version)) {
    throw new Error(`Invalid release version: ${JSON.stringify(version)}`);
  }
  const files = collectFiles(rootDir);
  const byName = new Map();
  for (const file of files) {
    if (!isAttestedReleaseArtifactFileName(file.name)) continue;
    if (!file.name.includes(version)) {
      throw new Error(`Unexpected update artifact for another version: ${file.name}`);
    }
    const stat = statSync(file.path);
    if (!stat.isFile() || !Number.isSafeInteger(stat.size) || stat.size <= 0) {
      throw new Error(`Update artifact has an invalid size: ${file.name}`);
    }
    const sha256 = await hashFileSha256(file.path);
    const existing = byName.get(file.name);
    if (existing) {
      if (existing.size !== stat.size || existing.sha256 !== sha256) {
        throw new Error(`Conflicting duplicate update artifact: ${file.name}`);
      }
      continue;
    }
    byName.set(file.name, { name: file.name, size: stat.size, sha256 });
  }
  if (byName.size === 0) {
    throw new Error(`No update artifacts found under ${rootDir}`);
  }
  const artifacts = [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
  const payload = { schemaVersion: 1, artifacts };
  mkdirSync(path.dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(payload, null, 2)}\n`);
  return payload;
}

function resolveSmokeDigestConfig(argv, env) {
  let rootDir = path.join(ROOT, 'release');
  let outPath = path.join(ROOT, 'smoke-update-digests.json');
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--root') {
      const value = argv[++i];
      if (!value) throw new Error('--root requires a directory');
      rootDir = path.resolve(value);
    } else if (arg === '--out') {
      const value = argv[++i];
      if (!value) throw new Error('--out requires a file path');
      outPath = path.resolve(value);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  const version =
    typeof env?.MESH_CLIENT_SMOKE_VERSION === 'string' && env.MESH_CLIENT_SMOKE_VERSION
      ? env.MESH_CLIENT_SMOKE_VERSION
      : JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
  return { rootDir, outPath, version };
}

async function main() {
  const { rootDir, outPath, version } = resolveSmokeDigestConfig(
    process.argv.slice(2),
    process.env,
  );
  const payload = await writeSmokeArtifactDigests({ rootDir, outPath, version });
  console.debug(
    `[write-smoke-artifact-digests] wrote ${payload.artifacts.length} artifact digest(s) for ${version}`,
  );
}

const entry = process.argv[1] ? pathToFileURL(process.argv[1]).href : '';
if (entry && import.meta.url === entry) {
  main().catch((error) => {
    console.error(
      `[write-smoke-artifact-digests] ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(1);
  });
}
