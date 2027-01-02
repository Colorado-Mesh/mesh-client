/**
 * Pure helpers for building, signing, and verifying signed update manifests.
 * The Electron client verifier lives in src/main/updateManifest.ts; keep the
 * manifest schema and key-id derivation aligned between the two.
 */
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  verify,
} from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const UPDATE_MANIFEST_SCHEMA_VERSION = 1;
const UPDATE_MANIFEST_PRODUCT = 'mesh-client';
const UPDATE_MANIFEST_SIGNATURE_SCHEMA_VERSION = 1;
export const UPDATE_MANIFEST_FILE_NAME = 'update-manifest.json';
export const UPDATE_MANIFEST_SIGNATURE_FILE_NAME = 'update-manifest.json.sig';
export const UPDATE_MANIFEST_DEFAULT_VALID_DAYS = 180;
const UPDATE_MANIFEST_SIGNING_KEYS_PATH = path.join(
  ROOT,
  'src',
  'main',
  'update-signing-keys.json',
);

const MAX_MANIFEST_ARTIFACTS = 128;
const MAX_ARTIFACT_NAME_LENGTH = 255;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const BASE64_CHARS_RE = /^[A-Za-z0-9+/]+={0,2}$/;
function hasUnsafeFilenameChar(value) {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f || code === 0x2f || code === 0x5c) return true;
  }
  return false;
}
const UPDATE_ARTIFACT_EXTENSIONS = ['.exe', '.dmg', '.zip', '.AppImage', '.deb', '.rpm'];

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function spkiDerFromKey(key) {
  return key.export({ type: 'spki', format: 'der' });
}

function keyIdFromSpkiDer(der) {
  return sha256Hex(der);
}

function isCanonicalBase64(encodedSpki) {
  return (
    typeof encodedSpki === 'string' &&
    encodedSpki.length > 0 &&
    encodedSpki.length % 4 === 0 &&
    BASE64_CHARS_RE.test(encodedSpki) &&
    Buffer.from(encodedSpki, 'base64').toString('base64') === encodedSpki
  );
}

function decodeEd25519PublicKey(encodedSpki) {
  if (!isCanonicalBase64(encodedSpki)) {
    throw new Error('Trusted update signing key is not valid base64');
  }
  const key = createPublicKey({
    key: Buffer.from(encodedSpki, 'base64'),
    format: 'der',
    type: 'spki',
  });
  if (key.asymmetricKeyType !== 'ed25519') {
    throw new Error('Trusted update signing key must be Ed25519');
  }
  return key;
}

export function validateSigningKeyConfig(raw) {
  if (
    !isRecord(raw) ||
    raw.schemaVersion !== 1 ||
    !Array.isArray(raw.keys) ||
    raw.keys.length === 0
  ) {
    throw new Error('Update signing key config must have schemaVersion 1 and at least one key');
  }
  const seen = new Set();
  const keys = [];
  for (const entry of raw.keys) {
    if (
      !isRecord(entry) ||
      typeof entry.keyId !== 'string' ||
      !SHA256_HEX_RE.test(entry.keyId) ||
      entry.algorithm !== 'ed25519' ||
      typeof entry.publicKeySpki !== 'string'
    ) {
      throw new Error('Update signing key config contains an invalid key entry');
    }
    if (seen.has(entry.keyId)) {
      throw new Error('Update signing key config contains a duplicate key id');
    }
    const key = decodeEd25519PublicKey(entry.publicKeySpki);
    if (keyIdFromSpkiDer(spkiDerFromKey(key)) !== entry.keyId) {
      throw new Error('Update signing key config key id does not match the public key');
    }
    seen.add(entry.keyId);
    keys.push({ keyId: entry.keyId, algorithm: 'ed25519', publicKeySpki: entry.publicKeySpki });
  }
  return { schemaVersion: 1, keys };
}

export function readSigningKeyConfig(filePath = UPDATE_MANIFEST_SIGNING_KEYS_PATH) {
  return validateSigningKeyConfig(JSON.parse(readFileSync(filePath, 'utf8')));
}

export function createEd25519SigningKey() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const spki = spkiDerFromKey(publicKey);
  const privateKeyPkcs8Base64 = Buffer.from(
    privateKey.export({ type: 'pkcs8', format: 'der' }),
  ).toString('base64');
  return {
    privateKeyPkcs8Base64,
    publicKeyEntry: {
      keyId: keyIdFromSpkiDer(spki),
      algorithm: 'ed25519',
      publicKeySpki: Buffer.from(spki).toString('base64'),
    },
  };
}

export function decodePrivateSigningKey(privateKeyPkcs8Base64) {
  if (typeof privateKeyPkcs8Base64 !== 'string') {
    throw new Error('Signing key secret is missing');
  }
  const encoded = privateKeyPkcs8Base64.trim();
  if (!isCanonicalBase64(encoded)) {
    throw new Error('Signing key secret must be base64 PKCS8 DER');
  }
  const key = createPrivateKey({
    key: Buffer.from(encoded, 'base64'),
    format: 'der',
    type: 'pkcs8',
  });
  if (key.asymmetricKeyType !== 'ed25519') {
    throw new Error('Signing key secret must be an Ed25519 key');
  }
  return key;
}

