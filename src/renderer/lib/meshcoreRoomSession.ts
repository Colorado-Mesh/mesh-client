import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import { bytesToHex } from '@/shared/hexBytes';

import {
  deserializeMeshcoreUserMessage,
  isDiagnosticTextI18n,
  serializeMeshcoreUserMessage,
} from './meshcore/meshcoreMessageI18n';
import { resolveRoomAdminPassword } from './meshcoreInfraAdminSecrets';
import { isMeshcoreNotFoundError, isMeshcoreTableFullError } from './meshcoreRadioErr';
import type { MeshcoreRadioConnection } from './meshcoreRepeaterRpcCommon';
import type { MeshcoreRepeaterRunSerialized } from './meshcoreRepeaterRpcQueuedSend';
import type { MeshcoreRepeaterLoginConn } from './meshcoreRepeaterSession';
import {
  assertMeshcoreRepeaterLoginOk,
  meshcoreRepeaterTryLogin,
  meshcoreRepeaterTryReadOnlyLogin,
} from './meshcoreRepeaterSession';
import {
  getMeshcoreRoomCredential,
  meshcoreRoomCredentialMatchesPubKey,
} from './meshcoreRoomCredentialStorage';
import {
  clearMeshcoreRoomLoginQueue,
  dequeueMeshcoreRoomLogin,
  enqueueMeshcoreRoomLogin,
  resetMeshcoreRoomLoginQueue,
} from './meshcoreRoomLoginQueue';
import {
  MESHCORE_ROOM_LOGIN_ABORT_MESSAGE,
  MESHCORE_ROOM_LOGIN_REJECTED_MESSAGE,
  runMeshcoreRoomLogin,
} from './meshcoreRoomLoginRpc';
import { runMeshcoreRoomLogout } from './meshcoreRoomLogoutRpc';
import { getMeshcoreRoomLastPostAt } from './meshcoreRoomSyncStorage';
import {
  MESHCORE_ROOM_LOGIN_MAX_ATTEMPTS,
  MESHCORE_ROOM_LOGIN_RETRY_DELAY_MS,
  type MeshcoreCompanionTransport,
} from './timeConstants';
import type { DiagnosticTextI18n } from './types';

export { MESHCORE_ROOM_LOGIN_ABORT_MESSAGE };

/** MeshCore room ACL role inferred after login (firmware PERM_ACL_* low bits). */
export type MeshcoreRoomRole = 'none' | 'readonly' | 'readwrite' | 'admin';

export interface MeshcoreRoomSession {
  guestPassword: string;
  adminPassword: string;
  role: MeshcoreRoomRole;
  loggedInAt: number;
  /** Newest post timestamp synced from server (seconds, firmware clock). */
  syncSince?: number;
  /** Lowercase hex of the 32-byte room key this session authenticated against. */
  publicKeyHex?: string;
}

/** Minimal connection surface for room server login. */
export type MeshcoreRoomLoginConn = MeshcoreRadioConnection;

/** Firmware PERM_ACL_ROLE_MASK values (CommonCLI / room server ACL). */
const MESHCORE_ROOM_PERM_GUEST = 0;
export const MESHCORE_ROOM_PERM_READ_ONLY = 1;
const MESHCORE_ROOM_PERM_READ_WRITE = 2;
const MESHCORE_ROOM_PERM_ADMIN = 3;

const sessions = new Map<number, MeshcoreRoomSession>();

export type RoomSessionChangeListener = () => void;
const roomSessionChangeListeners = new Set<RoomSessionChangeListener>();

function notifyRoomSessionChanged(): void {
  for (const listener of roomSessionChangeListeners) {
    listener();
  }
}

/** Subscribe to room session map changes (login, logout, clear). Returns unsubscribe. */
export function subscribeMeshcoreRoomSessionChanges(cb: RoomSessionChangeListener): () => void {
  roomSessionChangeListeners.add(cb);
  return () => {
    roomSessionChangeListeners.delete(cb);
  };
}

