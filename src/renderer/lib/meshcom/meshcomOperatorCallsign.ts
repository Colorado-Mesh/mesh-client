/**
 * Durable MeshCom operator callsign, keyed by the MeshCom connection identity/radio.
 *
 * EXTUDP / KISS connections never read firmware settings, so the app otherwise has no way to
 * learn `operatorCallsign` / `myNodeNum` until an own-TX echo arrives. Persisting the callsign the
 * user applied via Radio → Device User / Identity (`--setcall`) per endpoint lets the matching
 * radio resolve self before the first send, without leaking one radio's callsign to another.
 *
 * Non-secret: a callsign is public station identity, not a credential.
 */

import { normalizeMeshcomCallsign } from './meshcomCallsign';

export const MESHCOM_OPERATOR_CALLSIGN_KEY_PREFIX = 'meshcom:operator-callsign:';

function meshcomOperatorCallsignStorageKey(identityId: string): string {
  return `${MESHCOM_OPERATOR_CALLSIGN_KEY_PREFIX}${identityId}`;
}

/**
 * Put the stored operator callsign on a fresh handle before `subscribe`.
 * KISS/NET Console replay queued DMs inside `onData`; an empty callsign drops them.
 */
export function applyStoredMeshcomOperatorCallsign(handle: unknown, identityId: string): void {
  const stored = loadMeshcomOperatorCallsign(identityId);
  if (!stored || !handle || typeof handle !== 'object') return;
  const device = handle as { operatorCallsign?: string };
  if (!device.operatorCallsign) device.operatorCallsign = stored;
}

export function loadMeshcomOperatorCallsign(identityId: string): string {
  if (!identityId.trim()) return '';
  try {
    const key = meshcomOperatorCallsignStorageKey(identityId);
    return normalizeMeshcomCallsign(localStorage.getItem(key) ?? '');
  } catch (e) {
    console.debug(
      '[meshcomOperatorCallsign] load failed ' + (e instanceof Error ? e.message : String(e)),
    );
    return '';
  }
}

/** Persist the normalized callsign for this endpoint; empty input clears it. */
export function saveMeshcomOperatorCallsign(identityId: string, callsign: string): void {
  if (!identityId.trim()) return;
  try {
    const key = meshcomOperatorCallsignStorageKey(identityId);
    const normalized = normalizeMeshcomCallsign(callsign);
    if (normalized) {
      localStorage.setItem(key, normalized);
    } else {
      localStorage.removeItem(key);
    }
  } catch (e) {
    console.debug(
      '[meshcomOperatorCallsign] save failed ' + (e instanceof Error ? e.message : String(e)),
    );
  }
}

export function resetMeshcomOperatorCallsignForTests(): void {
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(MESHCOM_OPERATOR_CALLSIGN_KEY_PREFIX)) keys.push(key);
    }
    for (const key of keys) localStorage.removeItem(key);
  } catch {
    // catch-no-log-ok test helper
  }
}
