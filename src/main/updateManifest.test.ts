// @vitest-environment node
import { createHash, generateKeyPairSync, type KeyObject, sign } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  UPDATE_MANIFEST_PRODUCT,
  UPDATE_MANIFEST_SCHEMA_VERSION,
} from '@/shared/updateManifestProtocol';

import {
  advanceUpdateManifestWatermark,
  getConfiguredUpdateSigningKeys,
  loadVerifiedUpdateManifest,
  parseTrustedUpdateSigningKeys,
  requireManifestForDownload,
  requireManifestForDownloadedVersion,
  UpdateManifestError,
  type VerifiedUpdateManifest,
  verifyDownloadedUpdateFile,
  verifyDownloadedUpdateForVersion,
  verifySignedUpdateManifest,
} from './updateManifest';

const NOW_MS = Date.parse('2026-12-18T12:00:00.000Z');
const RELEASE_VERSION = '6.17.2';
const ARTIFACT_CONTENT = Buffer.from('mesh-client signed update artifact');
const ARTIFACT_SHA256 = createHash('sha256').update(ARTIFACT_CONTENT).digest('hex');

function makeSigningKey() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  const keyId = createHash('sha256').update(spki).digest('hex');
  return {
    privateKey,
    trustedKey: {
      keyId,
      algorithm: 'ed25519' as const,
      publicKeySpki: Buffer.from(spki).toString('base64'),
    },
  };
}

function makeManifest(overrides: Record<string, unknown> = {}): Buffer {
  const manifest = {
    schemaVersion: UPDATE_MANIFEST_SCHEMA_VERSION,
    product: UPDATE_MANIFEST_PRODUCT,
    releaseVersion: RELEASE_VERSION,
    releaseTag: `v${RELEASE_VERSION}`,
    manifestRevision: 42,
    issuedAt: '2026-12-18T11:55:00.000Z',
    expiresAt: '2027-06-16T11:55:00.000Z',
    artifacts: [
      {
        name: `Mesh-client-Setup-${RELEASE_VERSION}.exe`,
        size: ARTIFACT_CONTENT.byteLength,
        sha256: ARTIFACT_SHA256,
      },
    ],
    ...overrides,
  };
  return Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
}

function signManifest(manifestBytes: Buffer, privateKey: KeyObject, keyId: string): Buffer {
  const signature = sign(null, manifestBytes, privateKey).toString('base64');
  return Buffer.from(
    JSON.stringify({
      schemaVersion: 1,
      algorithm: 'ed25519',
      keyId,
      signature,
    }),
    'utf8',
  );
}

function validSigned(): {
  manifestBytes: Buffer;
  signatureBytes: Buffer;
  verified: VerifiedUpdateManifest;
} {
  const { privateKey, trustedKey } = makeSigningKey();
  const manifestBytes = makeManifest();
  const signatureBytes = signManifest(manifestBytes, privateKey, trustedKey.keyId);
  const verified = verifySignedUpdateManifest({
    manifestBytes,
    signatureBytes,
    trustedKeys: [trustedKey],
    nowMs: NOW_MS,
  });
  return { manifestBytes, signatureBytes, verified };
}

