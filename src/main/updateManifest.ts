import { createHash, createPublicKey, verify } from 'node:crypto';
import { open } from 'node:fs/promises';
import path from 'node:path';

import {
  UPDATE_MANIFEST_CLOCK_SKEW_MS,
  UPDATE_MANIFEST_FETCH_TIMEOUT_MS,
} from '@/shared/timeConstants';
import {
  isUpdateManifestError,
  type TrustedUpdateSigningKey,
  UPDATE_MANIFEST_DOWNLOAD_BASE_URL,
  UPDATE_MANIFEST_FILE_NAME,
  UPDATE_MANIFEST_MAX_BYTES,
  UPDATE_MANIFEST_PRODUCT,
  UPDATE_MANIFEST_RELEASE_API_URL,
  UPDATE_MANIFEST_RELEASE_MAX_BYTES,
  UPDATE_MANIFEST_SCHEMA_VERSION,
  UPDATE_MANIFEST_SIGNATURE_FILE_NAME,
  UPDATE_MANIFEST_SIGNATURE_MAX_BYTES,
  UPDATE_MANIFEST_SIGNATURE_SCHEMA_VERSION,
  type UpdateManifest,
  type UpdateManifestArtifact,
  UpdateManifestError,
  type UpdateManifestSignature,
} from '@/shared/updateManifestProtocol';

import configuredSigningKeys from './update-signing-keys.json';

const MAX_MANIFEST_ARTIFACTS = 128;
const MAX_ARTIFACT_NAME_LENGTH = 255;
const MAX_RAW_ARTIFACT_BYTES_PER_READ = 1024 * 1024;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const RELEASE_TAG_RE = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const BASE64_CHARS_RE = /^[A-Za-z0-9+/]+={0,2}$/;
function hasUnsafeFilenameChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f || code === 0x2f || code === 0x5c) return true;
  }
  return false;
}

export { UpdateManifestError } from '@/shared/updateManifestProtocol';

export interface VerifiedUpdateManifest {
  manifest: UpdateManifest;
  signature: UpdateManifestSignature;
  keyId: string;
  /** SHA-256 of the exact manifest bytes that were signature-verified. */
  digest: string;
}

export interface VerifiedDownloadedArtifact {
  name: string;
  size: number;
  sha256: string;
}

const STORED_WATERMARK_SHA256_RE = /^[0-9a-f]{64}$/;
const STORED_WATERMARK_SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export interface StoredUpdateManifestWatermark {
  revision: number;
  digest: string;
  releaseVersion: string;
}

function parseStoredWatermark(raw: string): StoredUpdateManifestWatermark {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch (error: unknown) {
    throw new UpdateManifestError(
      'MANIFEST_STATE_UNREADABLE',
      'Stored update verification state is corrupt',
      error,
    );
  }
  if (
    !isRecord(parsed) ||
    typeof parsed.revision !== 'number' ||
    !Number.isSafeInteger(parsed.revision) ||
    parsed.revision <= 0 ||
    typeof parsed.digest !== 'string' ||
    !STORED_WATERMARK_SHA256_RE.test(parsed.digest) ||
    typeof parsed.releaseVersion !== 'string' ||
    !STORED_WATERMARK_SEMVER_RE.test(parsed.releaseVersion)
  ) {
    throw new UpdateManifestError(
      'MANIFEST_STATE_UNREADABLE',
      'Stored update verification state is invalid',
    );
  }
  return parsed as unknown as StoredUpdateManifestWatermark;
}

/**
 * Accept a verified manifest only when its revision is monotonic. Returns the
 * serialized watermark to persist when it advanced, or null for an identical
 * same-revision manifest. Rejects lower revisions and same-revision changes.
 */
export function advanceUpdateManifestWatermark(
  verified: VerifiedUpdateManifest,
  storedRaw: string | null,
): string | null {
  const stored = storedRaw === null ? null : parseStoredWatermark(storedRaw);
  const { manifestRevision } = verified.manifest;
  if (stored) {
    if (manifestRevision < stored.revision) {
      throw new UpdateManifestError(
        'MANIFEST_ROLLBACK',
        'Offered update manifest is older than one already verified',
      );
    }
    if (manifestRevision === stored.revision) {
      if (verified.digest !== stored.digest) {
        throw new UpdateManifestError(
          'MANIFEST_ROLLBACK',
          'Offered update manifest changed without a newer revision',
        );
      }
      return null;
    }
  }
  return JSON.stringify({
    revision: manifestRevision,
    digest: verified.digest,
    releaseVersion: verified.manifest.releaseVersion,
  });
}