export function publicKeyEntryForPrivateKey(privateKey) {
  const publicKey = createPublicKey(privateKey);
  const spki = spkiDerFromKey(publicKey);
  return {
    keyId: keyIdFromSpkiDer(spki),
    algorithm: 'ed25519',
    publicKeySpki: Buffer.from(spki).toString('base64'),
  };
}

function assertSafeArtifactName(name) {
  if (
    typeof name !== 'string' ||
    name.length === 0 ||
    name.length > MAX_ARTIFACT_NAME_LENGTH ||
    name === '.' ||
    name === '..' ||
    hasUnsafeFilenameChar(name) ||
    path.basename(name) !== name
  ) {
    throw new Error(`Unsafe update artifact name: ${JSON.stringify(name)}`);
  }
  return name;
}

export function isUpdateArtifactFileName(name) {
  if (
    typeof name !== 'string' ||
    name.length === 0 ||
    name.length > MAX_ARTIFACT_NAME_LENGTH ||
    name === '.' ||
    name === '..' ||
    hasUnsafeFilenameChar(name) ||
    path.basename(name) !== name
  ) {
    return false;
  }
  if (!UPDATE_ARTIFACT_EXTENSIONS.some((ext) => name.endsWith(ext))) return false;
  if (name.endsWith('.zip') && !name.endsWith('-mac.zip')) return false;
  return true;
}

/**
 * Portable Linux and Windows zip archives (`Mesh-client-{version}-{linux|win}-{arch}.zip`).
 * These ship on GitHub Releases with provenance and signed-manifest digests, but electron-updater
 * does not install them; the Windows zip-copy manual path verifies them before handing over the zip.
 * Linux manual updates open the release page without an in-app verified download.
 * Test builds may stamp `-run{N}` before `.zip`.
 * @param {string} name
 * @returns {boolean}
 */
export function isPortableZipFileName(name) {
  if (
    typeof name !== 'string' ||
    name.length === 0 ||
    name.length > MAX_ARTIFACT_NAME_LENGTH ||
    name === '.' ||
    name === '..' ||
    hasUnsafeFilenameChar(name) ||
    path.basename(name) !== name
  ) {
    return false;
  }
  const lower = name.toLowerCase();
  if (!lower.endsWith('.zip')) return false;
  const withoutRun = lower.replace(/-run\d+(?=-arm64\.zip$|\.zip$)/, '');
  return /-(?:linux|win)-(?:x64|arm64)\.zip$/.test(withoutRun);
}

/**
 * Installers hashed by packaging-smoke and attested on the release.
 * Includes signed-update artifacts plus portable zips.
 * @param {string} name
 * @returns {boolean}
 */
export function isAttestedReleaseArtifactFileName(name) {
  return isUpdateArtifactFileName(name) || isPortableZipFileName(name);
}

/**
 * Pick the final Electron installer assets that belong in the signed manifest.
 * Blockmaps, latest*.yml metadata, Flatpak bundles, attestations, and drafts
 * helper files are deliberately excluded.
 */
export function selectUpdateArtifactAssets(assets, releaseVersion) {
  if (typeof releaseVersion !== 'string' || !SEMVER_RE.test(releaseVersion)) {
    throw new Error(`Invalid release version: ${JSON.stringify(releaseVersion)}`);
  }
  if (!Array.isArray(assets)) {
    throw new Error('Release assets must be an array');
  }
  const selected = [];
  for (const asset of assets) {
    if (!isRecord(asset) || typeof asset.name !== 'string') continue;
    const name = assertSafeArtifactName(asset.name);
    if (!isUpdateArtifactFileName(name)) continue;
    if (!name.includes(releaseVersion)) {
      throw new Error(`Release artifact ${name} does not match version ${releaseVersion}`);
    }
    if (
      typeof asset.size !== 'number' ||
      !Number.isSafeInteger(asset.size) ||
      asset.size <= 0 ||
      selected.some((entry) => entry.name === name)
    ) {
      throw new Error(`Release artifact ${name} has an invalid or duplicate size/name`);
    }
    selected.push({ name, size: asset.size });
  }
  selected.sort((a, b) => a.name.localeCompare(b.name));
  if (selected.length > MAX_MANIFEST_ARTIFACTS) {
    throw new Error(`Release has too many update artifacts (${selected.length})`);
  }
  const has = (suffix) => selected.some((entry) => entry.name.endsWith(suffix));
  const missing = [];
  for (const suffix of ['.exe', '.dmg', '.AppImage', '.deb', '.rpm']) {
    if (!has(suffix)) missing.push(suffix);
  }
  if (!selected.some((entry) => entry.name.endsWith('-mac.zip'))) missing.push('-mac.zip');
  if (missing.length > 0) {
    throw new Error(`Release is missing update artifact type(s): ${missing.join(', ')}`);
  }
  return selected;
}