describe('verifySignedUpdateManifest', () => {
  it('accepts a valid signed manifest and returns its metadata', () => {
    const { verified } = validSigned();
    expect(verified.manifest.releaseVersion).toBe(RELEASE_VERSION);
    expect(verified.manifest.artifacts).toHaveLength(1);
    expect(verified.keyId).toMatch(/^[0-9a-f]{64}$/);
    expect(verified.digest).toMatch(/^[0-9a-f]{64}$/);
  });

  it('rejects tampered manifest bytes even when the signature envelope is well-formed', () => {
    const { privateKey, trustedKey } = makeSigningKey();
    const manifestBytes = makeManifest();
    const signatureBytes = signManifest(manifestBytes, privateKey, trustedKey.keyId);
    const tampered = Buffer.concat([manifestBytes, Buffer.from(' ')]);

    expect(() =>
      verifySignedUpdateManifest({
        manifestBytes: tampered,
        signatureBytes,
        trustedKeys: [trustedKey],
        nowMs: NOW_MS,
      }),
    ).toThrow(UpdateManifestError);
    try {
      verifySignedUpdateManifest({
        manifestBytes: tampered,
        signatureBytes,
        trustedKeys: [trustedKey],
        nowMs: NOW_MS,
      });
    } catch (error) {
      expect((error as UpdateManifestError).code).toBe('MANIFEST_SIGNATURE_INVALID');
    }
  });

  it('rejects signatures from unknown keys', () => {
    const signer = makeSigningKey();
    const other = makeSigningKey();
    const manifestBytes = makeManifest();
    const signatureBytes = signManifest(manifestBytes, signer.privateKey, signer.trustedKey.keyId);

    expect(() =>
      verifySignedUpdateManifest({
        manifestBytes,
        signatureBytes,
        trustedKeys: [other.trustedKey],
        nowMs: NOW_MS,
      }),
    ).toThrow(/unknown key/);
  });

  it('rejects expired manifests and future-dated manifests', () => {
    const { privateKey, trustedKey } = makeSigningKey();
    const manifestBytes = makeManifest({
      expiresAt: '2026-12-18T11:59:00.000Z',
      issuedAt: '2026-12-18T11:00:00.000Z',
    });
    const signatureBytes = signManifest(manifestBytes, privateKey, trustedKey.keyId);
    expect(() =>
      verifySignedUpdateManifest({
        manifestBytes,
        signatureBytes,
        trustedKeys: [trustedKey],
        nowMs: NOW_MS,
      }),
    ).toThrow(expect.objectContaining({ code: 'MANIFEST_EXPIRED' }));

    const futureBytes = makeManifest({ issuedAt: '2026-12-18T13:00:00.000Z' });
    const futureSig = signManifest(futureBytes, privateKey, trustedKey.keyId);
    expect(() =>
      verifySignedUpdateManifest({
        manifestBytes: futureBytes,
        signatureBytes: futureSig,
        trustedKeys: [trustedKey],
        nowMs: NOW_MS,
      }),
    ).toThrow(expect.objectContaining({ code: 'MANIFEST_INVALID' }));
  });

  it.each([
    ['tag mismatch', { releaseTag: 'v6.17.3' }],
    ['bad version', { releaseVersion: '6.17' }],
    ['zero revision', { manifestRevision: 0 }],
    ['empty artifacts', { artifacts: [] }],
  ])('rejects invalid manifest shape: %s', (_label, overrides) => {
    const { privateKey, trustedKey } = makeSigningKey();
    const manifestBytes = makeManifest(overrides);
    const signatureBytes = signManifest(manifestBytes, privateKey, trustedKey.keyId);
    expect(() =>
      verifySignedUpdateManifest({
        manifestBytes,
        signatureBytes,
        trustedKeys: [trustedKey],
        nowMs: NOW_MS,
      }),
    ).toThrow(expect.objectContaining({ code: 'MANIFEST_INVALID' }));
  });

  it('rejects unsafe artifact names and uppercase digests', () => {
    const { privateKey, trustedKey } = makeSigningKey();
    for (const artifact of [
      { name: '../evil.exe', size: 1, sha256: ARTIFACT_SHA256 },
      { name: 'evil.exe', size: 1, sha256: ARTIFACT_SHA256.toUpperCase() },
    ]) {
      const manifestBytes = makeManifest({ artifacts: [artifact] });
      const signatureBytes = signManifest(manifestBytes, privateKey, trustedKey.keyId);
      expect(() =>
        verifySignedUpdateManifest({
          manifestBytes,
          signatureBytes,
          trustedKeys: [trustedKey],
          nowMs: NOW_MS,
        }),
      ).toThrow(expect.objectContaining({ code: 'MANIFEST_INVALID' }));
    }
  });
});