function assertManifestNotExpired(manifest: UpdateManifest, nowMs: number): void {
  const expiresMs = Date.parse(manifest.expiresAt);
  if (!Number.isFinite(expiresMs) || nowMs >= expiresMs) {
    throw new UpdateManifestError('MANIFEST_EXPIRED', 'Update manifest has expired');
  }
}

export function requireManifestForDownload(
  verified: VerifiedUpdateManifest | null,
  offeredVersion: string | null,
  nowMs: number,
): VerifiedUpdateManifest {
  if (!verified) {
    throw new UpdateManifestError(
      'UPDATE_NOT_VERIFIED',
      'No verified update manifest is available for this download',
    );
  }
  assertManifestNotExpired(verified.manifest, nowMs);
  if (!offeredVersion || offeredVersion !== verified.manifest.releaseVersion) {
    throw new UpdateManifestError('UPDATE_NOT_VERIFIED', 'No verified update is ready to download');
  }
  return verified;
}

export function requireManifestForDownloadedVersion(
  verified: VerifiedUpdateManifest | null,
  expectedVersion: string | null,
  downloadedVersion: string | null,
  nowMs: number,
): VerifiedUpdateManifest {
  if (!verified || !expectedVersion) {
    throw new UpdateManifestError(
      'UPDATE_NOT_VERIFIED',
      'Downloaded update has no verified release manifest',
    );
  }
  if (
    downloadedVersion !== verified.manifest.releaseVersion ||
    downloadedVersion !== expectedVersion
  ) {
    throw new UpdateManifestError(
      'UPDATE_VERSION_MISMATCH',
      'Downloaded update version does not match the signed release manifest',
    );
  }
  assertManifestNotExpired(verified.manifest, nowMs);
  return verified;
}

