#!/usr/bin/env node
/**
 * Build, Ed25519-sign, upload, and re-verify the signed update manifest on an
 * existing draft GitHub release. Runs only in the protected release-manifest
 * environment; the signing key must never be available to build jobs.
 */
import { createHash } from 'node:crypto';
import {
  closeSync,
  fstatSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { authToken, fail, getRelease, trustedGithubReleaseId } from './github-release-api.mjs';
import {
  decodePrivateSigningKey,
  publicKeyEntryForPrivateKey,
  readSigningKeyConfig,
  isLinuxPortableZipFileName,
  selectUpdateArtifactAssets,
  serializeUpdateManifest,
  signUpdateManifestBytes,
  UPDATE_MANIFEST_DEFAULT_VALID_DAYS,
  UPDATE_MANIFEST_FILE_NAME,
  UPDATE_MANIFEST_SIGNATURE_FILE_NAME,
  verifyUpdateManifestSignature,
} from './lib/update-manifest.mjs';
import { uploadReleaseAssets } from './ci-upload-release-assets.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PACKAGE_JSON_PATH = path.join(ROOT, 'package.json');
const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const TRUSTED_RELEASE_ASSET_API_URL_RE =
  /^https:\/\/api\.github\.com\/repos\/Colorado-Mesh\/mesh-client\/releases\/assets\/\d+$/;
const MAX_MANIFEST_RESPONSE_BYTES = 300 * 1024;
const MAX_SIGNATURE_RESPONSE_BYTES = 32 * 1024;
const ARTIFACT_DOWNLOAD_TIMEOUT_MS = 5 * 60 * 1000;
const ARTIFACT_DOWNLOAD_CONCURRENCY = 4;
const MAX_SMOKE_DIGEST_FILES = 64;
const MAX_SMOKE_DIGEST_BYTES = 512 * 1024;
const MANIFEST_VALID_DAYS_MIN = 1;
const MANIFEST_VALID_DAYS_MAX = 365;

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function assertTrustedReleaseAssetApiUrl(url) {
  if (typeof url !== 'string' || !TRUSTED_RELEASE_ASSET_API_URL_RE.test(url)) {
    throw new Error(`Unexpected GitHub release asset API URL: ${String(url)}`);
  }
  return url;
}

function parsePositiveSafeInteger(raw, label) {
  const text = String(raw ?? '');
  if (!/^[1-9]\d{0,15}$/.test(text)) {
    throw new Error(`${label} must be a positive integer`);
  }
  const value = Number(text);
  if (!Number.isSafeInteger(value)) {
    throw new Error(`${label} must be a safe integer`);
  }
  return value;
}

async function readBoundedResponseBytes(response, maxBytes) {
  const body = response.body;
  if (!body) return new Uint8Array(0);
  const reader = body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error('Response exceeds the allowed size');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

async function downloadReleaseAssetBytes(asset, token, maxBytes, fetchImpl = fetch) {
  const url = assertTrustedReleaseAssetApiUrl(asset.url);
  const response = await fetchImpl(url, {
    headers: {
      Accept: 'application/octet-stream',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
    },
    signal: AbortSignal.timeout(ARTIFACT_DOWNLOAD_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`Downloading ${asset.name} failed (HTTP ${String(response.status)})`);
  }
  return readBoundedResponseBytes(response, maxBytes);
}

/**
 * Stream a draft-release asset through SHA-256 while enforcing its declared size.
 * Nothing is written to disk; an endless/oversized body is rejected mid-stream.
 */
export async function downloadAndHashReleaseAsset(asset, token, fetchImpl = fetch) {
  const url = assertTrustedReleaseAssetApiUrl(asset.url);
  if (
    typeof asset.name !== 'string' ||
    typeof asset.size !== 'number' ||
    !Number.isSafeInteger(asset.size) ||
    asset.size <= 0
  ) {
    throw new Error('Release asset metadata is invalid');
  }
  const response = await fetchImpl(url, {
    headers: {
      Accept: 'application/octet-stream',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
    },
    signal: AbortSignal.timeout(ARTIFACT_DOWNLOAD_TIMEOUT_MS),
  });
  if (!response.ok || !response.body) {
    throw new Error(`Downloading ${asset.name} failed (HTTP ${String(response.status)})`);
  }
  const hash = createHash('sha256');
  const reader = response.body.getReader();
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > asset.size) {
        await reader.cancel();
        throw new Error(`Release asset ${asset.name} exceeded its declared size`);
      }
      hash.update(value);
    }
  } finally {
    reader.releaseLock();
  }
  if (total !== asset.size) {
    throw new Error(
      `Release asset ${asset.name} size mismatch (expected ${asset.size}, got ${total})`,
    );
  }
  return { name: asset.name, size: total, sha256: hash.digest('hex') };
}