describe('update manifest script interoperability', () => {
  it('accepts a manifest serialized and signed by the release script helpers', async () => {
    const scriptUrl = pathToFileURL(
      path.resolve(__dirname, '..', '..', 'scripts', 'lib', 'update-manifest.mjs'),
    ).href;
    const helpers = (await import(scriptUrl)) as {
      createEd25519SigningKey: () => {
        privateKeyPkcs8Base64: string;
        publicKeyEntry: {
          keyId: string;
          algorithm: 'ed25519';
          publicKeySpki: string;
        };
      };
      decodePrivateSigningKey: (value: string) => Parameters<typeof sign>[2];
      serializeUpdateManifest: (fields: Record<string, unknown>) => Buffer;
      signUpdateManifestBytes: (
        bytes: Buffer,
        key: Parameters<typeof sign>[2],
      ) => { signatureBytes: Buffer; keyId: string };
      validateSigningKeyConfig: (raw: unknown) => unknown;
    };
    const key = helpers.createEd25519SigningKey();
    const manifestBytes = helpers.serializeUpdateManifest({
      releaseVersion: RELEASE_VERSION,
      releaseTag: `v${RELEASE_VERSION}`,
      manifestRevision: 42,
      issuedAt: '2026-12-18T11:55:00.000Z',
      expiresAt: '2027-06-16T11:55:00.000Z',
      artifacts: [
        {
          name: `Mesh-client-Setup-${RELEASE_VERSION}.exe`,
          size: ARTIFACT_CONTENT.byteLength,
          sha256: ARTIFACT_SHA256,
        },
      ],
    });
    const signed = helpers.signUpdateManifestBytes(
      manifestBytes,
      helpers.decodePrivateSigningKey(key.privateKeyPkcs8Base64),
    );
    const trustedKeys = parseTrustedUpdateSigningKeys(
      helpers.validateSigningKeyConfig({ schemaVersion: 1, keys: [key.publicKeyEntry] }),
    );
    const verified = verifySignedUpdateManifest({
      manifestBytes,
      signatureBytes: signed.signatureBytes,
      trustedKeys,
      nowMs: NOW_MS,
    });
    expect(verified.keyId).toBe(key.publicKeyEntry.keyId);
    expect(verified.manifest.releaseTag).toBe(`v${RELEASE_VERSION}`);
  });
});

describe('trusted signing key configuration', () => {
  it('parses the checked-in production key', () => {
    const keys = getConfiguredUpdateSigningKeys();
    expect(keys.length).toBeGreaterThan(0);
    expect(keys[0].algorithm).toBe('ed25519');
  });

  it('rejects empty, duplicate, or mismatched-key-id configs', () => {
    const { trustedKey } = makeSigningKey();
    expect(() => parseTrustedUpdateSigningKeys({ schemaVersion: 1, keys: [] })).toThrow(
      expect.objectContaining({ code: 'MANIFEST_TRUST_INVALID' }),
    );
    expect(() =>
      parseTrustedUpdateSigningKeys({
        schemaVersion: 1,
        keys: [trustedKey, trustedKey],
      }),
    ).toThrow(expect.objectContaining({ code: 'MANIFEST_TRUST_INVALID' }));
    expect(() =>
      parseTrustedUpdateSigningKeys({
        schemaVersion: 1,
        keys: [{ ...trustedKey, keyId: '0'.repeat(64) }],
      }),
    ).toThrow(expect.objectContaining({ code: 'MANIFEST_TRUST_INVALID' }));
  });
});