export async function verifyDownloadedUpdateForVersion(
  verified: VerifiedUpdateManifest | null,
  expectedVersion: string | null,
  downloadedVersion: string | null,
  filePath: string,
  nowMs: number,
  clockNowMs: () => number = Date.now,
): Promise<VerifiedUpdateManifest> {
  const manifest = requireManifestForDownloadedVersion(
    verified,
    expectedVersion,
    downloadedVersion,
    nowMs,
  );
  await verifyDownloadedUpdateFile(filePath, manifest.manifest);
  assertManifestNotExpired(manifest.manifest, clockNowMs());
  return manifest;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isCanonicalBase64(value: string): boolean {
  return (
    value.length > 0 &&
    value.length % 4 === 0 &&
    BASE64_CHARS_RE.test(value) &&
    Buffer.from(value, 'base64').toString('base64') === value
  );
}

function decodeUtf8(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch (error: unknown) {
    throw new UpdateManifestError('MANIFEST_INVALID', 'Update manifest is not valid UTF-8', error);
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch (error: unknown) {
    throw new UpdateManifestError('MANIFEST_INVALID', 'Update manifest is not valid JSON', error);
  }
}

function decodeEd25519PublicKey(encodedSpki: string): ReturnType<typeof createPublicKey> {
  if (!isCanonicalBase64(encodedSpki)) {
    throw new UpdateManifestError(
      'MANIFEST_TRUST_INVALID',
      'Trusted update signing key is not valid base64',
    );
  }
  let key: ReturnType<typeof createPublicKey>;
  try {
    key = createPublicKey({
      key: Buffer.from(encodedSpki, 'base64'),
      format: 'der',
      type: 'spki',
    });
  } catch (error: unknown) {
    throw new UpdateManifestError(
      'MANIFEST_TRUST_INVALID',
      'Trusted update signing key could not be parsed',
      error,
    );
  }
  if (key.asymmetricKeyType !== 'ed25519') {
    throw new UpdateManifestError(
      'MANIFEST_TRUST_INVALID',
      'Trusted update signing key must be Ed25519',
    );
  }
  return key;
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export function parseTrustedUpdateSigningKeys(raw: unknown): TrustedUpdateSigningKey[] {
  if (
    !isRecord(raw) ||
    raw.schemaVersion !== 1 ||
    !Array.isArray(raw.keys) ||
    raw.keys.length === 0
  ) {
    throw new UpdateManifestError(
      'MANIFEST_TRUST_INVALID',
      'Trusted update signing key configuration is missing or unsupported',
    );
  }
  const seen = new Set<string>();
  const keys: TrustedUpdateSigningKey[] = [];
  for (const value of raw.keys) {
    if (
      !isRecord(value) ||
      value.algorithm !== 'ed25519' ||
      typeof value.keyId !== 'string' ||
      !SHA256_HEX_RE.test(value.keyId) ||
      typeof value.publicKeySpki !== 'string'
    ) {
      throw new UpdateManifestError(
        'MANIFEST_TRUST_INVALID',
        'Trusted update signing key entry is invalid',
      );
    }
    if (seen.has(value.keyId)) {
      throw new UpdateManifestError(
        'MANIFEST_TRUST_INVALID',
        'Duplicate trusted update signing key id',
      );
    }
    const spki = Buffer.from(value.publicKeySpki, 'base64');
    const key = decodeEd25519PublicKey(value.publicKeySpki);
    if (key.asymmetricKeyType !== 'ed25519' || sha256Hex(spki) !== value.keyId) {
      throw new UpdateManifestError(
        'MANIFEST_TRUST_INVALID',
        'Trusted update signing key id mismatch',
      );
    }
    seen.add(value.keyId);
    keys.push({
      keyId: value.keyId,
      algorithm: 'ed25519',
      publicKeySpki: value.publicKeySpki,
    });
  }
  return keys;
}

export function getConfiguredUpdateSigningKeys(): TrustedUpdateSigningKey[] {
  return parseTrustedUpdateSigningKeys(configuredSigningKeys);
}

function validateArtifactName(name: unknown): string {
  if (
    typeof name !== 'string' ||
    name.length === 0 ||
    name.length > MAX_ARTIFACT_NAME_LENGTH ||
    name === '.' ||
    name === '..' ||
    hasUnsafeFilenameChar(name) ||
    path.basename(name) !== name
  ) {
    throw new UpdateManifestError(
      'MANIFEST_INVALID',
      'Update manifest contains an invalid artifact name',
    );
  }
  return name;
}

function parseManifestArtifacts(raw: unknown): UpdateManifestArtifact[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_MANIFEST_ARTIFACTS) {
    throw new UpdateManifestError(
      'MANIFEST_INVALID',
      'Update manifest contains an invalid artifact list',
    );
  }
  const seen = new Set<string>();
  const artifacts: UpdateManifestArtifact[] = [];
  for (const value of raw) {
    if (!isRecord(value)) {
      throw new UpdateManifestError(
        'MANIFEST_INVALID',
        'Update manifest artifact entry is invalid',
      );
    }
    const name = validateArtifactName(value.name);
    if (
      typeof value.size !== 'number' ||
      !Number.isSafeInteger(value.size) ||
      value.size <= 0 ||
      typeof value.sha256 !== 'string' ||
      !SHA256_HEX_RE.test(value.sha256)
    ) {
      throw new UpdateManifestError(
        'MANIFEST_INVALID',
        'Update manifest artifact digest or size is invalid',
      );
    }
    if (seen.has(name)) {
      throw new UpdateManifestError(
        'MANIFEST_INVALID',
        'Update manifest contains duplicate artifact names',
      );
    }
    seen.add(name);
    artifacts.push({ name, size: value.size, sha256: value.sha256 });
  }
  return artifacts;
}

function parseAndValidateManifest(bytes: Uint8Array, nowMs: number): UpdateManifest {
  const raw = parseJson(decodeUtf8(bytes));
  if (
    !isRecord(raw) ||
    raw.schemaVersion !== UPDATE_MANIFEST_SCHEMA_VERSION ||
    raw.product !== UPDATE_MANIFEST_PRODUCT ||
    typeof raw.releaseVersion !== 'string' ||
    !SEMVER_RE.test(raw.releaseVersion) ||
    typeof raw.releaseTag !== 'string' ||
    raw.releaseTag !== `v${raw.releaseVersion}` ||
    typeof raw.manifestRevision !== 'number' ||
    !Number.isSafeInteger(raw.manifestRevision) ||
    raw.manifestRevision <= 0 ||
    typeof raw.issuedAt !== 'string' ||
    typeof raw.expiresAt !== 'string'
  ) {
    throw new UpdateManifestError(
      'MANIFEST_INVALID',
      'Update manifest has an unsupported schema or release',
    );
  }
  const issuedMs = Date.parse(raw.issuedAt);
  const expiresMs = Date.parse(raw.expiresAt);
  if (
    !Number.isFinite(issuedMs) ||
    !Number.isFinite(expiresMs) ||
    expiresMs <= issuedMs ||
    issuedMs > nowMs + UPDATE_MANIFEST_CLOCK_SKEW_MS
  ) {
    throw new UpdateManifestError('MANIFEST_INVALID', 'Update manifest timestamps are invalid');
  }
  if (nowMs >= expiresMs) {
    throw new UpdateManifestError('MANIFEST_EXPIRED', 'Update manifest has expired');
  }
  return {
    schemaVersion: UPDATE_MANIFEST_SCHEMA_VERSION,
    product: UPDATE_MANIFEST_PRODUCT,
    releaseVersion: raw.releaseVersion,
    releaseTag: raw.releaseTag,
    manifestRevision: raw.manifestRevision,
    issuedAt: raw.issuedAt,
    expiresAt: raw.expiresAt,
    artifacts: parseManifestArtifacts(raw.artifacts),
  };
}

function parseSignature(rawBytes: Uint8Array): {
  signature: UpdateManifestSignature;
  signatureBytes: Buffer;
} {
  const raw = parseJson(decodeUtf8(rawBytes));
  if (
    !isRecord(raw) ||
    raw.schemaVersion !== UPDATE_MANIFEST_SIGNATURE_SCHEMA_VERSION ||
    raw.algorithm !== 'ed25519' ||
    typeof raw.keyId !== 'string' ||
    !SHA256_HEX_RE.test(raw.keyId) ||
    typeof raw.signature !== 'string' ||
    !isCanonicalBase64(raw.signature)
  ) {
    throw new UpdateManifestError(
      'MANIFEST_SIGNATURE_INVALID',
      'Update manifest signature envelope is invalid',
    );
  }
  const signatureBytes = Buffer.from(raw.signature, 'base64');
  if (signatureBytes.length !== 64) {
    throw new UpdateManifestError(
      'MANIFEST_SIGNATURE_INVALID',
      'Update manifest signature length is invalid',
    );
  }
  return {
    signature: {
      schemaVersion: UPDATE_MANIFEST_SIGNATURE_SCHEMA_VERSION,
      algorithm: 'ed25519',
      keyId: raw.keyId,
      signature: raw.signature,
    },
    signatureBytes,
  };
}

/**
 * Verify the detached signature over the exact manifest bytes, then validate
 * schema, expiry, and artifact metadata. JSON is parsed only after signature verification.
 */
export function verifySignedUpdateManifest(options: {
  manifestBytes: Uint8Array;
  signatureBytes: Uint8Array;
  trustedKeys: readonly TrustedUpdateSigningKey[];
  nowMs: number;
}): VerifiedUpdateManifest {
  if (options.trustedKeys.length === 0) {
    throw new UpdateManifestError(
      'MANIFEST_TRUST_INVALID',
      'No trusted update signing keys are configured',
    );
  }
  const { signature, signatureBytes } = parseSignature(options.signatureBytes);
  const trusted = options.trustedKeys.find((key) => key.keyId === signature.keyId);
  if (!trusted) {
    throw new UpdateManifestError(
      'MANIFEST_SIGNATURE_INVALID',
      'Update manifest was signed by an unknown key',
    );
  }
  let valid: boolean;
  try {
    valid = verify(
      null,
      Buffer.from(options.manifestBytes),
      decodeEd25519PublicKey(trusted.publicKeySpki),
      signatureBytes,
    );
  } catch (error: unknown) {
    throw new UpdateManifestError(
      'MANIFEST_SIGNATURE_INVALID',
      'Update manifest signature could not be checked',
      error,
    );
  }
  if (!valid) {
    throw new UpdateManifestError(
      'MANIFEST_SIGNATURE_INVALID',
      'Update manifest signature is invalid',
    );
  }
  return {
    manifest: parseAndValidateManifest(options.manifestBytes, options.nowMs),
    signature,
    keyId: trusted.keyId,
    digest: sha256Hex(options.manifestBytes),
  };
}

async function readBoundedResponseBody(response: Response, maxBytes: number): Promise<Uint8Array> {
  const contentLength = response.headers.get('content-length');
  if (contentLength != null) {
    const declared = Number(contentLength);
    if (Number.isFinite(declared) && declared > maxBytes) {
      try {
        await response.body?.cancel();
      } catch (error: unknown) {
        console.debug(
          '[updateManifest] response cancel failed after oversized content-length:',
          error instanceof Error ? error.name : 'unknown',
        );
      }
      throw new UpdateManifestError(
        'MANIFEST_INVALID',
        'Update verification data exceeds the size limit',
      );
    }
  }
  const body = response.body;
  if (!body) return new Uint8Array(0);
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        try {
          await reader.cancel();
        } catch (error: unknown) {
          console.debug(
            '[updateManifest] stream cancel failed after oversized body:',
            error instanceof Error ? error.name : 'unknown',
          );
        }
        throw new UpdateManifestError(
          'MANIFEST_INVALID',
          'Update verification data exceeds the size limit',
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function fetchBounded(
  fetchImpl: typeof fetch,
  url: string,
  maxBytes: number,
  label: string,
  headers: Record<string, string> = {
    Accept: 'application/json, application/octet-stream',
    'Accept-Encoding': 'identity',
  },
): Promise<Uint8Array> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      headers,
      signal: AbortSignal.timeout(UPDATE_MANIFEST_FETCH_TIMEOUT_MS),
    });
  } catch (error: unknown) {
    throw new UpdateManifestError('MANIFEST_FETCH_FAILED', `Could not download ${label}`, error);
  }
  if (!response.ok) {
    throw new UpdateManifestError(
      'MANIFEST_FETCH_FAILED',
      `${label} request failed (HTTP ${String(response.status)})`,
    );
  }
  try {
    return await readBoundedResponseBody(response, maxBytes);
  } catch (error: unknown) {
    if (isUpdateManifestError(error)) throw error;
    throw new UpdateManifestError('MANIFEST_FETCH_FAILED', `Could not read ${label}`, error);
  }
}

