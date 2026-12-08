import { errLikeToLogString } from './errLikeToLogString';
import type { MeshProtocol } from './types';

// v2: drop v1 keys that were written by the removed “opened Connection” auto-dismiss so the
// Device triangle returns until the user explicitly dismisses via the toast action.
const KEY_PREFIX = 'mesh-client:firmwareUpdateDismissed:v2:';

/**
 * Session fallback holding only dismissals whose localStorage write failed (unavailable or full):
 * they must still stop the toast and the Connection badge for this run. A successful write
 * removes the entry, so storage stays the source of truth whenever it works.
 */
const sessionDismissed = new Map<MeshProtocol, string>();

const listeners = new Set<() => void>();
let dismissVersion = 0;

/** Re-render hook for `useSyncExternalStore`; fires after every dismissal. */
export function subscribeFirmwareDismiss(onStoreChange: () => void): () => void {
  listeners.add(onStoreChange);
  return () => {
    listeners.delete(onStoreChange);
  };
}

export function getFirmwareDismissVersion(): number {
  return dismissVersion;
}

/** The firmware release the user asked not to be reminded about for this protocol, if any. */
export function readDismissedFirmwareVersion(protocol: MeshProtocol): string | null {
  // The session entry exists only when the latest write failed, so it is newer than whatever
  // storage still holds and must win. A successful write removes it, keeping storage authoritative.
  const sessionValue = sessionDismissed.get(protocol);
  if (sessionValue != null) return sessionValue;
  try {
    return localStorage.getItem(KEY_PREFIX + protocol);
  } catch (e) {
    console.debug('[firmwareUpdateDismiss] read failed ' + errLikeToLogString(e));
    return null;
  }
}

/** Stop the update toast and Connection badge for this release; a newer release shows again. */
export function dismissFirmwareVersion(protocol: MeshProtocol, version: string): void {
  try {
    localStorage.setItem(KEY_PREFIX + protocol, version);
    sessionDismissed.delete(protocol);
  } catch (e) {
    sessionDismissed.set(protocol, version);
    console.debug('[firmwareUpdateDismiss] write failed ' + errLikeToLogString(e));
  }
  dismissVersion += 1;
  for (const listener of listeners) listener();
}

/** Test seam. */
export function resetFirmwareDismissForTests(): void {
  sessionDismissed.clear();
  dismissVersion = 0;
}
