// @vitest-environment node
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  assertPublishableDraftRelease,
  publishGithubRelease,
  selectDraftReleaseForPublish,
} from './ci-publish-github-release.mjs';
import {
  createEd25519SigningKey,
  decodePrivateSigningKey,
  selectSignedReleaseAssets,
  serializeUpdateManifest,
  signUpdateManifestBytes,
} from './lib/update-manifest.mjs';

const VERSION = '6.17.2';
const TAG = `v${VERSION}`;
const NOW_MS = Date.parse('2026-12-18T12:00:00.000Z');
const ASSET_URL = (id) =>
  `https://api.github.com/repos/Colorado-Mesh/mesh-client/releases/assets/${id}`;

function buildRelease() {
  const names = [
    `Mesh-client-Setup-${VERSION}.exe`,
    `Mesh-client-Setup-${VERSION}-arm64.exe`,
    `Mesh-client-${VERSION}.dmg`,
    `Mesh-client-${VERSION}-mac.zip`,
    `Mesh-client-${VERSION}.AppImage`,
    `mesh-client_${VERSION}_amd64.deb`,
    `mesh-client_${VERSION}.x86_64.rpm`,
    `Mesh-client-${VERSION}-win-x64.zip`,
    `Mesh-client-${VERSION}-win-arm64.zip`,
    `Mesh-client-${VERSION}-linux-x64.zip`,
    `Mesh-client-${VERSION}-linux-arm64.zip`,
    'latest.yml',
    'latest-mac.yml',
    'latest-linux.yml',
    'latest-linux-arm64.yml',
    'mesh-client-electron-attestation.sigstore.json',
    'mesh-client-flatpak-attestation.sigstore.json',
    'org.coloradomesh.MeshClient.flatpak-x86_64.flatpak',
    'org.coloradomesh.MeshClient.flatpak-aarch64.flatpak',
  ];
  const assets = names.map((name, index) => ({
    id: index + 1,
    name,
    size: 1,
    url: ASSET_URL(index + 1),
  }));
  const contentByUrl = new Map();
  for (const asset of assets) {
    const bytes = Buffer.from(`${asset.name}:fixture`);
    asset.size = bytes.length;
    contentByUrl.set(asset.url, bytes);
  }
  return { release: { id: 77, draft: true, tag_name: TAG, assets }, contentByUrl };
}

function signRelease(release, key, keysPath) {
  writeFileSync(keysPath, JSON.stringify({ schemaVersion: 1, keys: [key.publicKeyEntry] }));
  const content = new Map();
  for (const asset of release.assets) {
    content.set(asset.url, Buffer.from(`${asset.name}:fixture`));
  }
  const artifacts = selectSignedReleaseAssets(release.assets, VERSION).map((entry) => {
    const asset = release.assets.find((candidate) => candidate.name === entry.name);
    const bytes = content.get(asset.url);
    return {
      name: entry.name,
      size: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    };
  });
  const manifest = serializeUpdateManifest({
    releaseVersion: VERSION,
    releaseTag: TAG,
    manifestRevision: 1,
    issuedAt: new Date(NOW_MS).toISOString(),
    expiresAt: new Date(NOW_MS + 24 * 60 * 60 * 1000).toISOString(),
    artifacts,
  });
  const signed = signUpdateManifestBytes(
    manifest,
    decodePrivateSigningKey(key.privateKeyPkcs8Base64),
  );
  for (const [name, bytes] of [
    ['update-manifest.json', manifest],
    ['update-manifest.json.sig', signed.signatureBytes],
  ]) {
    const id = release.assets.length + 100;
    const url = ASSET_URL(id);
    release.assets.push({ id, name, size: bytes.length, url });
    content.set(url, bytes);
  }
  return content;
}

const fetchFrom = (content) =>
  vi.fn(async (input) => {
    const bytes = content.get(String(input));
    if (bytes === undefined) return new Response('not found', { status: 404 });
    return new Response(bytes, { status: 200 });
  });

describe('publish draft release guards', () => {
  it('rejects non-draft, wrong-tag, duplicate, and missing-asset drafts', () => {
    const { release } = buildRelease();
    expect(() =>
      assertPublishableDraftRelease(
        { ...release, draft: false },
        { tag: TAG, packageVersion: VERSION },
      ),
    ).toThrow(/not a draft/);
    expect(() =>
      assertPublishableDraftRelease(
        { ...release, tag_name: 'v9.9.9' },
        { tag: TAG, packageVersion: VERSION },
      ),
    ).toThrow(/tag_name/);
    expect(() =>
      assertPublishableDraftRelease(
        { ...release, assets: [...release.assets, release.assets[0]] },
        { tag: TAG, packageVersion: VERSION },
      ),
    ).toThrow(/duplicate asset/);
    expect(() =>
      assertPublishableDraftRelease(
        { ...release, assets: release.assets.filter((asset) => asset.name !== 'latest.yml') },
        { tag: TAG, packageVersion: VERSION },
      ),
    ).toThrow(/missing required asset/);
  });

  it('requires exactly one draft for the tag and rejects published or untagged matches', () => {
    const { release } = buildRelease();
    expect(selectDraftReleaseForPublish([release], TAG)).toBe(release);
    expect(() => selectDraftReleaseForPublish([{ ...release, draft: false }], TAG)).toThrow(
      /already published/,
    );
    expect(() =>
      selectDraftReleaseForPublish([{ ...release, tag_name: 'untagged-abc' }], TAG),
    ).toThrow(/not tagged/);
    expect(() => selectDraftReleaseForPublish([release, { ...release, id: 78 }], TAG)).toThrow(
      /exactly one draft/,
    );
  });
});