async function resolveLatestReleaseTag(
  fetchImpl: typeof fetch,
  latestReleaseUrl: string,
): Promise<string> {
  const metadataBytes = await fetchBounded(
    fetchImpl,
    latestReleaseUrl,
    UPDATE_MANIFEST_RELEASE_MAX_BYTES,
    'Latest release metadata',
    {
      Accept: 'application/vnd.github+json',
      'Accept-Encoding': 'identity',
      'User-Agent': 'mesh-client',
    },
  );
  let parsed: unknown;
  try {
    parsed = JSON.parse(decodeUtf8(metadataBytes)) as unknown;
  } catch (error: unknown) {
    throw new UpdateManifestError(
      'MANIFEST_FETCH_FAILED',
      'Latest release metadata was invalid',
      error,
    );
  }
  if (
    !isRecord(parsed) ||
    typeof parsed.tag_name !== 'string' ||
    !RELEASE_TAG_RE.test(parsed.tag_name) ||
    parsed.draft === true ||
    parsed.prerelease === true
  ) {
    throw new UpdateManifestError('MANIFEST_FETCH_FAILED', 'Latest release metadata is invalid');
  }
  return parsed.tag_name;
}

export interface LoadVerifiedUpdateManifestOptions {
  fetchImpl?: typeof fetch;
  nowMs?: number;
  trustedKeys?: readonly TrustedUpdateSigningKey[];
  latestReleaseUrl?: string;
  releaseDownloadBaseUrl?: string;
}

