import { errLikeToLogString } from './errLikeToLogString';
import { meshcoreIsSyntheticPlaceholderPubKeyHex } from './meshcoreUtils';
import {
  getCachedSecureSecret,
  MESHCORE_IDENTITY_SECRET_KEY,
  removeSecureSecret,
  setSecureSecret,
} from './secureSecretStorage';

/** Ed25519 / MeshCore identity public key length in bytes (32-byte raw pubkey, 64 hex chars). */
export const MESHCORE_PUBLIC_KEY_LENGTH = 32;

/** JWT `exp` offset from `iat` for {@link generateLetsMeshAuthToken} (1 hour). */
const TOKEN_EXPIRY_SECONDS = 3600;

/** localStorage key for MeshCore keys used by LetsMesh / device-signing MQTT JWT (Radio import or radio export). */
export const MESHCORE_IDENTITY_STORAGE_KEY = 'mesh-client:meshcoreIdentity';

/** Legacy ciphertext key; startup migration removes it after verified secure-store import. */
export const MESHCORE_ENC_PK_KEY = 'mesh-client:meshcoreIdentityEncPK';

/** US LetsMesh broker (WebSocket TLS on 443). */
export const LETSMESH_HOST_US = 'mqtt-us-v1.letsmesh.net';
/** EU LetsMesh broker (WebSocket TLS on 443). */
export const LETSMESH_HOST_EU = 'mqtt-eu-v1.letsmesh.net';
/** MeshMapper broker (WebSocket TLS on 443). Canonical host is `.net` (wiki / working TLS). */
export const MESHMAPPER_HOST = 'mqtt.meshmapper.net';
/**
 * Legacy MeshMapper hostname (TLS alert on `.cc` SNI). Migrated to {@link MESHMAPPER_HOST} on load.
 * Still treated as a device-signing host so mid-session JWT paths do not break before rewrite.
 */
export const MESHMAPPER_HOST_LEGACY_CC = 'mqtt.meshmapper.cc';
/** Colorado Mesh broker (WebSocket TLS on 443). */
export const COLORADO_MESH_HOST = 'mqtt.meshcore.coloradomesh.org';
/** Waev broker (WebSocket TLS on 443, JWT auth; `/mqtt` websocket path). */
export const WAEV_HOST = 'mqtt.waev.app';
/** Meshat.se MeshCore broker (WebSocket TLS on 443, JWT auth; `/mqtt` websocket path). */
export const MESHATSE_HOST = 'meshcore-mqtt.meshat.se';
/** MeshCore Canada primary broker (WebSocket TLS on 443, JWT auth; `/mqtt` websocket path). */
export const MESHCORE_CA_HOST_PRIMARY = 'mqtt1.meshcore.ca';
/** MeshCore Canada backup broker (WebSocket TLS on 443, JWT auth; `/mqtt` websocket path). */
export const MESHCORE_CA_HOST_BACKUP = 'mqtt2.meshcore.ca';
/** EastMesh AU broker (WebSocket TLS on 443, JWT auth; `/mqtt` websocket path). */
export const EASTMESH_HOST = 'mqtt2.eastmesh.au';
/** RF Lab broker (WebSocket TLS on 443, JWT auth; `/mqtt` websocket path). */
export const RFLAB_HOST = 'mqtt.rflab.io';
/** Chicagoland Mesh broker (WebSocket TLS on 443, JWT auth; `/mqtt` websocket path). */
export const CHIMESH_HOST = 'mqtt.chimesh.org';

/**
 * All device-signing MQTT brokers (WebSocket TLS on 443, JWT auth) mapped to their required
 * WebSocket path. Single source of truth for both the host allowlist ({@link isLetsMeshSettings})
 * and the expected `wsPath` ({@link deviceSigningWsPathForHost}) so the two never drift.
 */