async function hashReleaseArtifacts(selected, assetByName, token, fetchImpl) {
  const results = new Array(selected.length);
  let nextIndex = 0;
  async function worker() {
    for (;;) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= selected.length) return;
      const entry = selected[index];
      const asset = assetByName.get(entry.name);
      if (!asset) throw new Error(`Release asset ${entry.name} disappeared during hashing`);
      results[index] = await downloadAndHashReleaseAsset(asset, token, fetchImpl);
    }
  }
  const workers = Math.min(ARTIFACT_DOWNLOAD_CONCURRENCY, selected.length);
  await Promise.all(Array.from({ length: workers }, () => worker()));
  return results;
}

/**
 * Re-download manifest + signature from the draft and confirm the signed
 * artifact list covers every required update artifact on the release.
 */
function hasUnsafeDigestNameChar(value) {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f || code === 0x2f || code === 0x5c) return true;
  }
  return false;
}

function assertSafeDigestArtifactName(name) {
  if (
    typeof name !== 'string' ||
    name.length === 0 ||
    name === '.' ||
    name === '..' ||
    path.basename(name) !== name ||
    hasUnsafeDigestNameChar(name)
  ) {
    throw new Error(`Invalid digest artifact name: ${JSON.stringify(name)}`);
  }
  return name;
}

function collectDigestJsonFiles(rootDir) {
  const files = [];
  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && entry.name.endsWith('.json')) {
        files.push(full);
      }
    }
  }
  walk(rootDir);
  return files.sort();
}

/**
 * Read and merge the smoke-tested artifact digest files produced by each
 * packaging-smoke matrix job in this workflow run.
 */
export function readSmokeArtifactDigests(rootDir) {
  if (typeof rootDir !== 'string' || !rootDir) {
    throw new Error('Smoke-tested artifact digest directory is required');
  }
  let files;
  try {
    files = collectDigestJsonFiles(rootDir);
  } catch (error) {
    throw new Error(
      `Could not read smoke-tested artifact digests from ${rootDir}: ${
        error instanceof Error ? error.message : String(error)
      }`,
      { cause: error },
    );
  }
  if (files.length === 0 || files.length > MAX_SMOKE_DIGEST_FILES) {
    throw new Error(
      `Expected 1..${MAX_SMOKE_DIGEST_FILES} smoke digest files, got ${files.length}`,
    );
  }
  const digestByName = new Map();
  for (const filePath of files) {
    // Open once and fstat/read from the same descriptor to avoid a statSync→readFileSync
    // TOCTOU race (CodeQL js/file-system-race).
    const fd = openSync(filePath, 'r');
    let fileContent;
    let parsed;
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_SMOKE_DIGEST_BYTES) {
        throw new Error(`Smoke digest file has an invalid size: ${filePath}`);
      }
      try {
        fileContent = readFileSync(fd, 'utf8');
      } catch (error) {
        throw new Error(
          `Smoke digest file could not be read: ${filePath} (${
            error instanceof Error ? error.message : String(error)
          })`,
          { cause: error },
        );
      }
    } finally {
      closeSync(fd);
    }
    try {
      parsed = JSON.parse(fileContent);
    } catch (error) {
      throw new Error(
        `Smoke digest file is not valid JSON: ${filePath} (${
          error instanceof Error ? error.message : String(error)
        })`,
        { cause: error },
      );
    }
    if (
      !isRecord(parsed) ||
      parsed.schemaVersion !== 1 ||
      !Array.isArray(parsed.artifacts) ||
      parsed.artifacts.length === 0
    ) {
      throw new Error(`Smoke digest file has an invalid schema: ${filePath}`);
    }
    for (const entry of parsed.artifacts) {
      if (
        !isRecord(entry) ||
        typeof entry.size !== 'number' ||
        !Number.isSafeInteger(entry.size) ||
        entry.size <= 0 ||
        typeof entry.sha256 !== 'string' ||
        !/^[0-9a-f]{64}$/.test(entry.sha256)
      ) {
        throw new Error(`Smoke digest file has an invalid artifact entry: ${filePath}`);
      }
      const name = assertSafeDigestArtifactName(entry.name);
      const existing = digestByName.get(name);
      if (existing && (existing.size !== entry.size || existing.sha256 !== entry.sha256)) {
        throw new Error(`Conflicting smoke-test digests for ${name}`);
      }
      digestByName.set(name, { name, size: entry.size, sha256: entry.sha256 });
    }
  }
  return digestByName;
}

