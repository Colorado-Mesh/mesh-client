// @vitest-environment node
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createEd25519SigningKey,
  decodePrivateSigningKey,
  isAttestedReleaseArtifactFileName,
  serializeUpdateManifest,
  selectSignedReleaseAssets,
  selectUpdateArtifactAssets,
  signUpdateManifestBytes,
  validateSigningKeyConfig,
  verifyUpdateManifestSignature,
} from './lib/update-manifest.mjs';
import {
  downloadAndHashReleaseAsset,
  publishSignedUpdateManifest,
  resolvePublishManifestConfig,
  verifyPublishedUpdateManifest,
} from './publish-update-manifest.mjs';

const VERSION = '6.17.2';
const TAG = `v${VERSION}`;
const NOW_MS = Date.parse('2026-12-18T12:00:00.000Z');
const RELEASE_ASSET_URL = (id) =>
  `https://api.github.com/repos/Colorado-Mesh/mesh-client/releases/assets/${id}`;

function baseArtifactAssets() {
  return [
    `Mesh-client-Setup-${VERSION}.exe`,
    `Mesh-client-Setup-${VERSION}-arm64.exe`,
    `Mesh-client-${VERSION}.dmg`,
    `Mesh-client-${VERSION}-mac.zip`,
    `Mesh-client-${VERSION}.AppImage`,
    `mesh-client_${VERSION}_amd64.deb`,
    `mesh-client-${VERSION}.x86_64.rpm`,
  ].map((name, index) => ({
    id: index + 1,
    name,
    size: 1000 + index,
    url: RELEASE_ASSET_URL(index + 1),
  }));
}

function basePortableZipAssets() {
  return ['win-x64', 'win-arm64', 'linux-x64'].map((suffix, index) => ({
    id: 200 + index,
    name: `Mesh-client-${VERSION}-${suffix}.zip`,
    size: 1,
    url: RELEASE_ASSET_URL(200 + index),
  }));
}

function makeRelease(extraAssets = []) {
  return {
    id: 77,
    draft: true,
    tag_name: TAG,
    assets: [
      ...baseArtifactAssets(),
      ...basePortableZipAssets(),
      {
        id: 100,
        name: 'latest.yml',
        size: 12,
        url: RELEASE_ASSET_URL(100),
      },
      {
        id: 101,
        name: `Mesh-client-Setup-${VERSION}.exe.blockmap`,
        size: 13,
        url: RELEASE_ASSET_URL(101),
      },
      {
        id: 102,
        name: 'org.coloradomesh.MeshClient.flatpak-x86_64.flatpak',
        size: 14,
        url: RELEASE_ASSET_URL(102),
      },
      ...extraAssets,
    ],
  };
}

function fakeAssetFetch(contentByUrl) {
  return vi.fn(async (input) => {
    const body = contentByUrl.get(String(input));
    if (body === undefined) return new Response('not found', { status: 404 });
    return new Response(body, { status: 200 });
  });
}

function seedContent(assets, contentByUrl) {
  for (const [index, asset] of assets.entries()) {
    const bytes = Buffer.from(`${asset.name}:${String(index).padStart(4, '0')}`);
    asset.size = bytes.length;
    contentByUrl.set(asset.url, bytes);
    if (index % 2 === 0) {
      asset.digest = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
    }
  }
}

function writeSmokeDigests(dir, assets, contentByUrl) {
  mkdirSync(dir, { recursive: true });
  const artifacts = assets
    .filter((asset) => isAttestedReleaseArtifactFileName(asset.name))
    .map((asset) => {
      const bytes = contentByUrl.get(asset.url);
      if (!bytes) throw new Error(`Missing fixture content for ${asset.name}`);
      return {
        name: asset.name,
        size: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      };
    });
  writeFileSync(
    path.join(dir, 'smoke-update-digests.json'),
    JSON.stringify({ schemaVersion: 1, artifacts }),
  );
}