/** Per-room login abort controllers (replaced on each new login for the same node). */
const roomLoginAbortControllers = new Map<number, AbortController>();

/**
 * Outer abort for the full loginRoom op (path resolve + SendLogin). Registered before
 * queue/RPC so Cancel works during route prime — not only after SendLogin starts.
 */
const roomLoginOuterAbortControllers = new Map<number, AbortController>();

export function meshcoreIsRoomLoginAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.message === MESHCORE_ROOM_LOGIN_ABORT_MESSAGE;
}

export function meshcoreThrowIfRoomLoginAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new DOMException(MESHCORE_ROOM_LOGIN_ABORT_MESSAGE, 'AbortError');
  }
}

/** Reject as soon as `signal` aborts, even if `promise` is still pending. */
export function meshcoreAbortablePromise<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  meshcoreThrowIfRoomLoginAborted(signal);
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(new DOMException(MESHCORE_ROOM_LOGIN_ABORT_MESSAGE, 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(err instanceof Error ? err : new Error(String(err)));
      },
    );
  });
}

/**
 * Start (or replace) the outer abort controller for a room login operation.
 * Call from loginRoom before path resolve; pair with {@link meshcoreEndRoomLoginOperation}.
 */
export function meshcoreBeginRoomLoginOperation(nodeId: number): AbortSignal {
  roomLoginOuterAbortControllers.get(nodeId)?.abort();
  const controller = new AbortController();
  roomLoginOuterAbortControllers.set(nodeId, controller);
  return controller.signal;
}

export function meshcoreEndRoomLoginOperation(nodeId: number, signal: AbortSignal): void {
  if (roomLoginOuterAbortControllers.get(nodeId)?.signal === signal) {
    roomLoginOuterAbortControllers.delete(nodeId);
  }
}

export function meshcoreCancelRoomLogin(nodeId: number): void {
  roomLoginOuterAbortControllers.get(nodeId)?.abort();
  roomLoginAbortControllers.get(nodeId)?.abort();
  dequeueMeshcoreRoomLogin(nodeId);
}

/** Abort the active login and drop all queued room logins. */
export function meshcoreCancelAllRoomLogins(): void {
  for (const controller of roomLoginOuterAbortControllers.values()) {
    controller.abort();
  }
  roomLoginOuterAbortControllers.clear();
  for (const controller of roomLoginAbortControllers.values()) {
    controller.abort();
  }
  clearMeshcoreRoomLoginQueue();
}

function throwIfRoomLoginAborted(signal: AbortSignal | undefined): void {
  meshcoreThrowIfRoomLoginAborted(signal);
}

function beginRoomLoginAbortSignal(nodeId: number, externalSignal?: AbortSignal): AbortSignal {
  roomLoginAbortControllers.get(nodeId)?.abort();
  const controller = new AbortController();
  roomLoginAbortControllers.set(nodeId, controller);
  if (externalSignal?.aborted) {
    controller.abort();
  } else if (externalSignal) {
    externalSignal.addEventListener(
      'abort',
      () => {
        controller.abort();
      },
      { once: true },
    );
  }
  return controller.signal;
}

export function meshcoreGetRoomSession(nodeId: number): MeshcoreRoomSession | undefined {
  return sessions.get(nodeId);
}

export function meshcoreIsRoomLoggedIn(nodeId: number): boolean {
  const s = sessions.get(nodeId);
  return s != null && s.role !== 'none';
}

const MIRROR_ROOM_ROLES = new Set<MeshcoreRoomRole>(['readonly', 'readwrite', 'admin']);

/** Logged-in rooms for a pop-out snapshot. Omits passwords; the main window keeps those. */
export function meshcoreLoggedInRoomSessions(): { nodeId: number; role: MeshcoreRoomRole }[] {
  const out: { nodeId: number; role: MeshcoreRoomRole }[] = [];
  for (const [nodeId, session] of sessions) {
    if (session.role === 'none') continue;
    out.push({ nodeId, role: session.role });
  }
  return out;
}