async function releaseAssetSha256(asset, token, fetchImpl) {
  if (typeof asset.digest === 'string' && /^sha256:[0-9a-f]{64}$/.test(asset.digest)) {
    return asset.digest.slice('sha256:'.length);
  }
  const hashed = await downloadAndHashReleaseAsset(asset, token, fetchImpl);
  return hashed.sha256;
}

/**
 * Re-download manifest + signature from the draft, verify the signature over
 * the original bytes, decode only after verification, and confirm every current
 * draft installer digest matches the signed manifest.
 */
export async function verifyPublishedUpdateManifest(release, token, keyConfig, fetchImpl = fetch) {
  if (!isRecord(release) || release.draft !== true || !Array.isArray(release.assets)) {
    throw new Error('Release is not a draft with assets');
  }
  const assetByName = new Map(release.assets.map((asset) => [asset.name, asset]));
  const manifestAsset = assetByName.get(UPDATE_MANIFEST_FILE_NAME);
  const signatureAsset = assetByName.get(UPDATE_MANIFEST_SIGNATURE_FILE_NAME);
  const tag = release.tag_name;
  if (typeof tag !== 'string' || !/^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(tag)) {
    throw new Error('Release has no exact vX.Y.Z tag');
  }
  const releaseVersion = tag.slice(1);
  if (!manifestAsset || !signatureAsset) {
    throw new Error('Draft release is missing the signed update manifest assets');
  }
  const manifestBytes = await downloadReleaseAssetBytes(
    manifestAsset,
    token,
    MAX_MANIFEST_RESPONSE_BYTES,
    fetchImpl,
  );
  const signatureBytes = await downloadReleaseAssetBytes(
    signatureAsset,
    token,
    MAX_SIGNATURE_RESPONSE_BYTES,
    fetchImpl,
  );
  verifyUpdateManifestSignature(manifestBytes, signatureBytes, keyConfig);
  let manifestText;
  try {
    manifestText = new TextDecoder('utf-8', { fatal: true }).decode(manifestBytes);
  } catch (error) {
    throw new Error(
      `Published update manifest is not valid UTF-8: ${
        error instanceof Error ? error.message : String(error)
      }`,
      { cause: error },
    );
  }
  let manifest;
  try {
    manifest = JSON.parse(manifestText);
  } catch {
    throw new Error('Published update manifest is not valid JSON');
  }
  if (
    !isRecord(manifest) ||
    manifest.schemaVersion !== 1 ||
    manifest.product !== 'mesh-client' ||
    manifest.releaseVersion !== releaseVersion ||
    manifest.releaseTag !== tag ||
    !Array.isArray(manifest.artifacts)
  ) {
    throw new Error('Published update manifest does not match the release');
  }
  const expected = selectUpdateArtifactAssets(release.assets, releaseVersion);
  const listed = manifest.artifacts;
  if (listed.length !== expected.length) {
    throw new Error('Published update manifest does not cover the exact draft update artifacts');
  }
  for (const [index, expectedEntry] of expected.entries()) {
    const signedEntry = listed[index];
    if (
      !isRecord(signedEntry) ||
      signedEntry.name !== expectedEntry.name ||
      signedEntry.size !== expectedEntry.size ||
      typeof signedEntry.sha256 !== 'string' ||
      !/^[0-9a-f]{64}$/.test(signedEntry.sha256)
    ) {
      throw new Error('Published update manifest does not cover the exact draft update artifacts');
    }
    const releaseAsset = assetByName.get(expectedEntry.name);
    if (
      !releaseAsset ||
      releaseAsset.size !== expectedEntry.size ||
      typeof releaseAsset.url !== 'string'
    ) {
      throw new Error(`Published draft asset metadata is invalid for ${expectedEntry.name}`);
    }
    const actualSha256 = await releaseAssetSha256(releaseAsset, token, fetchImpl);
    if (actualSha256 !== signedEntry.sha256) {
      throw new Error(
        `Published draft asset digest does not match the signed manifest: ${expectedEntry.name}`,
      );
    }
  }
  return manifest;
}

