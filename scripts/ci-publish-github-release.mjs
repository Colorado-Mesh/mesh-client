#!/usr/bin/env node
/**
 * Publish an already-verified draft GitHub release by id after a full preflight.
 * Protected workflow only: this is the sole approved publish path so immutable
 * releases can be enabled without relying on post-publish tag repair.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  authToken,
  fail,
  getRelease,
  listReleasesForTag,
  patchRelease,
  resolveTag,
  trustedGithubReleaseId,
} from './github-release-api.mjs';
import { isUntaggedPlaceholderTag } from './github-release-version.mjs';
import { readSigningKeyConfig } from './lib/update-manifest.mjs';
import { verifyPublishedUpdateManifest } from './publish-update-manifest.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PACKAGE_JSON_PATH = path.join(ROOT, 'package.json');
const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

const REQUIRED_RELEASE_ASSETS = [
  'update-manifest.json',
  'update-manifest.json.sig',
  'mesh-client-electron-attestation.sigstore.json',
  'mesh-client-flatpak-attestation.sigstore.json',
  'org.coloradomesh.MeshClient.flatpak-x86_64.flatpak',
  'org.coloradomesh.MeshClient.flatpak-aarch64.flatpak',
  'latest.yml',
  'latest-mac.yml',
  'latest-linux.yml',
  'latest-linux-arm64.yml',
];

/**
 * Validate the draft release before publication.
 * @param {{ id?: unknown, draft?: unknown, tag_name?: unknown, assets?: unknown }} release
 * @param {{ tag: string, packageVersion: string }} expected
 */
export function assertPublishableDraftRelease(release, { tag, packageVersion }) {
  if (!SEMVER_RE.test(packageVersion) || tag !== `v${packageVersion}`) {
    throw new Error(`Release tag must be vX.Y.Z matching package.json (${packageVersion})`);
  }
  if (!release || release.draft !== true) {
    throw new Error('Release is not a draft');
  }
  if (release.tag_name !== tag) {
    throw new Error(
      `Draft release tag_name is ${JSON.stringify(release.tag_name)} (expected ${tag})`,
    );
  }
  if (!Array.isArray(release.assets) || release.assets.length === 0) {
    throw new Error('Draft release has no assets');
  }
  const seen = new Set();
  for (const asset of release.assets) {
    if (!asset || typeof asset.name !== 'string' || asset.name.length === 0) {
      throw new Error('Draft release has an invalid asset entry');
    }
    if (seen.has(asset.name)) {
      throw new Error(`Draft release has duplicate asset ${asset.name}`);
    }
    seen.add(asset.name);
    if (typeof asset.size !== 'number' || !Number.isSafeInteger(asset.size) || asset.size <= 0) {
      throw new Error(`Draft release asset ${asset.name} has an invalid size`);
    }
  }
  const missing = REQUIRED_RELEASE_ASSETS.filter((name) => !seen.has(name));
  if (missing.length > 0) {
    throw new Error(`Draft release is missing required asset(s): ${missing.join(', ')}`);
  }
  return trustedGithubReleaseId(release.id);
}

function assetFingerprint(asset) {
  return {
    id: asset.id,
    name: asset.name,
    size: asset.size,
    digest: typeof asset.digest === 'string' ? asset.digest : null,
    updated_at: typeof asset.updated_at === 'string' ? asset.updated_at : null,
  };
}

/**
 * Capture the exact asset identities/digests that manifest verification checked.
 * @param {{ assets: Array<Record<string, unknown>> }} release
 */
export function captureReleaseAssetSnapshot(release) {
  return release.assets
    .map(assetFingerprint)
    .sort((a, b) => String(a.name).localeCompare(String(b.name)));
}

/**
 * Fail closed when a draft's assets no longer match the verified snapshot.
 * @param {ReturnType<typeof captureReleaseAssetSnapshot>} expected
 * @param {{ assets?: Array<Record<string, unknown>> }} release
 * @param {string} phase
 */
export function assertReleaseAssetSnapshot(expected, release, phase) {
  const actual = captureReleaseAssetSnapshot({
    assets: Array.isArray(release?.assets) ? release.assets : [],
  });
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      `Release assets changed ${phase}; refusing to publish — rerun the Publish release preflight`,
    );
  }
}

/**
 * Select the single draft for a tag, rejecting already-published or untagged matches.
 * @param {Array<Record<string, unknown>>} releases
 * @param {string} tag
 */