/**
 * Replace this window's room-login map with the main window's snapshot.
 * Pop-out documents do not share the main window's in-memory sessions.
 * Returns true when the logged-in set changed. Does not notify listeners —
 * call {@link meshcoreNotifyRoomSessionChanged} after paint so the panel re-reads.
 */
export function meshcoreSyncRoomSessionMirror(
  entries: readonly { nodeId: number; role: string }[],
): boolean {
  const next = new Map<number, MeshcoreRoomRole>();
  for (const entry of entries) {
    if (!Number.isInteger(entry.nodeId) || entry.nodeId <= 0) continue;
    if (!MIRROR_ROOM_ROLES.has(entry.role as MeshcoreRoomRole)) continue;
    next.set(entry.nodeId, entry.role as MeshcoreRoomRole);
  }
  if (next.size === sessions.size) {
    let same = true;
    for (const [nodeId, role] of next) {
      if (sessions.get(nodeId)?.role !== role) {
        same = false;
        break;
      }
    }
    if (same) return false;
  }
  sessions.clear();
  const loggedInAt = Date.now();
  for (const [nodeId, role] of next) {
    sessions.set(nodeId, {
      guestPassword: '',
      adminPassword: '',
      role,
      loggedInAt,
    });
  }
  return true;
}

export function meshcoreNotifyRoomSessionChanged(): void {
  notifyRoomSessionChanged();
}

export function meshcoreRoomCanPost(nodeId: number): boolean {
  const s = sessions.get(nodeId);
  if (!s || s.role === 'none' || s.role === 'readonly') return false;
  return true;
}

export function meshcoreRoomCanAdmin(nodeId: number): boolean {
  return sessions.get(nodeId)?.role === 'admin';
}

/** Room ops CLI tokens that require an admin BBS session (guest/readwrite gets no reply). */
export function meshcoreRoomCliRequiresAdmin(command: string): boolean {
  const c = command.trim().toLowerCase();
  if (!c) return false;
  return c.startsWith('allow.read.only') || c.startsWith('setperm');
}

export function meshcoreClearAllRoomSessions(): void {
  for (const controller of roomLoginOuterAbortControllers.values()) {
    controller.abort();
  }
  roomLoginOuterAbortControllers.clear();
  for (const controller of roomLoginAbortControllers.values()) {
    controller.abort();
  }
  roomLoginAbortControllers.clear();
  resetMeshcoreRoomLoginQueue();
  sessions.clear();
  notifyRoomSessionChanged();
}

export function meshcoreClearRoomSession(nodeId: number): void {
  if (!sessions.has(nodeId)) return;
  sessions.delete(nodeId);
  notifyRoomSessionChanged();
}

function roleFromPermissionsByte(permissions: number): MeshcoreRoomRole {
  const roleBits = permissions & 0x03;
  switch (roleBits) {
    case MESHCORE_ROOM_PERM_ADMIN:
      return 'admin';
    case MESHCORE_ROOM_PERM_READ_WRITE:
      return 'readwrite';
    case MESHCORE_ROOM_PERM_GUEST:
    case MESHCORE_ROOM_PERM_READ_ONLY:
    default:
      return 'readonly';
  }
}

/**
 * Companion `LoginSuccess.reserved` is the legacy data[6] flag from room/repeater login OK —
 * NOT PERM_ACL_*. Firmware: admin→1, guest(perm==0)→2, otherwise→0 (includes read-write).
 */
function roleFromLegacyLoginFlag(legacyFlag: number): MeshcoreRoomRole {
  if (legacyFlag === 1) return 'admin';
  if (legacyFlag === 2) return 'readonly';
  return 'readwrite';
}

function roleFromPasswordHint(
  password: string,
  adminPassword: string,
  guestPassword: string,
): MeshcoreRoomRole {
  if (adminPassword.length > 0 && password === adminPassword) return 'admin';
  if (password.length === 0) return 'readonly';
  if (guestPassword.length > 0 && password === guestPassword) return 'readwrite';
  // Non-empty password that isn't stored admin — treat as guest/read-write attempt.
  return 'readwrite';
}

