/**
 * Durable MeshCom operator callsign.
 *
 * EXTUDP / KISS connections never read firmware settings, so the app otherwise has no way to
 * learn `operatorCallsign` / `myNodeNum` until an own-TX echo arrives. Persisting the callsign the
 * user applied via Radio → Device User / Identity (`--setcall`) lets every connect resolve self
 * before the first send, so own bubbles render on the right and own echoes are filtered.
 *
 * Non-secret: a callsign is public station identity, not a credential.
 */

import { normalizeMeshcomCallsign } from './meshcomCallsign';

export const MESHCOM_OPERATOR_CALLSIGN_STORAGE_KEY = 'meshcom:operator-callsign';

export function loadMeshcomOperatorCallsign(): string {
  try {
    return normalizeMeshcomCallsign(
      localStorage.getItem(MESHCOM_OPERATOR_CALLSIGN_STORAGE_KEY) ?? '',
    );
  } catch (e) {
    console.debug(
      '[meshcomOperatorCallsign] load failed ' + (e instanceof Error ? e.message : String(e)),
    );
    return '';
  }
}

/** Persist the normalized callsign; empty input clears it. */
export function saveMeshcomOperatorCallsign(callsign: string): void {
  try {
    const normalized = normalizeMeshcomCallsign(callsign);
    if (normalized) {
      localStorage.setItem(MESHCOM_OPERATOR_CALLSIGN_STORAGE_KEY, normalized);
    } else {
      localStorage.removeItem(MESHCOM_OPERATOR_CALLSIGN_STORAGE_KEY);
    }
  } catch (e) {
    console.debug(
      '[meshcomOperatorCallsign] save failed ' + (e instanceof Error ? e.message : String(e)),
    );
  }
}

export function resetMeshcomOperatorCallsignForTests(): void {
  try {
    localStorage.removeItem(MESHCOM_OPERATOR_CALLSIGN_STORAGE_KEY);
  } catch {
    // catch-no-log-ok test helper
  }
}