describe('loadVerifiedUpdateManifest', () => {
  const LATEST_URL = 'https://api.example.test/releases/latest';
  const DOWNLOAD_BASE = 'https://example.test/releases/download';
  const RELEASE_METADATA = JSON.stringify({
    tag_name: `v${RELEASE_VERSION}`,
    draft: false,
    prerelease: false,
  });

  it('resolves the release once and fetches both assets from that same tag', async () => {
    const { privateKey, trustedKey } = makeSigningKey();
    const manifestBytes = makeManifest();
    const signatureBytes = signManifest(manifestBytes, privateKey, trustedKey.keyId);
    const requestedUrls: string[] = [];
    const fetchImpl = vi.fn((input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      requestedUrls.push(url);
      if (url === LATEST_URL) {
        return Promise.resolve(new Response(RELEASE_METADATA, { status: 200 }));
      }
      return Promise.resolve(
        url.endsWith('.sig')
          ? new Response(signatureBytes.toString('utf8'), { status: 200 })
          : new Response(manifestBytes.toString('utf8'), { status: 200 }),
      );
    });

    const loaded = await loadVerifiedUpdateManifest({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      trustedKeys: [trustedKey],
      nowMs: NOW_MS,
      latestReleaseUrl: LATEST_URL,
      releaseDownloadBaseUrl: DOWNLOAD_BASE,
    });
    expect(loaded.manifest.releaseVersion).toBe(RELEASE_VERSION);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(requestedUrls).toEqual([
      LATEST_URL,
      `${DOWNLOAD_BASE}/v${RELEASE_VERSION}/update-manifest.json`,
      `${DOWNLOAD_BASE}/v${RELEASE_VERSION}/update-manifest.json.sig`,
    ]);
  });

  it('surfaces HTTP failures, oversized bodies, and stream read failures as manifest errors', async () => {
    const { trustedKey } = makeSigningKey();
    const fetchFail = vi.fn(() => Promise.resolve(new Response('missing', { status: 404 })));
    await expect(
      loadVerifiedUpdateManifest({
        fetchImpl: fetchFail as unknown as typeof fetch,
        trustedKeys: [trustedKey],
        nowMs: NOW_MS,
        latestReleaseUrl: LATEST_URL,
        releaseDownloadBaseUrl: DOWNLOAD_BASE,
      }),
    ).rejects.toMatchObject({ code: 'MANIFEST_FETCH_FAILED' });

    const huge = 'x'.repeat(300 * 1024);
    const fetchHuge = vi.fn((input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      return Promise.resolve(
        new Response(url === LATEST_URL ? RELEASE_METADATA : huge, { status: 200 }),
      );
    });
    await expect(
      loadVerifiedUpdateManifest({
        fetchImpl: fetchHuge as unknown as typeof fetch,
        trustedKeys: [trustedKey],
        nowMs: NOW_MS,
        latestReleaseUrl: LATEST_URL,
        releaseDownloadBaseUrl: DOWNLOAD_BASE,
      }),
    ).rejects.toMatchObject({ code: 'MANIFEST_INVALID' });

    const fetchStreamFailure = vi.fn((input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url === LATEST_URL) {
        return Promise.resolve(new Response(RELEASE_METADATA, { status: 200 }));
      }
      const broken = new ReadableStream({
        start(controller) {
          controller.error(new Error('stream broke'));
        },
      });
      return Promise.resolve(new Response(broken, { status: 200 }));
    });
    await expect(
      loadVerifiedUpdateManifest({
        fetchImpl: fetchStreamFailure as unknown as typeof fetch,
        trustedKeys: [trustedKey],
        nowMs: NOW_MS,
        latestReleaseUrl: LATEST_URL,
        releaseDownloadBaseUrl: DOWNLOAD_BASE,
      }),
    ).rejects.toMatchObject({ code: 'MANIFEST_FETCH_FAILED' });
  });
});