/**
 * Prefer v7+ `permissions` (PERM_ACL_*). Do not treat `reserved` as ACL — that byte is the
 * legacy admin/guest hint (0=RW, 1=admin, 2=guest) and inverts read-write vs guest.
 */
function parseLoginResponsePermissions(response: unknown): number | null {
  if (!response || typeof response !== 'object') return null;
  const r = response as Record<string, unknown>;
  if (typeof r.permissions === 'number' && Number.isFinite(r.permissions)) {
    return r.permissions & 0xff;
  }
  return null;
}

function resolveMeshcoreRoomLoginRole(
  response: unknown,
  password: string,
  adminPassword: string,
  guestPassword: string,
): MeshcoreRoomRole {
  const permByte = parseLoginResponsePermissions(response);
  if (permByte != null) {
    return roleFromPermissionsByte(permByte);
  }
  if (response && typeof response === 'object') {
    const reserved = (response as Record<string, unknown>).reserved;
    if (typeof reserved === 'number' && Number.isFinite(reserved)) {
      return roleFromLegacyLoginFlag(reserved & 0xff);
    }
  }
  return roleFromPasswordHint(password, adminPassword, guestPassword);
}

export function meshcoreApplyRoomSession(
  nodeId: number,
  params: {
    guestPassword: string;
    adminPassword: string;
    role: MeshcoreRoomRole;
    syncSince?: number;
    publicKeyHex?: string;
  },
): void {
  sessions.set(nodeId, {
    guestPassword: params.guestPassword,
    adminPassword: params.adminPassword,
    role: params.role,
    loggedInAt: Date.now(),
    syncSince: params.syncSince,
    ...(params.publicKeyHex ? { publicKeyHex: params.publicKeyHex } : {}),
  });
  notifyRoomSessionChanged();
}

/**
 * Older factory default guest password (MeshCore ROOM_PASSWORD). Prefer empty first;
 * users may still type this on servers that never cleared the legacy default.
 */
export const MESHCORE_ROOM_DEFAULT_GUEST_PASSWORD = 'hello';

/** Thrown when multi-hop login has no route bytes after resolve/trace. */
export const MESHCORE_ROOM_LOGIN_NO_ROUTE_MESSAGE = 'meshcore.errors.roomLogin.noRoute';

/** Thrown when companion path programming (addOrUpdateContact) fails before SendLogin. */
export const MESHCORE_ROOM_LOGIN_PATH_SYNC_FAILED_MESSAGE =
  'meshcore.errors.roomLogin.pathSyncFailed';

/** Trim guest password for SendLogin; empty stays empty (zero-byte password field). */
export function meshcoreRoomEffectiveGuestPassword(password: string): string {
  return password.trim();
}

