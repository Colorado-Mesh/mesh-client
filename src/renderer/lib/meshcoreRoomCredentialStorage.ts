import { MESHCORE_ROOM_CREDENTIAL_SETTING_PREFIX } from '@/shared/appSettingsKeyPrefixes';
import { bytesToHex } from '@/shared/hexBytes';

import {
  createMeshcorePerNodeCredentialStorage,
  type MeshcorePerNodeCredentialStorage,
  parseLegacyCredentialRaw,
} from './meshcorePerNodeCredentialStorage';
import { meshcoreIsSyntheticPlaceholderPubKeyHex } from './meshcoreUtils';

export { MESHCORE_ROOM_CREDENTIAL_SETTING_PREFIX };

export interface MeshcoreRoomStoredCredential {
  /** Optional — admin-only records are allowed for Repeaters & Rooms ops. */
  guestPassword?: string;
  adminPassword?: string;
  /**
   * Full 32-byte room public key (lowercase hex) this credential was saved for.
   * Node ids are folded from the key, so id-keyed credentials alone can be matched to a
   * colliding key; this binding lets SendLogin fail closed when the key differs.
   */
  publicKeyHex?: string;
}

function parseCredentialValue(raw: unknown): MeshcoreRoomStoredCredential | undefined {
  return parseLegacyCredentialRaw<MeshcoreRoomStoredCredential>(raw, {
    fromPlainString: (value) => ({ guestPassword: value }),
    fromObject: (o) => {
      const hasExplicitGuestPassword = Object.prototype.hasOwnProperty.call(o, 'guestPassword');
      const storedGuestPassword =
        hasExplicitGuestPassword && typeof o.guestPassword === 'string' ? o.guestPassword : '';
      const legacyGuestPassword = typeof o.password === 'string' ? o.password : '';
      // Prefer explicit guestPassword (including "") over legacy password. Legacy empty
      // password alone is not a remembered blank credential.
      const guestPassword = hasExplicitGuestPassword ? storedGuestPassword : legacyGuestPassword;
      const adminRaw = typeof o.adminPassword === 'string' ? o.adminPassword.trim() : '';
      const adminPassword = adminRaw.length > 0 ? adminRaw : undefined;
      const publicKeyRaw =
        typeof o.publicKeyHex === 'string' ? o.publicKeyHex.trim().toLowerCase() : '';
      const publicKeyHex = /^[0-9a-f]{64}$/.test(publicKeyRaw) ? publicKeyRaw : undefined;
      // Persist when guestPassword key was saved (including empty) or admin is non-empty.
      if (!hasExplicitGuestPassword && !guestPassword && !adminPassword) return undefined;
      const out: MeshcoreRoomStoredCredential = {};
      if (hasExplicitGuestPassword || guestPassword.length > 0) {
        out.guestPassword = guestPassword;
      }
      if (adminPassword != null) {
        out.adminPassword = adminPassword;
      }
      if (publicKeyHex) out.publicKeyHex = publicKeyHex;
      return out;
    },
  });
}

const roomCredentialStorage: MeshcorePerNodeCredentialStorage<MeshcoreRoomStoredCredential> =
  createMeshcorePerNodeCredentialStorage({
    prefix: MESHCORE_ROOM_CREDENTIAL_SETTING_PREFIX,
    logTag: 'meshcoreRoomCredentialStorage',
    securePrefix: 'meshcore:room:',
    parseValue: parseCredentialValue,
    serialize: (cred) => {
      const hasGuest = Object.prototype.hasOwnProperty.call(cred, 'guestPassword');
      return JSON.stringify({
        ...(hasGuest ? { guestPassword: cred.guestPassword ?? '' } : {}),
        ...(cred.adminPassword != null && cred.adminPassword.length > 0
          ? { adminPassword: cred.adminPassword }
          : {}),
        ...(cred.publicKeyHex ? { publicKeyHex: cred.publicKeyHex } : {}),
      });
    },
  });