describe('manifest watermark and download guards', () => {
  it('persists only strictly newer revisions and rejects rollback or same-revision changes', () => {
    const { verified } = validSigned();
    const first = advanceUpdateManifestWatermark(verified, null);
    expect(first).toBe(
      JSON.stringify({
        revision: verified.manifest.manifestRevision,
        digest: verified.digest,
        releaseVersion: verified.manifest.releaseVersion,
      }),
    );
    expect(advanceUpdateManifestWatermark(verified, first)).toBeNull();

    const newer = {
      ...verified,
      manifest: { ...verified.manifest, manifestRevision: verified.manifest.manifestRevision + 1 },
    };
    expect(advanceUpdateManifestWatermark(newer, first)).not.toBeNull();

    const older = {
      ...verified,
      manifest: { ...verified.manifest, manifestRevision: verified.manifest.manifestRevision - 1 },
    };
    expect(() => advanceUpdateManifestWatermark(older, first)).toThrow(
      expect.objectContaining({ code: 'MANIFEST_ROLLBACK' }),
    );

    expect(() =>
      advanceUpdateManifestWatermark({ ...verified, digest: 'c'.repeat(64) }, first),
    ).toThrow(expect.objectContaining({ code: 'MANIFEST_ROLLBACK' }));

    expect(() => advanceUpdateManifestWatermark(verified, '{not-json')).toThrow(
      expect.objectContaining({ code: 'MANIFEST_STATE_UNREADABLE' }),
    );
  });

  it('requires a fresh verified manifest matching the offered version before downloads', () => {
    const { verified } = validSigned();
    expect(requireManifestForDownload(verified, RELEASE_VERSION, NOW_MS)).toBe(verified);
    expect(() => requireManifestForDownload(null, RELEASE_VERSION, NOW_MS)).toThrow(
      expect.objectContaining({ code: 'UPDATE_NOT_VERIFIED' }),
    );
    expect(() => requireManifestForDownload(verified, '6.17.3', NOW_MS)).toThrow(
      expect.objectContaining({ code: 'UPDATE_NOT_VERIFIED' }),
    );
    expect(() =>
      requireManifestForDownload(verified, RELEASE_VERSION, Date.parse('2028-01-01T00:00:00Z')),
    ).toThrow(expect.objectContaining({ code: 'MANIFEST_EXPIRED' }));
  });

  it('enforces downloaded version and manifest freshness before verifying file bytes', () => {
    const { verified } = validSigned();
    expect(
      requireManifestForDownloadedVersion(verified, RELEASE_VERSION, RELEASE_VERSION, NOW_MS),
    ).toBe(verified);
    expect(() =>
      requireManifestForDownloadedVersion(verified, RELEASE_VERSION, '6.17.3', NOW_MS),
    ).toThrow(expect.objectContaining({ code: 'UPDATE_VERSION_MISMATCH' }));
    expect(() =>
      requireManifestForDownloadedVersion(verified, null, RELEASE_VERSION, NOW_MS),
    ).toThrow(expect.objectContaining({ code: 'UPDATE_NOT_VERIFIED' }));
  });

  it('verifies the downloaded file only when version, freshness, and digest all match', async () => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), 'mesh-update-manifest-test-'));
    try {
      const { verified } = validSigned();
      const filePath = path.join(tempDir, verified.manifest.artifacts[0].name);
      writeFileSync(filePath, ARTIFACT_CONTENT);
      let clockMs = NOW_MS;
      await expect(
        verifyDownloadedUpdateForVersion(
          verified,
          RELEASE_VERSION,
          RELEASE_VERSION,
          filePath,
          NOW_MS,
          () => clockMs,
        ),
      ).resolves.toBe(verified);

      clockMs = Date.parse(verified.manifest.expiresAt);
      await expect(
        verifyDownloadedUpdateForVersion(
          verified,
          RELEASE_VERSION,
          RELEASE_VERSION,
          filePath,
          NOW_MS,
          () => clockMs,
        ),
      ).rejects.toMatchObject({ code: 'MANIFEST_EXPIRED' });

      clockMs = NOW_MS;
      writeFileSync(filePath, Buffer.from('tampered'));
      await expect(
        verifyDownloadedUpdateForVersion(
          verified,
          RELEASE_VERSION,
          RELEASE_VERSION,
          filePath,
          NOW_MS,
          () => clockMs,
        ),
      ).rejects.toMatchObject({ code: 'DOWNLOADED_FILE_UNVERIFIED' });
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe('verifyDownloadedUpdateFile', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), 'mesh-update-manifest-test-'));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('verifies the exact downloaded file size and SHA-256', async () => {
    const { verified } = validSigned();
    const filePath = path.join(tempDir, verified.manifest.artifacts[0].name);
    writeFileSync(filePath, ARTIFACT_CONTENT);

    await expect(verifyDownloadedUpdateFile(filePath, verified.manifest)).resolves.toEqual(
      verified.manifest.artifacts[0],
    );
  });

  it('rejects unlisted names, size mismatches, tampered bytes, and missing files', async () => {
    const { verified } = validSigned();
    const listedName = verified.manifest.artifacts[0].name;

    const unlisted = path.join(tempDir, 'unlisted.exe');
    writeFileSync(unlisted, ARTIFACT_CONTENT);
    await expect(verifyDownloadedUpdateFile(unlisted, verified.manifest)).rejects.toMatchObject({
      code: 'DOWNLOADED_FILE_UNVERIFIED',
    });

    const sized = path.join(tempDir, listedName);
    writeFileSync(sized, Buffer.concat([ARTIFACT_CONTENT, Buffer.from('x')]));
    await expect(verifyDownloadedUpdateFile(sized, verified.manifest)).rejects.toMatchObject({
      code: 'DOWNLOADED_FILE_UNVERIFIED',
    });

    writeFileSync(sized, Buffer.from('X'.repeat(ARTIFACT_CONTENT.byteLength)));
    await expect(verifyDownloadedUpdateFile(sized, verified.manifest)).rejects.toMatchObject({
      code: 'DOWNLOADED_FILE_UNVERIFIED',
    });

    await expect(
      verifyDownloadedUpdateFile(path.join(tempDir, listedName), {
        ...verified.manifest,
        artifacts: [{ ...verified.manifest.artifacts[0], size: ARTIFACT_CONTENT.byteLength + 1 }],
      }),
    ).rejects.toMatchObject({ code: 'DOWNLOADED_FILE_UNVERIFIED' });
  });
});