export async function publishSignedUpdateManifest(options) {
  const token = options.token;
  const releaseId = trustedGithubReleaseId(options.releaseId);
  const packageVersion = String(options.packageVersion ?? '');
  const tag = String(options.tag ?? '');
  if (!SEMVER_RE.test(packageVersion) || tag !== `v${packageVersion}`) {
    throw new Error('Release tag must be vX.Y.Z matching package.json');
  }
  const revision = parsePositiveSafeInteger(options.revision, 'manifest revision');
  const validDays = parsePositiveSafeInteger(
    options.validDays ?? UPDATE_MANIFEST_DEFAULT_VALID_DAYS,
    'manifest valid days',
  );
  if (validDays < MANIFEST_VALID_DAYS_MIN || validDays > MANIFEST_VALID_DAYS_MAX) {
    throw new Error(
      `manifest valid days must be ${MANIFEST_VALID_DAYS_MIN}..${MANIFEST_VALID_DAYS_MAX}`,
    );
  }
  const fetchImpl = options.fetchImpl ?? fetch;
  const get = options.getRelease ?? getRelease;
  const nowMs = options.nowMs ?? Date.now();

  const release = await get(releaseId, token);
  if (!isRecord(release) || release.draft !== true || !Array.isArray(release.assets)) {
    throw new Error('Target GitHub release is not a draft with assets');
  }
  if (release.tag_name !== tag) {
    throw new Error(`Draft release tag_name (${String(release.tag_name)}) does not match ${tag}`);
  }
  const selected = selectUpdateArtifactAssets(release.assets, packageVersion);
  const assetByName = new Map(release.assets.map((asset) => [asset.name, asset]));
  const hashedArtifacts = await hashReleaseArtifacts(selected, assetByName, token, fetchImpl);
  const smokeDigests = readSmokeArtifactDigests(options.smokeDigestsDir);
  const selectedNames = new Set(selected.map((entry) => entry.name));
  for (const artifact of hashedArtifacts) {
    const tested = smokeDigests.get(artifact.name);
    if (!tested) {
      throw new Error(`Release artifact ${artifact.name} has no passed smoke-test digest`);
    }
    if (tested.size !== artifact.size || tested.sha256 !== artifact.sha256) {
      throw new Error(`Release artifact ${artifact.name} differs from the smoke-tested bytes`);
    }
  }
  for (const name of smokeDigests.keys()) {
    if (selectedNames.has(name)) continue;
    // Linux portable zips are smoke-hashed and attested, but they are not updater artifacts.
    if (isLinuxPortableZipFileName(name)) {
      if (!assetByName.has(name)) {
        throw new Error(`Smoke-tested artifact ${name} is missing from the draft release`);
      }
      continue;
    }
    throw new Error(`Smoke-tested artifact ${name} is missing from the draft release`);
  }

  const privateKey = decodePrivateSigningKey(options.signingKeyBase64);
  const keyConfig = readSigningKeyConfig(options.signingKeysPath);
  const keyEntry = publicKeyEntryForPrivateKey(privateKey);
  if (!keyConfig.keys.some((entry) => entry.keyId === keyEntry.keyId)) {
    throw new Error(
      'Signing key does not match any trusted public key in update-signing-keys.json',
    );
  }
  const manifestBytes = serializeUpdateManifest({
    releaseVersion: packageVersion,
    releaseTag: tag,
    manifestRevision: revision,
    issuedAt: new Date(nowMs).toISOString(),
    expiresAt: new Date(nowMs + validDays * 24 * 60 * 60 * 1000).toISOString(),
    artifacts: hashedArtifacts,
  });
  const signed = signUpdateManifestBytes(manifestBytes, privateKey);
  verifyUpdateManifestSignature(manifestBytes, signed.signatureBytes, keyConfig);

  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'mesh-update-manifest-'));
  try {
    const manifestPath = path.join(tempDir, UPDATE_MANIFEST_FILE_NAME);
    const signaturePath = path.join(tempDir, UPDATE_MANIFEST_SIGNATURE_FILE_NAME);
    writeFileSync(manifestPath, manifestBytes);
    writeFileSync(signaturePath, signed.signatureBytes);
    const upload = options.uploadReleaseAssets ?? uploadReleaseAssets;
    await upload({
      releaseId,
      token,
      files: [manifestPath, signaturePath],
      get: options.uploadGetRelease ?? get,
      log: options.log,
    });
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }

  const updatedRelease = await get(releaseId, token);
  const verified = await verifyPublishedUpdateManifest(updatedRelease, token, keyConfig, fetchImpl);
  return {
    manifest: verified,
    artifactCount: hashedArtifacts.length,
    keyId: keyEntry.keyId,
  };
}