/**
 * Pick every user-downloadable asset covered by the signed manifest: updater
 * installers plus portable Linux/Windows zips. Portable zips are not used by
 * electron-updater, but manual-download paths verify them against this list.
 */
export function selectSignedReleaseAssets(assets, releaseVersion) {
  const updateArtifacts = selectUpdateArtifactAssets(assets, releaseVersion);
  if (!Array.isArray(assets)) {
    throw new Error('Release assets must be an array');
  }
  const selected = [...updateArtifacts];
  const seen = new Set(selected.map((entry) => entry.name));
  for (const asset of assets) {
    if (!isRecord(asset) || typeof asset.name !== 'string') continue;
    const name = assertSafeArtifactName(asset.name);
    if (!isPortableZipFileName(name)) continue;
    if (!name.includes(releaseVersion)) {
      throw new Error(`Release artifact ${name} does not match version ${releaseVersion}`);
    }
    if (
      typeof asset.size !== 'number' ||
      !Number.isSafeInteger(asset.size) ||
      asset.size <= 0 ||
      seen.has(name)
    ) {
      throw new Error(`Release artifact ${name} has an invalid or duplicate size/name`);
    }
    seen.add(name);
    selected.push({ name, size: asset.size });
  }
  if (!selected.some((entry) => isPortableZipFileName(entry.name))) {
    throw new Error('Release is missing portable zip artifact(s)');
  }
  selected.sort((a, b) => a.name.localeCompare(b.name));
  if (selected.length > MAX_MANIFEST_ARTIFACTS) {
    throw new Error(`Release has too many signed artifacts (${selected.length})`);
  }
  return selected;
}

export function serializeUpdateManifest(fields) {
  const artifacts = [...fields.artifacts].sort((a, b) => a.name.localeCompare(b.name));
  if (
    artifacts.length === 0 ||
    artifacts.length > MAX_MANIFEST_ARTIFACTS ||
    artifacts.some(
      (entry) =>
        !isRecord(entry) ||
        typeof entry.name !== 'string' ||
        typeof entry.size !== 'number' ||
        !Number.isSafeInteger(entry.size) ||
        entry.size <= 0 ||
        typeof entry.sha256 !== 'string' ||
        !SHA256_HEX_RE.test(entry.sha256),
    )
  ) {
    throw new Error('Cannot serialize update manifest: invalid artifact entries');
  }
  const manifest = {
    schemaVersion: UPDATE_MANIFEST_SCHEMA_VERSION,
    product: UPDATE_MANIFEST_PRODUCT,
    releaseVersion: fields.releaseVersion,
    releaseTag: fields.releaseTag,
    manifestRevision: fields.manifestRevision,
    issuedAt: fields.issuedAt,
    expiresAt: fields.expiresAt,
    artifacts: artifacts.map((entry) => ({
      name: entry.name,
      size: entry.size,
      sha256: entry.sha256,
    })),
  };
  return Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
}

export function signUpdateManifestBytes(manifestBytes, privateKey) {
  const publicKeyEntry = publicKeyEntryForPrivateKey(privateKey);
  const signature = sign(null, Buffer.from(manifestBytes), privateKey);
  const signaturePayload = {
    schemaVersion: UPDATE_MANIFEST_SIGNATURE_SCHEMA_VERSION,
    algorithm: 'ed25519',
    keyId: publicKeyEntry.keyId,
    signature: signature.toString('base64'),
  };
  return {
    signatureBytes: Buffer.from(`${JSON.stringify(signaturePayload, null, 2)}\n`, 'utf8'),
    keyId: publicKeyEntry.keyId,
  };
}

export function verifyUpdateManifestSignature(manifestBytes, signatureBytes, keyConfig) {
  const config = validateSigningKeyConfig(keyConfig);
  let raw;
  try {
    raw = JSON.parse(Buffer.from(signatureBytes).toString('utf8'));
  } catch {
    throw new Error('Update manifest signature is not valid JSON');
  }
  if (
    !isRecord(raw) ||
    raw.schemaVersion !== UPDATE_MANIFEST_SIGNATURE_SCHEMA_VERSION ||
    raw.algorithm !== 'ed25519' ||
    typeof raw.keyId !== 'string' ||
    typeof raw.signature !== 'string' ||
    !isCanonicalBase64(raw.signature)
  ) {
    throw new Error('Update manifest signature envelope is invalid');
  }
  const trusted = config.keys.find((entry) => entry.keyId === raw.keyId);
  if (!trusted) throw new Error('Update manifest signature key is not trusted');
  const signature = Buffer.from(raw.signature, 'base64');
  const ok = verify(
    null,
    Buffer.from(manifestBytes),
    decodeEd25519PublicKey(trusted.publicKeySpki),
    signature,
  );
  if (!ok) throw new Error('Update manifest signature does not match');
  return { keyId: trusted.keyId, signature: raw.signature };
}