/** True when Login sent the older factory default guest password `"hello"`. */
function meshcoreRoomUsedDefaultGuestPassword(password: string): boolean {
  return password === MESHCORE_ROOM_DEFAULT_GUEST_PASSWORD;
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** User messages {@link meshcoreRoomLoginFailureMessage} gives a LoginFail, and nothing else. */
const MESHCORE_ROOM_LOGIN_REJECTED_KEYS: ReadonlySet<string> = new Set([
  'meshcore.errors.roomLogin.rejectedBlankGuest',
  'meshcore.errors.roomLogin.rejectedDefaultGuest',
  'meshcore.errors.roomLogin.rejectedCheckPassword',
]);

/**
 * True only when the room server refused the password or ACL: the LoginFail error from
 * `runMeshcoreRoomLogin`, or the message `meshcoreRoomLogin` throws for it after its retries.
 * Companion refusals ("radio rejected ..."), timeouts and route errors are not auth failures, even
 * though their text may say "rejected".
 */
export function meshcoreRoomLoginErrorIsAuthFailure(err: unknown): boolean {
  const message = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  if (message === MESHCORE_ROOM_LOGIN_REJECTED_MESSAGE) return true;
  const ref = deserializeMeshcoreUserMessage(message);
  return typeof ref === 'object' && 'key' in ref && MESHCORE_ROOM_LOGIN_REJECTED_KEYS.has(ref.key);
}

export function meshcoreRoomLoginErrorIsNoRoute(err: unknown): boolean {
  return errLikeToLogString(err) === MESHCORE_ROOM_LOGIN_NO_ROUTE_MESSAGE;
}

export function meshcoreRoomLoginFailureMessage(
  err: unknown,
  password: string,
): DiagnosticTextI18n {
  const raw = errLikeToLogString(err);
  const msg = raw.toLowerCase();
  if (meshcoreRoomLoginErrorIsAuthFailure(err)) {
    if (password.length === 0) {
      return { key: 'meshcore.errors.roomLogin.rejectedBlankGuest' };
    }
    if (meshcoreRoomUsedDefaultGuestPassword(password)) {
      return { key: 'meshcore.errors.roomLogin.rejectedDefaultGuest' };
    }
    return { key: 'meshcore.errors.roomLogin.rejectedCheckPassword' };
  }
  const stored = deserializeMeshcoreUserMessage(raw);
  if (isDiagnosticTextI18n(stored)) {
    return stored;
  }
  if (isMeshcoreNotFoundError(err)) {
    return { key: 'meshcore.errors.radioContactMissing' };
  }
  const cause = err instanceof Error ? err.cause : undefined;
  if (isMeshcoreTableFullError(err) || isMeshcoreTableFullError(cause)) {
    return { key: 'meshcore.errors.radioContactTableFull' };
  }
  if (msg.includes('timeout') || msg.includes('loginRoom') || msg.includes('program the route')) {
    if (password.length === 0) {
      return { key: 'meshcore.errors.roomLogin.timedOutBlankGuest' };
    }
    if (meshcoreRoomUsedDefaultGuestPassword(password)) {
      return { key: 'meshcore.errors.roomLogin.timedOutDefaultGuest' };
    }
    return { key: 'meshcore.errors.roomLogin.timedOut' };
  }
  return { key: 'meshcore.errors.roomLogin.failed' };
}

/**
 * Login to a room server and store session state.
 * Failure point: radio timeout or wrong password — throws; caller shows UI error.
 */
export async function meshcoreRoomLogin(
  conn: MeshcoreRoomLoginConn,
  nodeId: number,
  pubKey: Uint8Array,
  password: string,
  opts?: {
    adminPassword?: string;
    guestPassword?: string;
    signal?: AbortSignal;
    hopsAway?: number;
    companionTransport?: MeshcoreCompanionTransport;
    /** When true, run SendLogin even if a session already exists (tryRelogin before post). */
    forceRelogin?: boolean;
    /** Re-add an evicted room contact on SendLogin ERR_CODE_NOT_FOUND, then retry once. */
    restoreRadioContact?: () => Promise<void>;
  },
): Promise<void> {
  return enqueueMeshcoreRoomLogin(nodeId, async () => {
    if (meshcoreIsRoomLoggedIn(nodeId) && !opts?.forceRelogin) {
      return;
    }
    const signal = beginRoomLoginAbortSignal(nodeId, opts?.signal);
    const adminPassword = opts?.adminPassword ?? '';
    const guestPassword = opts?.guestPassword ?? password;
    let lastErr: unknown;
    let restoredContact = false;
    let maxAttempts = MESHCORE_ROOM_LOGIN_MAX_ATTEMPTS;
    try {
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        throwIfRoomLoginAborted(signal);
        try {
          const response = await meshcoreAbortablePromise(
            runMeshcoreRoomLogin(conn, pubKey, password, {
              hopsAway: opts?.hopsAway,
              companionTransport: opts?.companionTransport,
              signal,
            }),
            signal,
          );
          throwIfRoomLoginAborted(signal);
          const role = resolveMeshcoreRoomLoginRole(
            response,
            password,
            adminPassword,
            guestPassword,
          );
          const lastPostMs = getMeshcoreRoomLastPostAt(nodeId);
          meshcoreApplyRoomSession(nodeId, {
            guestPassword,
            adminPassword,
            role,
            syncSince:
              lastPostMs != null && lastPostMs > 0 ? Math.floor(lastPostMs / 1000) : undefined,
            publicKeyHex: bytesToHex(pubKey).toLowerCase(),
          });
          return;
        } catch (e) {
          if (meshcoreIsRoomLoginAbortError(e)) throw e;
          lastErr = e;
          const errMsg = errLikeToLogString(e);
          if (!restoredContact && isMeshcoreNotFoundError(e) && opts?.restoreRadioContact) {
            restoredContact = true;
            console.debug(
              `[meshcoreRoomSession] room login contact missing on radio; restoring node=0x${nodeId.toString(16)}`,
            );
            throwIfRoomLoginAborted(signal);
            try {
              await opts.restoreRadioContact();
            } catch (restoreErr) {
              lastErr = restoreErr;
              console.debug(
                '[meshcoreRoomSession] room login contact restore failed ' +
                  errLikeToLogString(restoreErr),
              );
              break;
            }
            throwIfRoomLoginAborted(signal);
            // Ensure one more SendLogin even when NOT_FOUND arrived on the last attempt.
            maxAttempts = Math.max(maxAttempts, attempt + 1);
            continue;
          }
          if (attempt < maxAttempts) {
            console.warn(
              `mcL0934 [meshcoreRoomSession] room login attempt ${attempt}/${maxAttempts} failed ${errMsg}`,
            );
            throwIfRoomLoginAborted(signal);
            await meshcoreAbortablePromise(sleepMs(MESHCORE_ROOM_LOGIN_RETRY_DELAY_MS), signal);
          } else {
            console.warn('mcL0935 [meshcoreRoomSession] room login failed ' + errMsg);
          }
        }
      }
      throw new Error(
        serializeMeshcoreUserMessage(meshcoreRoomLoginFailureMessage(lastErr, password)),
      );
    } finally {
      if (roomLoginAbortControllers.get(nodeId)?.signal === signal) {
        roomLoginAbortControllers.delete(nodeId);
      }
    }
  });
}