export const getMeshcoreRoomCredential = roomCredentialStorage.get;
export const listMeshcoreRoomCredentialNodeIds = roomCredentialStorage.listNodeIds;

export type RoomCredentialChangeListener = () => void;
const roomCredentialChangeListeners = new Set<RoomCredentialChangeListener>();

function notifyMeshcoreRoomCredentialChanged(): void {
  for (const listener of roomCredentialChangeListeners) {
    listener();
  }
}

/** Subscribe to saved room credential set/clear (including Forget). Returns unsubscribe. */
export function subscribeMeshcoreRoomCredentialChanges(
  cb: RoomCredentialChangeListener,
): () => void {
  roomCredentialChangeListeners.add(cb);
  return () => {
    roomCredentialChangeListeners.delete(cb);
  };
}

/**
 * True when a guest password was intentionally saved for the room (including blank `""`).
 * Admin-only records (no `guestPassword` key) return false — those cannot drive guest SendLogin.
 */
export function meshcoreRoomHasSavedGuestCredential(nodeId: number): boolean {
  const cred = getMeshcoreRoomCredential(nodeId);
  return cred != null && Object.prototype.hasOwnProperty.call(cred, 'guestPassword');
}

/**
 * True only when the saved credential is bound to exactly this 32-byte room key.
 * Unbound (legacy) credentials return false so saved-password sends fail closed.
 */
export function meshcoreRoomCredentialMatchesPubKey(
  cred: MeshcoreRoomStoredCredential | undefined,
  pubKey: Uint8Array | undefined,
): boolean {
  if (!cred?.publicKeyHex || pubKey?.length !== 32) return false;
  return bytesToHex(pubKey).toLowerCase() === cred.publicKeyHex;
}

/** 64-char lowercase hex for a real contact key, or undefined when missing/synthetic/malformed. */
export function meshcoreRoomNormalizeTrustedPubKeyHex(
  raw: string | null | undefined,
): string | undefined {
  if (raw == null) return undefined;
  const hex = raw.replace(/\s/g, '').trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(hex)) return undefined;
  if (meshcoreIsSyntheticPlaceholderPubKeyHex(hex)) return undefined;
  return hex;
}

/**
 * Unbound (legacy) saved passwords may be used only when every present trusted local
 * contact key (store / SQLite) agrees with the live map key. No trusted key → fail closed.
 */
export function meshcoreRoomMayUseUnboundSavedCredential(
  liveKey: Uint8Array,
  trustedKeyHexes: readonly (string | null | undefined)[],
): boolean {
  if (liveKey.length !== 32) return false;
  const liveHex = bytesToHex(liveKey).toLowerCase();
  const trusted = trustedKeyHexes
    .map((h) => meshcoreRoomNormalizeTrustedPubKeyHex(h))
    .filter((h): h is string => h != null);
  if (trusted.length === 0) return false;
  return trusted.every((h) => h === liveHex);
}

/**
 * Attach a full-key binding to an existing room credential after a successful saved login.
 * Returns true when storage was updated.
 */
export async function bindMeshcoreRoomCredentialPublicKey(
  nodeId: number,
  publicKeyHex: string,
): Promise<boolean> {
  const cred = getMeshcoreRoomCredential(nodeId);
  if (!cred) return false;
  const normalized = meshcoreRoomNormalizeTrustedPubKeyHex(publicKeyHex);
  if (!normalized) return false;
  if (cred.publicKeyHex === normalized) return false;
  await setMeshcoreRoomCredential(nodeId, { ...cred, publicKeyHex: normalized });
  return true;
}

export async function setMeshcoreRoomCredential(
  nodeId: number,
  cred: MeshcoreRoomStoredCredential | null,
): Promise<void> {
  await roomCredentialStorage.set(nodeId, cred);
  notifyMeshcoreRoomCredentialChanged();
}