describe('update manifest signing primitives', () => {
  it('creates Ed25519 keys, signs exact bytes, and rejects tampering or wrong keys', () => {
    const key = createEd25519SigningKey();
    const privateKey = decodePrivateSigningKey(key.privateKeyPkcs8Base64);
    const config = validateSigningKeyConfig({
      schemaVersion: 1,
      keys: [key.publicKeyEntry],
    });
    const manifestBytes = serializeUpdateManifest({
      releaseVersion: VERSION,
      releaseTag: TAG,
      manifestRevision: 42,
      issuedAt: new Date(NOW_MS).toISOString(),
      expiresAt: new Date(NOW_MS + 24 * 60 * 60 * 1000).toISOString(),
      artifacts: [
        {
          name: `Mesh-client-Setup-${VERSION}.exe`,
          size: 10,
          sha256: 'a'.repeat(64),
        },
      ],
    });
    const signed = signUpdateManifestBytes(manifestBytes, privateKey);
    expect(verifyUpdateManifestSignature(manifestBytes, signed.signatureBytes, config).keyId).toBe(
      key.publicKeyEntry.keyId,
    );

    const tampered = Buffer.concat([manifestBytes, Buffer.from(' ')]);
    expect(() => verifyUpdateManifestSignature(tampered, signed.signatureBytes, config)).toThrow(
      /does not match/,
    );

    const other = createEd25519SigningKey();
    expect(() =>
      verifyUpdateManifestSignature(
        manifestBytes,
        signed.signatureBytes,
        validateSigningKeyConfig({ schemaVersion: 1, keys: [other.publicKeyEntry] }),
      ),
    ).toThrow(/not trusted/);
  });

  it('selects final Electron installers and signs portable zips too', () => {
    const release = makeRelease();
    const installers = selectUpdateArtifactAssets(release.assets, VERSION);
    expect(installers.map((entry) => entry.name)).toEqual(
      baseArtifactAssets()
        .map((asset) => asset.name)
        .sort((a, b) => a.localeCompare(b)),
    );
    const signed = selectSignedReleaseAssets(release.assets, VERSION);
    expect(signed.map((entry) => entry.name)).toEqual(
      [...baseArtifactAssets(), ...basePortableZipAssets()]
        .map((asset) => asset.name)
        .sort((a, b) => a.localeCompare(b)),
    );

    expect(() =>
      selectUpdateArtifactAssets(
        release.assets.filter((asset) => !asset.name.endsWith('.rpm')),
        VERSION,
      ),
    ).toThrow(/missing update artifact type/);
    expect(() =>
      selectSignedReleaseAssets(
        release.assets.filter((asset) => !/-(?:win|linux)-[a-z0-9]+\.zip$/.test(asset.name)),
        VERSION,
      ),
    ).toThrow(/missing portable zip/);
  });
});