/** Minimal connection surface for room server logout. */
export type MeshcoreRoomLogoutConn = MeshcoreRadioConnection;

export function meshcoreRoomLogoutFailureMessage(err: unknown): DiagnosticTextI18n {
  const msg = errLikeToLogString(err).toLowerCase();
  if (msg.includes('timeout')) {
    return { key: 'meshcore.errors.roomLogout.timedOut' };
  }
  if (msg.includes('rejected')) {
    return { key: 'meshcore.errors.roomLogout.rejected' };
  }
  return { key: 'meshcore.errors.roomLogout.failed' };
}

/**
 * Logout from a room server and clear local session on success.
 * Failure point: radio timeout or Err — throws; caller shows UI error; session kept.
 */
export async function meshcoreRoomLogout(
  conn: MeshcoreRoomLogoutConn,
  nodeId: number,
  pubKey: Uint8Array,
  opts?: {
    companionTransport?: MeshcoreCompanionTransport;
  },
): Promise<void> {
  await runMeshcoreRoomLogout(conn, pubKey, opts);
  meshcoreClearRoomSession(nodeId);
}

/** Best-effort re-login using stored session passwords (e.g. before post or admin CLI). */
export async function meshcoreRoomTryRelogin(
  conn: MeshcoreRoomLoginConn,
  nodeId: number,
  pubKey: Uint8Array,
  mode: 'post' | 'admin',
  opts?: {
    hopsAway?: number;
    companionTransport?: MeshcoreCompanionTransport;
  },
): Promise<boolean> {
  const session = sessions.get(nodeId);
  if (!session) return false;
  const pubKeyHex = bytesToHex(pubKey).toLowerCase();
  if (session.publicKeyHex && session.publicKeyHex !== pubKeyHex) {
    // The room key changed under this session; never replay its password to a folded-id collision.
    meshcoreClearRoomSession(nodeId);
    return false;
  }
  // Admin mode must use the ops/session admin password — never fall back to guest.
  // A guest-only "success" would skip meshcoreRoomTryAdminLogin and block CLI.
  const adminPassword =
    mode === 'admin'
      ? resolveRoomAdminPassword(nodeId, session.adminPassword, { pubKey })
      : session.adminPassword;
  const password = mode === 'admin' ? adminPassword : session.guestPassword;
  // Admin must have a non-empty password. Blank guest is a valid read-only / RW
  // recovery SendLogin after reconnect (explicit remembered empty guest).
  if (mode === 'admin' && !password.trim()) return false;
  try {
    await meshcoreRoomLogin(conn, nodeId, pubKey, password, {
      adminPassword: adminPassword || session.adminPassword,
      guestPassword: session.guestPassword,
      hopsAway: opts?.hopsAway,
      companionTransport: opts?.companionTransport,
      forceRelogin: true,
    });
  } catch (e: unknown) {
    if (meshcoreIsRoomLoginAbortError(e)) throw e;
    return false;
  }
  const roleOk = mode === 'admin' ? meshcoreRoomCanAdmin(nodeId) : meshcoreRoomCanPost(nodeId);
  return roleOk;
}