describe('publishGithubRelease', () => {
  let tempDir;

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), 'mesh-publish-release-test-'));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('verifies the signed manifest and publishes with an explicit tag', async () => {
    const key = createEd25519SigningKey();
    const keysPath = path.join(tempDir, 'keys.json');
    const { release } = buildRelease();
    const content = signRelease(release, key, keysPath);
    const published = { ...release, draft: false };
    const patchReleaseById = vi.fn(async () => published);
    const getReleaseById = vi.fn().mockResolvedValueOnce(release).mockResolvedValueOnce(published);

    const result = await publishGithubRelease({
      tag: TAG,
      token: 'token',
      packageVersion: VERSION,
      nowMs: NOW_MS,
      signingKeysPath: keysPath,
      fetchImpl: fetchFrom(content),
      listReleases: async () => [release],
      getReleaseById,
      patchReleaseById,
      log: () => {},
    });
    expect(result.published).toBe(true);
    expect(patchReleaseById).toHaveBeenCalledWith(77, 'token', {
      draft: false,
      tag_name: TAG,
    });
    expect(getReleaseById).toHaveBeenCalledTimes(2);
  });

  it('dry run performs no publish mutation', async () => {
    const key = createEd25519SigningKey();
    const keysPath = path.join(tempDir, 'keys.json');
    const { release } = buildRelease();
    const content = signRelease(release, key, keysPath);
    const patchReleaseById = vi.fn();
    const result = await publishGithubRelease({
      tag: TAG,
      token: 'token',
      packageVersion: VERSION,
      nowMs: NOW_MS,
      dryRun: true,
      signingKeysPath: keysPath,
      fetchImpl: fetchFrom(content),
      listReleases: async () => [release],
      getReleaseById: async () => release,
      patchReleaseById,
      log: () => {},
    });
    expect(result.published).toBe(false);
    expect(patchReleaseById).not.toHaveBeenCalled();
  });

  it('fails when the published tag does not survive publication', async () => {
    const key = createEd25519SigningKey();
    const keysPath = path.join(tempDir, 'keys.json');
    const { release } = buildRelease();
    const content = signRelease(release, key, keysPath);
    await expect(
      publishGithubRelease({
        tag: TAG,
        token: 'token',
        packageVersion: VERSION,
        nowMs: NOW_MS,
        signingKeysPath: keysPath,
        fetchImpl: fetchFrom(content),
        listReleases: async () => [release],
        getReleaseById: vi
          .fn()
          .mockResolvedValueOnce(release)
          .mockResolvedValueOnce({ ...release, draft: false, tag_name: 'untagged-abc' }),
        patchReleaseById: async () => ({ ...release, draft: false }),
        log: () => {},
      }),
    ).rejects.toThrow(/tag_name/);
  });
});

describe('publishGithubRelease manifest expiry', () => {
  let tempDir;

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), 'mesh-publish-release-expiry-'));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('rejects an expired signed manifest before publishing', async () => {
    const key = createEd25519SigningKey();
    const keysPath = path.join(tempDir, 'keys.json');
    const { release } = buildRelease();
    const content = signRelease(release, key, keysPath);
    const patchReleaseById = vi.fn();
    await expect(
      publishGithubRelease({
        tag: TAG,
        token: 'token',
        packageVersion: VERSION,
        nowMs: NOW_MS + 2 * 24 * 60 * 60 * 1000,
        signingKeysPath: keysPath,
        fetchImpl: fetchFrom(content),
        listReleases: async () => [release],
        getReleaseById: vi.fn(),
        patchReleaseById,
        log: () => {},
      }),
    ).rejects.toThrow(/manifest expired.*rerun the Sign release update manifest job/i);
    expect(patchReleaseById).not.toHaveBeenCalled();
  });
});

describe('publishGithubRelease asset snapshot binding', () => {
  let tempDir;

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), 'mesh-publish-release-race-'));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('refuses to publish when a draft asset changes after manifest verification', async () => {
    const key = createEd25519SigningKey();
    const keysPath = path.join(tempDir, 'keys.json');
    const { release } = buildRelease();
    const content = signRelease(release, key, keysPath);
    const changedDraft = {
      ...release,
      assets: release.assets.map((asset, index) =>
        index === 0 ? { ...asset, id: 999999, size: asset.size + 1 } : asset,
      ),
    };
    const patchReleaseById = vi.fn();
    await expect(
      publishGithubRelease({
        tag: TAG,
        token: 'token',
        packageVersion: VERSION,
        nowMs: NOW_MS,
        signingKeysPath: keysPath,
        fetchImpl: fetchFrom(content),
        listReleases: async () => [release],
        getReleaseById: async () => changedDraft,
        patchReleaseById,
        log: () => {},
      }),
    ).rejects.toThrow(/Release assets changed after verification and before publish/);
    expect(patchReleaseById).not.toHaveBeenCalled();
  });
});