const DEVICE_SIGNING_HOST_WS_PATHS: Record<string, '/ws' | '/mqtt'> = {
  [LETSMESH_HOST_US]: '/ws',
  [LETSMESH_HOST_EU]: '/ws',
  [MESHMAPPER_HOST]: '/ws',
  [MESHMAPPER_HOST_LEGACY_CC]: '/ws',
  [COLORADO_MESH_HOST]: '/ws',
  [WAEV_HOST]: '/mqtt',
  [MESHATSE_HOST]: '/mqtt',
  [MESHCORE_CA_HOST_PRIMARY]: '/mqtt',
  [MESHCORE_CA_HOST_BACKUP]: '/mqtt',
  [EASTMESH_HOST]: '/mqtt',
  [RFLAB_HOST]: '/mqtt',
  [CHIMESH_HOST]: '/mqtt',
};

const DEVICE_SIGNING_HOSTS = new Set(Object.keys(DEVICE_SIGNING_HOST_WS_PATHS));
let identityMutationQueue: Promise<void> = Promise.resolve();

function runIdentityMutation<T>(operation: () => Promise<T>): Promise<T> {
  const result = identityMutationQueue.then(operation, operation);
  identityMutationQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

export function isLetsMeshSettings(server: string): boolean {
  return DEVICE_SIGNING_HOSTS.has(server.trim());
}

/** Required WebSocket path for a device-signing broker host, or null when host is not device-signing. */
export function deviceSigningWsPathForHost(server: string): '/ws' | '/mqtt' | null {
  return DEVICE_SIGNING_HOST_WS_PATHS[server.trim()] ?? null;
}

/** Rewrite legacy MeshMapper `.cc` host to the canonical `.net` broker. */
export function migrateMeshmapperServerHost(server: string): string {
  return server.trim() === MESHMAPPER_HOST_LEGACY_CC ? MESHMAPPER_HOST : server;
}

/**
 * JWT `aud` for `createAuthToken`: trimmed MQTT server hostname (must match broker
 * `AUTH_EXPECTED_AUDIENCE` when set). Public LetsMesh US/EU use the regional broker host
 * (`mqtt-us-v1.letsmesh.net`, `mqtt-eu-v1.letsmesh.net`), matching common tooling such as
 * meshcoretomqtt. If an operator uses a different audience, use Custom MQTT with a manually
 * generated token.
 */
export function letsMeshJwtAudience(serverHost: string): string {
  return serverHost.trim();
}

function meshcorePubKeyBytesToHexLower(pub: Uint8Array): string {
  return Array.from(pub, (b) => (b & 0xff).toString(16).padStart(2, '0')).join('');
}

/**
 * Write full key pair to active MQTT identity cache (after restore or explicit sync).
 * Does not overwrite per-node backup archives.
 */
export async function syncMeshcoreActiveIdentityFromBackup(
  publicKey: Uint8Array,
  privateKeyBytes: Uint8Array,
): Promise<boolean> {
  return tryPersistMeshcoreIdentityFromRadioExport(publicKey, privateKeyBytes);
}

/**
 * Decode a MeshCore public key from number[] / 64-hex / base64 into 32 raw bytes.
 * Returns null when the value is missing or not a supported encoding.
 */
export function meshcorePublicKeyBytesFromUnknown(value: unknown): Uint8Array | null {
  if (value == null) return null;
  if (Array.isArray(value) || typeof value === 'string') {
    const hex = normalizePublicKeyHex(value as string | number[]);
    if (!hex) return null;
    const out = new Uint8Array(MESHCORE_PUBLIC_KEY_LENGTH);
    for (let i = 0; i < MESHCORE_PUBLIC_KEY_LENGTH; i++) {
      out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    }
    return out;
  }
  return null;
}

/**
 * After getSelfInfo, persist public key only so MQTT username (`v1_<pubkey>`) can populate before
 * exportPrivateKey completes (native BLE key export can be slow).
 *
 * Writes public metadata first. If that fails, private material is left untouched. When the
 * pubkey changed and metadata succeeds, retires stale private / legacy ciphertext; if retirement
 * fails, restores the previous public metadata (same rollback spirit as the full-pair helper).
 *
 * @returns true if storage was updated or already held this pubkey.
 */
export async function tryPersistMeshcorePublicKeyFromRadio(
  publicKey: Uint8Array | null | undefined,
): Promise<boolean> {
  if (publicKey?.length !== MESHCORE_PUBLIC_KEY_LENGTH) return false;
  const pubHex = meshcorePubKeyBytesToHexLower(publicKey);
  if (meshcoreIsSyntheticPlaceholderPubKeyHex(pubHex)) return false;

  return runIdentityMutation(async () => {
    let previousMetadata: string | null = null;
    try {
      previousMetadata = localStorage.getItem(MESHCORE_IDENTITY_STORAGE_KEY);
    } catch (e: unknown) {
      console.debug('[renderer/lib/letsMeshJwt] catch:', e);
    }
    try {
      const existing = readMeshcoreIdentity();
      const existingPub = normalizePublicKeyHex(existing?.public_key);
      const pubkeyChanged = existingPub !== null && existingPub !== pubHex;

      if (existingPub === pubHex && existing?.public_key) {
        window.dispatchEvent(new Event('meshclient:meshcoreIdentityUpdated'));
        return true;
      }

      localStorage.setItem(
        MESHCORE_IDENTITY_STORAGE_KEY,
        JSON.stringify({ public_key: Array.from(publicKey) }),
      );

      if (pubkeyChanged) {
        try {
          await removeSecureSecret(MESHCORE_IDENTITY_SECRET_KEY);
          try {
            localStorage.removeItem(MESHCORE_ENC_PK_KEY);
          } catch (legacyCleanupError) {
            console.warn(
              'mcL0859 [letsMeshJwt] legacy identity cleanup failed ' +
                errLikeToLogString(legacyCleanupError),
            );
          }
        } catch (retireError) {
          try {
            if (previousMetadata == null) localStorage.removeItem(MESHCORE_IDENTITY_STORAGE_KEY);
            else localStorage.setItem(MESHCORE_IDENTITY_STORAGE_KEY, previousMetadata);
          } catch (metadataRestoreError) {
            console.warn(
              'mcL0858 [letsMeshJwt] tryPersistMeshcorePublicKeyFromRadio failed ' +
                errLikeToLogString(metadataRestoreError),
            );
          }
          throw retireError;
        }
      }

      window.dispatchEvent(new Event('meshclient:meshcoreIdentityUpdated'));
      return true;
    } catch (err) {
      console.warn(
        'mcL0858 [letsMeshJwt] tryPersistMeshcorePublicKeyFromRadio failed ' +
          errLikeToLogString(err),
      );
      return false;
    }
  });
}

/** True when active MQTT identity cache has both public and private key material. */
export function meshcoreIdentityHasFullKeyPair(): boolean {
  return (
    meshcoreIdentityHasPrivateKey() &&
    normalizePublicKeyHex(readMeshcoreIdentity()?.public_key) !== null
  );
}

/**
 * After a MeshCore radio connects, persist identity from firmware export so LetsMesh MQTT can sign
 * JWTs without a separate JSON import (same storage shape as RadioPanel config import).
 *
 * Private key is stored by the main-process secure-secret service. When a confidential
 * OS backend is unavailable it remains session-only and is never written to localStorage.
 *
 * Both `publicKey` and `privateKeyBytes` allow `null` and `undefined` so callers can pass through
 * MeshCore export results without branching: e.g. `coerceMeshcoreExportPrivateKeyResult` returns
 * `null` on failure, while `getSelfInfo` may omit keys until the device is ready.
 *
 * @returns true if storage was updated.
 */
export async function tryPersistMeshcoreIdentityFromRadioExport(
  publicKey: Uint8Array | null | undefined,
  privateKeyBytes: Uint8Array | null | undefined,
): Promise<boolean> {
  if (publicKey?.length !== MESHCORE_PUBLIC_KEY_LENGTH) return false;
  const pubHex = meshcorePubKeyBytesToHexLower(publicKey);
  if (meshcoreIsSyntheticPlaceholderPubKeyHex(pubHex)) return false;
  const fullSkLen = MESHCORE_PUBLIC_KEY_LENGTH * 2;
  if (
    !privateKeyBytes ||
    (privateKeyBytes.length !== MESHCORE_PUBLIC_KEY_LENGTH && privateKeyBytes.length !== fullSkLen)
  ) {
    return false;
  }
  return runIdentityMutation(async () => {
    const previousSecret = getCachedSecureSecret(MESHCORE_IDENTITY_SECRET_KEY);
    try {
      const privArray = Array.from(privateKeyBytes);
      await setSecureSecret(MESHCORE_IDENTITY_SECRET_KEY, JSON.stringify(privArray));
      try {
        localStorage.setItem(
          MESHCORE_IDENTITY_STORAGE_KEY,
          JSON.stringify({ public_key: Array.from(publicKey) }),
        );
      } catch (metadataError) {
        if (previousSecret == null) await removeSecureSecret(MESHCORE_IDENTITY_SECRET_KEY);
        else await setSecureSecret(MESHCORE_IDENTITY_SECRET_KEY, previousSecret);
        throw metadataError;
      }
      try {
        localStorage.removeItem(MESHCORE_ENC_PK_KEY);
      } catch (legacyCleanupError) {
        console.warn(
          'mcL0859 [letsMeshJwt] legacy identity cleanup failed ' +
            errLikeToLogString(legacyCleanupError),
        );
      }
      window.dispatchEvent(new Event('meshclient:meshcoreIdentityUpdated'));
      return true;
    } catch (err) {
      // Still return false (no partial identity write); log for safeStorage / quota / private mode.
      console.warn(
        'mcL0860 [letsMeshJwt] tryPersistMeshcoreIdentityFromRadioExport failed ' +
          errLikeToLogString(err),
      );
      return false;
    }
  });
}

/** Returns true if the boot-hydrated secure store contains a private key. */
export function meshcoreIdentityHasPrivateKey(): boolean {
  return getCachedSecureSecret(MESHCORE_IDENTITY_SECRET_KEY) !== null;
}

/**
 * Async-compatible identity reader. Private material comes only from the boot-hydrated
 * main-process secure-secret service; localStorage contains public metadata only.
 */
export function readMeshcoreIdentityAsync(): Promise<{
  private_key?: string | number[];
  public_key?: string | number[];
} | null> {
  const base = readMeshcoreIdentity();
  if (!base) return Promise.resolve(null);
  const plaintext = getCachedSecureSecret(MESHCORE_IDENTITY_SECRET_KEY);
  if (plaintext !== null) {
    try {
      const private_key = JSON.parse(plaintext) as number[];
      return Promise.resolve({ ...base, private_key });
    } catch (e: unknown) {
      console.debug('[renderer/lib/letsMeshJwt] catch:', e);
    }
  }
  return Promise.resolve(base);
}

// Read the identity cached by RadioPanel after a config-file import.
export function readMeshcoreIdentity(): {
  private_key?: string | number[];
  public_key?: string | number[];
} | null {
  try {
    const raw = localStorage.getItem(MESHCORE_IDENTITY_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as {
      private_key?: string | number[];
      public_key?: string | number[];
    };
    return { public_key: parsed.public_key };
  } catch (e: unknown) {
    console.debug('[renderer/lib/letsMeshJwt] catch:', e);

    return null;
  }
}

/** MQTT username for MeshCore MQTT brokers: `v1_` + 64 hex chars (uppercase) public key. */
export function letsMeshMqttUsernameFromIdentity(
  identity: {
    public_key?: string | number[];
  } | null,
): string | null {
  const pk = normalizePublicKeyHex(identity?.public_key);
  if (!pk) return null;
  return `v1_${pk.toUpperCase()}`;
}

/** The stored MeshCore identity's 32-byte public key as uppercase hex (the MQTT client key). */
export function meshcoreClientKeyHexFromIdentity(
  identity: { public_key?: string | number[] } | null,
): string | null {
  return normalizePublicKeyHex(identity?.public_key)?.toUpperCase() ?? null;
}

function normalizePublicKeyHex(publicKey: string | number[] | undefined): string | null {
  if (!publicKey) return null;
  if (Array.isArray(publicKey)) {
    if (publicKey.length < MESHCORE_PUBLIC_KEY_LENGTH) return null;
    return Array.from(publicKey.slice(0, MESHCORE_PUBLIC_KEY_LENGTH))
      .map((b: number) => (b & 0xff).toString(16).padStart(2, '0'))
      .join('');
  }
  const raw = publicKey.trim();
  if (/^[0-9a-fA-F]{64}$/.test(raw)) return raw.toLowerCase();
  try {
    const s = raw.replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(s);
    if (bin.length === MESHCORE_PUBLIC_KEY_LENGTH) {
      return Array.from(bin, (c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('');
    }
  } catch (e: unknown) {
    console.debug('[renderer/lib/letsMeshJwt] catch:', e);
  }
  return null;
}

/**
 * 64-byte orlp/MeshCore private key as lowercase hex (128 chars), for createAuthToken.
 * MeshCore NaCl-style extended secret = 32-byte seed || 32-byte public key when only a seed is stored.
 */
function meshcoreOrlpPrivateKeyHex(
  privateKey: string | number[] | undefined,
  publicKeyHex: string | null,
): string | null {
  if (!publicKeyHex) return null;
  const fullSkLen = MESHCORE_PUBLIC_KEY_LENGTH * 2;
  if (Array.isArray(privateKey)) {
    if (privateKey.length >= fullSkLen) {
      return Array.from(privateKey.slice(0, fullSkLen))
        .map((b: number) => (b & 0xff).toString(16).padStart(2, '0'))
        .join('');
    }
    if (privateKey.length >= MESHCORE_PUBLIC_KEY_LENGTH) {
      const seed = Array.from(privateKey.slice(0, MESHCORE_PUBLIC_KEY_LENGTH))
        .map((b: number) => (b & 0xff).toString(16).padStart(2, '0'))
        .join('');
      return seed + publicKeyHex;
    }
    return null;
  }
  const s = (typeof privateKey === 'string' ? privateKey : '').trim().replace(/^0x/i, '');
  if (/^[0-9a-fA-F]{128}$/.test(s)) return s.toLowerCase();
  if (/^[0-9a-fA-F]{64}$/.test(s)) return s.toLowerCase() + publicKeyHex;
  return null;
}

/**
 * Generate a LetsMesh MQTT password token compatible with meshcore-mqtt-broker / verifyAuthToken.
 * Uses {@link letsMeshJwtAudience} for `aud`.
 * @returns Object with the JWT token and expiration timestamp (epoch ms).
 */
export async function generateLetsMeshAuthToken(
  identity: { private_key?: string | number[]; public_key?: string | number[] },
  serverHost: string,
): Promise<{ token: string; expiresAt: number }> {
  const pub = normalizePublicKeyHex(identity.public_key);
  const priv = meshcoreOrlpPrivateKeyHex(identity.private_key, pub);
  if (!pub) throw new Error('LetsMesh auth: public key missing or invalid');
  if (!priv) throw new Error('LetsMesh auth: private key missing or invalid');
  const { createAuthToken } = await import('@michaelhart/meshcore-decoder');
  const now = Math.floor(Date.now() / 1000);
  const exp = now + TOKEN_EXPIRY_SECONDS;
  const aud = letsMeshJwtAudience(serverHost);
  const token = await createAuthToken(
    {
      publicKey: pub.toUpperCase(),
      aud,
      iat: now,
      exp,
    },
    priv,
    pub,
  );
  return { token, expiresAt: exp * 1000 };
}