/**
 * Ensure a postable room session before post (e.g. scheduled broadcast).
 *
 * Order: existing can-post session → session guest password SendLogin → saved
 * guest credential SendLogin. Skips the credential attempt when session login
 * was explicitly rejected and the saved guest password matches (same password
 * would not help). Still retries the saved credential after transient session
 * failures, or when the saved guest password differs. Admin-only credentials
 * are ignored (no guestPassword key).
 */
export async function meshcoreRoomTryEnsureCanPost(
  conn: MeshcoreRoomLoginConn,
  nodeId: number,
  pubKey: Uint8Array,
  opts?: {
    hopsAway?: number;
    companionTransport?: MeshcoreCompanionTransport;
  },
): Promise<boolean> {
  const session = sessions.get(nodeId);
  const pubKeyHex = bytesToHex(pubKey).toLowerCase();
  if (session?.publicKeyHex && session.publicKeyHex !== pubKeyHex) {
    // Folded-id collision or rekey: drop the stale session before it can post under a new key.
    meshcoreClearRoomSession(nodeId);
  }
  if (meshcoreRoomCanPost(nodeId)) return true;

  const trustedSession = sessions.get(nodeId);
  let sessionGuestTried: string | undefined;
  let sessionAuthRejected = false;

  if (trustedSession) {
    sessionGuestTried = meshcoreRoomEffectiveGuestPassword(trustedSession.guestPassword);
    try {
      await meshcoreRoomLogin(conn, nodeId, pubKey, sessionGuestTried, {
        adminPassword: trustedSession.adminPassword,
        guestPassword: trustedSession.guestPassword,
        hopsAway: opts?.hopsAway,
        companionTransport: opts?.companionTransport,
        forceRelogin: true,
      });
      if (meshcoreRoomCanPost(nodeId)) return true;
    } catch (e: unknown) {
      if (meshcoreIsRoomLoginAbortError(e)) throw e;
      if (meshcoreRoomLoginErrorIsAuthFailure(e)) {
        sessionAuthRejected = true;
      }
      // Transient failure: fall through; saved credential may retry (possibly same password).
    }
  }

  const cred = getMeshcoreRoomCredential(nodeId);
  if (cred == null || !Object.prototype.hasOwnProperty.call(cred, 'guestPassword')) {
    return false;
  }
  if (!meshcoreRoomCredentialMatchesPubKey(cred, pubKey)) {
    // Unbound legacy credential or folded-id collision: fail closed instead of sending the password.
    return false;
  }
  const password = meshcoreRoomEffectiveGuestPassword(cred.guestPassword ?? '');
  if (sessionAuthRejected && sessionGuestTried !== undefined && password === sessionGuestTried) {
    return false;
  }

  try {
    await meshcoreRoomLogin(conn, nodeId, pubKey, password, {
      guestPassword: password,
      adminPassword: cred.adminPassword ?? '',
      hopsAway: opts?.hopsAway,
      companionTransport: opts?.companionTransport,
      forceRelogin: true,
    });
  } catch (e: unknown) {
    if (meshcoreIsRoomLoginAbortError(e)) throw e;
    return false;
  }
  return meshcoreRoomCanPost(nodeId);
}