/**
 * Resolve `releases/latest` once, then fetch both manifest and signature from
 * that same release tag (never two independently resolved latest URLs).
 */
export async function loadVerifiedUpdateManifest(
  options: LoadVerifiedUpdateManifestOptions = {},
): Promise<VerifiedUpdateManifest> {
  const trustedKeys = options.trustedKeys ?? getConfiguredUpdateSigningKeys();
  const fetchImpl = options.fetchImpl ?? fetch;
  const tag = await resolveLatestReleaseTag(
    fetchImpl,
    options.latestReleaseUrl ?? UPDATE_MANIFEST_RELEASE_API_URL,
  );
  const downloadBase = (
    options.releaseDownloadBaseUrl ?? UPDATE_MANIFEST_DOWNLOAD_BASE_URL
  ).replace(/\/+$/, '');
  const manifestUrl = `${downloadBase}/${encodeURIComponent(tag)}/${UPDATE_MANIFEST_FILE_NAME}`;
  const signatureUrl = `${downloadBase}/${encodeURIComponent(tag)}/${UPDATE_MANIFEST_SIGNATURE_FILE_NAME}`;
  const [manifestBytes, signatureBytes] = await Promise.all([
    fetchBounded(fetchImpl, manifestUrl, UPDATE_MANIFEST_MAX_BYTES, 'Update manifest'),
    fetchBounded(
      fetchImpl,
      signatureUrl,
      UPDATE_MANIFEST_SIGNATURE_MAX_BYTES,
      'Update manifest signature',
    ),
  ]);
  return verifySignedUpdateManifest({
    manifestBytes,
    signatureBytes,
    trustedKeys,
    nowMs: options.nowMs ?? Date.now(),
  });
}