describe('release asset hashing and manifest publishing', () => {
  let tempDir;

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), 'mesh-update-publish-test-'));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('streams an asset through SHA-256 and enforces its declared size', async () => {
    const bytes = Buffer.from('installer-bytes');
    const url = RELEASE_ASSET_URL(5);
    const content = new Map([[url, bytes]]);
    const fetchImpl = fakeAssetFetch(content);
    const asset = { name: 'Mesh-client-Setup-6.17.2.exe', size: bytes.length, url };
    await expect(downloadAndHashReleaseAsset(asset, 'token', fetchImpl)).resolves.toEqual({
      name: asset.name,
      size: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    });

    await expect(
      downloadAndHashReleaseAsset({ ...asset, size: bytes.length - 1 }, 'token', fetchImpl),
    ).rejects.toThrow(/exceeded its declared size/);
  });

  it('signs, uploads, and re-verifies the exact draft assets', async () => {
    const key = createEd25519SigningKey();
    const keyConfigPath = path.join(tempDir, 'keys.json');
    writeFileSync(keyConfigPath, JSON.stringify({ schemaVersion: 1, keys: [key.publicKeyEntry] }));
    const portableZips = basePortableZipAssets();
    const release = makeRelease();
    const contentByUrl = new Map();
    seedContent(release.assets, contentByUrl);
    const smokeDigestsDir = path.join(tempDir, 'smoke-digests');
    writeSmokeDigests(smokeDigestsDir, release.assets, contentByUrl);
    const fetchImpl = fakeAssetFetch(contentByUrl);
    const currentRelease = release;
    const nextAssetId = { value: 500 };
    const uploadReleaseAssets = vi.fn(async ({ files }) => {
      for (const filePath of files) {
        const name = path.basename(filePath);
        const bytes = readFileSync(filePath);
        const url = RELEASE_ASSET_URL(nextAssetId.value++);
        contentByUrl.set(url, bytes);
        currentRelease.assets = [
          ...currentRelease.assets.filter((asset) => asset.name !== name),
          { name, size: bytes.length, url },
        ];
      }
      return files.length;
    });
    const getRelease = vi.fn(async () => currentRelease);

    const result = await publishSignedUpdateManifest({
      token: 'token',
      releaseId: 77,
      tag: TAG,
      packageVersion: VERSION,
      revision: 4200,
      validDays: 30,
      signingKeyBase64: key.privateKeyPkcs8Base64,
      signingKeysPath: keyConfigPath,
      smokeDigestsDir,
      fetchImpl,
      getRelease,
      uploadReleaseAssets,
      nowMs: NOW_MS,
      log: () => {},
    });

    expect(result.artifactCount).toBe(baseArtifactAssets().length + portableZips.length);
    const signedNames = result.manifest.artifacts.map((entry) => entry.name);
    for (const zip of portableZips) expect(signedNames).toContain(zip.name);
    expect(result.keyId).toBe(key.publicKeyEntry.keyId);
    expect(result.manifest.releaseVersion).toBe(VERSION);
    expect(result.manifest.manifestRevision).toBe(4200);
    expect(result.manifest.expiresAt).toBe(
      new Date(NOW_MS + 30 * 24 * 60 * 60 * 1000).toISOString(),
    );
    expect(uploadReleaseAssets).toHaveBeenCalledTimes(1);
    expect(getRelease).toHaveBeenCalledTimes(2);

    const manifestBytes = contentByUrl.get(
      currentRelease.assets.find((asset) => asset.name === 'update-manifest.json').url,
    );
    const signatureBytes = contentByUrl.get(
      currentRelease.assets.find((asset) => asset.name === 'update-manifest.json.sig').url,
    );
    expect(() =>
      verifyUpdateManifestSignature(manifestBytes, signatureBytes, {
        schemaVersion: 1,
        keys: [key.publicKeyEntry],
      }),
    ).not.toThrow();
  });

  it('rejects non-draft releases and manifest validation mismatches', async () => {
    const key = createEd25519SigningKey();
    const keyConfigPath = path.join(tempDir, 'keys.json');
    writeFileSync(keyConfigPath, JSON.stringify({ schemaVersion: 1, keys: [key.publicKeyEntry] }));
    await expect(
      publishSignedUpdateManifest({
        token: 'token',
        releaseId: 77,
        tag: TAG,
        packageVersion: VERSION,
        revision: 1,
        signingKeyBase64: key.privateKeyPkcs8Base64,
        signingKeysPath: keyConfigPath,
        fetchImpl: fakeAssetFetch(new Map()),
        getRelease: async () => ({ ...makeRelease(), draft: false }),
      }),
    ).rejects.toThrow(/not a draft/);

    const release = makeRelease();
    const content = new Map();
    seedContent(release.assets, content);
    await expect(
      verifyPublishedUpdateManifest(
        release,
        'token',
        { schemaVersion: 1, keys: [key.publicKeyEntry] },
        fakeAssetFetch(content),
      ),
    ).rejects.toThrow(/missing the signed update manifest/);
  });

  it('rejects draft installer bytes that differ from the smoke-tested digests', async () => {
    const key = createEd25519SigningKey();
    const keyConfigPath = path.join(tempDir, 'keys.json');
    writeFileSync(keyConfigPath, JSON.stringify({ schemaVersion: 1, keys: [key.publicKeyEntry] }));
    const release = makeRelease();
    const contentByUrl = new Map();
    seedContent(release.assets, contentByUrl);
    const smokeDigestsDir = path.join(tempDir, 'smoke-digests');
    writeSmokeDigests(smokeDigestsDir, release.assets, contentByUrl);
    const target = release.assets.find((asset) => asset.name.endsWith('.exe'));
    const original = contentByUrl.get(target.url);
    contentByUrl.set(target.url, Buffer.from(original.toString('utf8').replace(/.$/, '!')));
    const uploadReleaseAssets = vi.fn();

    await expect(
      publishSignedUpdateManifest({
        token: 'token',
        releaseId: 77,
        tag: TAG,
        packageVersion: VERSION,
        revision: 1,
        signingKeyBase64: key.privateKeyPkcs8Base64,
        signingKeysPath: keyConfigPath,
        smokeDigestsDir,
        fetchImpl: fakeAssetFetch(contentByUrl),
        getRelease: async () => release,
        uploadReleaseAssets,
      }),
    ).rejects.toThrow(/differs from the smoke-tested bytes/);
    expect(uploadReleaseAssets).not.toHaveBeenCalled();
  });

  it('orders revisions by release version before same-version workflow attempt', () => {
    const key = createEd25519SigningKey();
    const baseEnv = {
      GH_TOKEN: 'token',
      RELEASE_ID: '77',
      GITHUB_RUN_ATTEMPT: '2',
      SMOKE_DIGESTS_DIR: 'smoke-digests',
      UPDATE_MANIFEST_SIGNING_KEY: key.privateKeyPkcs8Base64,
    };
    const config = resolvePublishManifestConfig({ ...baseEnv, RELEASE_TAG: TAG }, VERSION);
    expect(config.revision).toBe(6_017_002_002);
    expect(config.validDays).toBe(180);
    expect(config.smokeDigestsDir).toBe('smoke-digests');
    expect(config.signingKeyBase64).toBe(key.privateKeyPkcs8Base64);

    const olderVersionLaterAttempt = resolvePublishManifestConfig(
      { ...baseEnv, RELEASE_TAG: 'v6.17.2', GITHUB_RUN_ATTEMPT: '99' },
      '6.17.2',
    );
    const newerVersionFirstAttempt = resolvePublishManifestConfig(
      { ...baseEnv, RELEASE_TAG: 'v6.17.3', GITHUB_RUN_ATTEMPT: '1' },
      '6.17.3',
    );
    expect(newerVersionFirstAttempt.revision).toBeGreaterThan(olderVersionLaterAttempt.revision);
  });
});