/** Best-effort admin login before room server status/telemetry/CLI. */
export async function meshcoreRoomTryAdminLogin(
  conn: MeshcoreRoomLoginConn,
  nodeId: number,
  pubKey: Uint8Array,
  opts?: {
    hopsAway?: number;
    companionTransport?: MeshcoreCompanionTransport;
  },
): Promise<void> {
  const session = sessions.get(nodeId);
  const pubKeyHex = bytesToHex(pubKey).toLowerCase();
  const sessionTrusted =
    session != null && (!session.publicKeyHex || session.publicKeyHex === pubKeyHex);
  if (session?.publicKeyHex && session.publicKeyHex !== pubKeyHex) {
    // Folded-id collision or rekey: never reuse the stale session's admin password.
    meshcoreClearRoomSession(nodeId);
  }
  const adminPassword = resolveRoomAdminPassword(
    nodeId,
    sessionTrusted ? session.adminPassword : undefined,
    { pubKey },
  );
  const guestPassword = sessionTrusted ? session.guestPassword.trim() : '';
  const password = adminPassword || guestPassword;
  if (!password) return;
  await meshcoreRoomLogin(conn, nodeId, pubKey, password, {
    adminPassword: adminPassword || (sessionTrusted ? session.adminPassword : ''),
    guestPassword: guestPassword || (sessionTrusted ? session.guestPassword : ''),
    forceRelogin: sessionTrusted && session.role !== 'admin',
    hopsAway: opts?.hopsAway,
    companionTransport: opts?.companionTransport,
  });
}

/** Repeater admin login or room server admin login depending on contact type. */
export type MeshcoreRemoteServerLoginConn = MeshcoreRepeaterLoginConn;

export async function meshcoreTryRemoteServerLogin(
  conn: MeshcoreRemoteServerLoginConn,
  nodeId: number,
  pubKey: Uint8Array,
  hwModel: string | undefined,
  runSerialized?: MeshcoreRepeaterRunSerialized,
  opts?: {
    /** Re-add an evicted repeater contact on SendLogin ERR_CODE_NOT_FOUND, then retry. */
    restoreRadioContact?: () => Promise<void>;
    hopsAway?: number | null;
  },
): Promise<void> {
  if (hwModel === 'Room') {
    // Status/Neighbors do not require login. Telemetry may try a best-effort admin login when
    // there is no BBS session yet. Do not forceRelogin over an existing guest/readwrite session —
    // that often times out on firmwares that omit LoginFail (CLI uses ACL SendLogin separately).
    if (meshcoreIsRoomLoggedIn(nodeId)) return;
    await meshcoreRoomTryAdminLogin(conn, nodeId, pubKey, {
      hopsAway: opts?.hopsAway ?? undefined,
    });
    return;
  }
  const login = await meshcoreRepeaterTryLogin(conn, pubKey, nodeId, runSerialized, undefined, {
    restoreRadioContact: opts?.restoreRadioContact,
    hopsAway: opts?.hopsAway ?? 0,
    retryOnTimeout: false,
  });
  if (!login.attempted) {
    // v1.19 read-only login covers status/telemetry/push when no admin password is saved.
    const readOnly = await meshcoreRepeaterTryReadOnlyLogin(conn, pubKey, nodeId, runSerialized, {
      restoreRadioContact: opts?.restoreRadioContact,
      hopsAway: opts?.hopsAway ?? 0,
      retryOnTimeout: false,
    });
    assertMeshcoreRepeaterLoginOk(readOnly);
    return;
  }
  assertMeshcoreRepeaterLoginOk(login);
}