/**
 * Check the already-downloaded update file against the signed artifact list.
 * Opens once and reads through a file handle so size and bytes cannot race a path swap.
 */
export async function verifyDownloadedUpdateFile(
  filePath: string,
  manifest: UpdateManifest,
): Promise<VerifiedDownloadedArtifact> {
  if (typeof filePath !== 'string' || filePath.length === 0) {
    throw new UpdateManifestError(
      'DOWNLOADED_FILE_UNVERIFIED',
      'Downloaded update path is missing',
    );
  }
  const baseName = path.basename(filePath);
  const artifact = manifest.artifacts.find((entry) => entry.name === baseName);
  if (!artifact) {
    throw new UpdateManifestError(
      'DOWNLOADED_FILE_UNVERIFIED',
      'Downloaded update is not listed in the signed release manifest',
    );
  }
  const hash = createHash('sha256');
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  try {
    handle = await open(filePath, 'r');
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size !== artifact.size) {
      throw new UpdateManifestError(
        'DOWNLOADED_FILE_UNVERIFIED',
        'Downloaded update size does not match the signed release manifest',
      );
    }
    const buffer = Buffer.allocUnsafe(MAX_RAW_ARTIFACT_BYTES_PER_READ);
    let total = 0;
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > artifact.size) {
        throw new UpdateManifestError(
          'DOWNLOADED_FILE_UNVERIFIED',
          'Downloaded update exceeds the signed artifact size',
        );
      }
      hash.update(buffer.subarray(0, bytesRead));
    }
    if (total !== artifact.size || hash.digest('hex') !== artifact.sha256) {
      throw new UpdateManifestError(
        'DOWNLOADED_FILE_UNVERIFIED',
        'Downloaded update digest does not match the signed release manifest',
      );
    }
    return { name: artifact.name, size: artifact.size, sha256: artifact.sha256 };
  } catch (error: unknown) {
    if (isUpdateManifestError(error)) throw error;
    throw new UpdateManifestError(
      'DOWNLOADED_FILE_UNVERIFIED',
      'Downloaded update file could not be verified',
      error,
    );
  } finally {
    if (handle) {
      try {
        await handle.close();
      } catch (error: unknown) {
        console.debug(
          '[updateManifest] downloaded update close failed:',
          error instanceof Error ? error.name : 'unknown',
        );
      }
    }
  }
}