export function selectDraftReleaseForPublish(releases, tag) {
  if (!Array.isArray(releases) || releases.length === 0) {
    throw new Error(`No release found for ${tag}`);
  }
  if (releases.some((release) => release?.draft !== true)) {
    throw new Error(`Release for ${tag} is already published`);
  }
  if (
    releases.some(
      (release) => isUntaggedPlaceholderTag(release?.tag_name) || release?.tag_name !== tag,
    )
  ) {
    throw new Error(`Draft release for ${tag} is not tagged ${tag}`);
  }
  if (releases.length !== 1) {
    throw new Error(`Expected exactly one draft release for ${tag}, found ${releases.length}`);
  }
  return releases[0];
}

/**
 * @param {{
 *   tag: string,
 *   token: string,
 *   packageVersion: string,
 *   dryRun?: boolean,
 *   nowMs?: number,
 *   fetchImpl?: typeof fetch,
 *   signingKeysPath?: string,
 *   listReleases?: typeof listReleasesForTag,
 *   getReleaseById?: typeof getRelease,
 *   patchReleaseById?: typeof patchRelease,
 *   log?: (...args: unknown[]) => void,
 * }} options
 */
export async function publishGithubRelease(options) {
  const {
    tag,
    token,
    packageVersion,
    dryRun = false,
    nowMs = Date.now(),
    fetchImpl = fetch,
    signingKeysPath,
    listReleases = listReleasesForTag,
    getReleaseById = getRelease,
    patchReleaseById = patchRelease,
    log = console.debug,
  } = options;
  const releases = await listReleases(tag, token);
  const draft = selectDraftReleaseForPublish(releases, tag);
  const releaseId = assertPublishableDraftRelease(draft, { tag, packageVersion });
  const keyConfig = readSigningKeyConfig(signingKeysPath);
  const manifest = await verifyPublishedUpdateManifest(draft, token, keyConfig, fetchImpl);
  const verifiedAssets = captureReleaseAssetSnapshot(draft);
  const expiresMs = Date.parse(manifest.expiresAt);
  if (!Number.isFinite(expiresMs) || nowMs >= expiresMs) {
    throw new Error(
      `Signed update manifest expired at ${String(manifest.expiresAt)}; rerun the Sign release update manifest job before publishing`,
    );
  }
  log(
    `[ci-publish-github-release] Preflight OK for ${tag}: ${String(manifest.artifacts.length)} signed artifact(s), release ${releaseId}`,
  );

  const freshDraft = await getReleaseById(releaseId, token);
  assertPublishableDraftRelease(freshDraft, { tag, packageVersion });
  assertReleaseAssetSnapshot(verifiedAssets, freshDraft, 'after verification and before publish');

  if (dryRun) {
    log(`[ci-publish-github-release] Dry run: would publish release ${releaseId} as ${tag}`);
    return { published: false, releaseId, manifest };
  }

  await patchReleaseById(releaseId, token, { draft: false, tag_name: tag });
  const published = await getReleaseById(releaseId, token);
  if (published.draft !== false) {
    throw new Error(`Release ${releaseId} is still a draft after publish`);
  }
  if (published.tag_name !== tag) {
    throw new Error(
      `Published release ${releaseId} tag_name is ${JSON.stringify(published.tag_name)} (expected ${tag})`,
    );
  }
  assertReleaseAssetSnapshot(verifiedAssets, published, 'after publish');
  log(`[ci-publish-github-release] Published ${tag} (release ${releaseId})`);
  return { published: true, releaseId, manifest };
}

export function resolvePublishReleaseConfig(env, packageVersion, argv = []) {
  const tag = resolveTag(argv, env);
  const token = authToken(env);
  const dryRun = env.DRY_RUN === '1' || env.DRY_RUN === 'true';
  return { tag, token, packageVersion, dryRun };
}

async function main() {
  let packageVersion;
  try {
    packageVersion = JSON.parse(readFileSync(PACKAGE_JSON_PATH, 'utf8')).version;
  } catch (error) {
    fail(`Could not read package.json: ${error instanceof Error ? error.message : String(error)}`);
    return;
  }
  const config = resolvePublishReleaseConfig(process.env, packageVersion, process.argv.slice(2));
  await publishGithubRelease(config);
}

const entry = process.argv[1] ? pathToFileURL(process.argv[1]).href : '';
if (entry && import.meta.url === entry) {
  main().catch((error) => {
    const detail = error instanceof Error ? error.message : String(error);
    fail(`Unexpected error: ${detail}`);
  });
}