function deriveManifestRevision(env, packageVersion) {
  if (env.MANIFEST_REVISION) {
    return parsePositiveSafeInteger(env.MANIFEST_REVISION, 'MANIFEST_REVISION');
  }
  const match = SEMVER_RE.exec(packageVersion);
  if (!match) throw new Error('Release version must be X.Y.Z for manifest revision allocation');
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (major > 999 || minor > 999 || patch > 999) {
    throw new Error('Manifest revision allocation supports semver components up to 999');
  }
  const attempt = parsePositiveSafeInteger(env.GITHUB_RUN_ATTEMPT, 'GITHUB_RUN_ATTEMPT');
  if (attempt > 999) {
    throw new Error('GITHUB_RUN_ATTEMPT exceeds the supported manifest revision range');
  }
  // Order by release version first so an earlier-started workflow for an older
  // tag can never publish a higher revision than a newer official release.
  const versionPart = (major * 1000 + minor) * 1000 + patch;
  const revision = versionPart * 1000 + attempt;
  if (!Number.isSafeInteger(revision)) {
    throw new Error('Derived manifest revision is not a safe integer');
  }
  return revision;
}

export function resolvePublishManifestConfig(env, packageVersion) {
  const tag = String(env.RELEASE_TAG ?? '');
  if (!SEMVER_RE.test(packageVersion) || tag !== `v${packageVersion}`) {
    throw new Error('RELEASE_TAG must be vX.Y.Z matching package.json');
  }
  const revision = deriveManifestRevision(env, packageVersion);
  const validDays = env.MANIFEST_VALID_DAYS
    ? parsePositiveSafeInteger(env.MANIFEST_VALID_DAYS, 'MANIFEST_VALID_DAYS')
    : UPDATE_MANIFEST_DEFAULT_VALID_DAYS;
  return {
    releaseId: trustedGithubReleaseId(env.RELEASE_ID),
    tag,
    packageVersion,
    revision,
    validDays,
    smokeDigestsDir: String(env.SMOKE_DIGESTS_DIR ?? ''),
    token: authToken(env),
    signingKeyBase64: String(env.UPDATE_MANIFEST_SIGNING_KEY ?? ''),
  };
}

async function main() {
  let packageVersion;
  try {
    packageVersion = JSON.parse(readFileSync(PACKAGE_JSON_PATH, 'utf8')).version;
  } catch (error) {
    fail(`Could not read package.json: ${error instanceof Error ? error.message : String(error)}`);
    return;
  }
  const config = resolvePublishManifestConfig(process.env, packageVersion);
  if (!config.signingKeyBase64) {
    fail(
      'UPDATE_MANIFEST_SIGNING_KEY is missing (configure it on the release-manifest environment)',
    );
    return;
  }
  if (!config.smokeDigestsDir) {
    fail('SMOKE_DIGESTS_DIR is required to bind the manifest to smoke-tested artifacts');
    return;
  }
  const result = await publishSignedUpdateManifest(config);
  console.debug(
    `[publish-update-manifest] OK — ${config.tag} manifest revision ${config.revision} covers ${result.artifactCount} artifact(s), signed by ${result.keyId}`,
  );
}

const entry = process.argv[1] ? pathToFileURL(process.argv[1]).href : '';
if (entry && import.meta.url === entry) {
  main().catch((error) => {
    const detail = error instanceof Error ? error.message : String(error);
    fail(`Unexpected error: ${detail}`);
  });
}
