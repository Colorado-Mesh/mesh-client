/** Wire contract for the signed update manifest verified before in-app installs. */
export const UPDATE_MANIFEST_SCHEMA_VERSION = 1 as const;
export const UPDATE_MANIFEST_PRODUCT = 'mesh-client' as const;
export const UPDATE_MANIFEST_SIGNATURE_SCHEMA_VERSION = 1 as const;
export const UPDATE_MANIFEST_STATE_SETTING_KEY = 'updateManifestState';
export const UPDATE_MANIFEST_MAX_BYTES = 256 * 1024;
export const UPDATE_MANIFEST_SIGNATURE_MAX_BYTES = 16 * 1024;

export const UPDATE_MANIFEST_URL =
  'https://github.com/Colorado-Mesh/mesh-client/releases/latest/download/update-manifest.json';
export const UPDATE_MANIFEST_SIGNATURE_URL = `${UPDATE_MANIFEST_URL}.sig`;

export type UpdateManifestErrorCode =
  | 'MANIFEST_FETCH_FAILED'
  | 'MANIFEST_INVALID'
  | 'MANIFEST_SIGNATURE_INVALID'
  | 'MANIFEST_TRUST_INVALID'
  | 'MANIFEST_EXPIRED'
  | 'MANIFEST_ROLLBACK'
  | 'MANIFEST_STATE_UNREADABLE'
  | 'MANIFEST_STATE_PERSIST_FAILED'
  | 'UPDATE_NOT_VERIFIED'
  | 'UPDATE_VERSION_MISMATCH'
  | 'DOWNLOADED_FILE_UNVERIFIED';

const UPDATE_MANIFEST_ERROR_CODES: readonly string[] = [
  'MANIFEST_FETCH_FAILED',
  'MANIFEST_INVALID',
  'MANIFEST_SIGNATURE_INVALID',
  'MANIFEST_TRUST_INVALID',
  'MANIFEST_EXPIRED',
  'MANIFEST_ROLLBACK',
  'MANIFEST_STATE_UNREADABLE',
  'MANIFEST_STATE_PERSIST_FAILED',
  'UPDATE_NOT_VERIFIED',
  'UPDATE_VERSION_MISMATCH',
  'DOWNLOADED_FILE_UNVERIFIED',
];

export class UpdateManifestError extends Error {
  readonly code: UpdateManifestErrorCode;

  constructor(code: UpdateManifestErrorCode, message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'UpdateManifestError';
    this.code = code;
  }
}

/**
 * Duck-typed guard because the verifier runs in a sibling bundle in production,
 * where `instanceof` would compare two copies of the error class.
 */
export function isUpdateManifestError(value: unknown): value is UpdateManifestError {
  if (!(value instanceof Error) || value.name !== 'UpdateManifestError') return false;
  const code = (value as { code?: unknown }).code;
  return typeof code === 'string' && UPDATE_MANIFEST_ERROR_CODES.includes(code);
}

export interface UpdateManifestArtifact {
  name: string;
  size: number;
  sha256: string;
}

export interface UpdateManifest {
  schemaVersion: typeof UPDATE_MANIFEST_SCHEMA_VERSION;
  product: typeof UPDATE_MANIFEST_PRODUCT;
  releaseVersion: string;
  releaseTag: string;
  manifestRevision: number;
  issuedAt: string;
  expiresAt: string;
  artifacts: UpdateManifestArtifact[];
}

export interface UpdateManifestSignature {
  schemaVersion: typeof UPDATE_MANIFEST_SIGNATURE_SCHEMA_VERSION;
  algorithm: 'ed25519';
  keyId: string;
  signature: string;
}

export interface TrustedUpdateSigningKey {
  keyId: string;
  algorithm: 'ed25519';
  publicKeySpki: string;
}

export interface UpdateErrorPayload {
  message: string;
  code?: UpdateManifestErrorCode;
}
