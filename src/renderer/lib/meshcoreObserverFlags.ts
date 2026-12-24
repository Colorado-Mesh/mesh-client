import { isRecord } from './mqttFeedStorage';
import { parseStoredJson } from './parseStoredJson';

export const MESHCORE_OBSERVER_STORAGE_KEY = 'mesh-client:meshcoreObserver';

/**
 * Sidecar key for analyzers past the 3-analyzer rollback limit. Older builds read only the first
 * three entries of {@link MESHCORE_OBSERVER_STORAGE_KEY} and rewrite that record without knowing
 * this key, so downgrading and re-upgrading preserves the full selection.
 */
export const MESHCORE_OBSERVER_OVERFLOW_STORAGE_KEY = 'mesh-client:meshcoreObserverOverflow';

/** Fired after the observer settings were saved or swapped with a mesh profile. */
export const MESHCORE_OBSERVER_CHANGED_EVENT = 'mesh-client:meshcore-observer-changed';

interface MeshcoreObserverChangedDetail {
  /** Profile whose observer record was rebound before the active-profile store catches up. */
  profileId?: string;
}

export function dispatchMeshcoreObserverChanged(profileId?: string): void {
  window.dispatchEvent(
    profileId
      ? new CustomEvent<MeshcoreObserverChangedDetail>(MESHCORE_OBSERVER_CHANGED_EVENT, {
          detail: { profileId },
        })
      : new Event(MESHCORE_OBSERVER_CHANGED_EVENT),
  );
}

export function meshcoreObserverProfileIdFromEvent(event: Event): string | undefined {
  const detail = (event as CustomEvent<unknown>).detail;
  if (!detail || typeof detail !== 'object') return undefined;
  const raw = (detail as Partial<MeshcoreObserverChangedDetail>).profileId;
  return typeof raw === 'string' && raw.trim() ? raw.trim() : undefined;
}

export function readStoredMeshcoreObserver(): Record<string, unknown> | null {
  const parsed = parseStoredJson<unknown>(
    localStorage.getItem(MESHCORE_OBSERVER_STORAGE_KEY),
    'readStoredMeshcoreObserver',
  );
  return isRecord(parsed) ? parsed : null;
}

export function readStoredMeshcoreObserverOverflowDocument(): Record<string, unknown> | null {
  const parsed = parseStoredJson<unknown>(
    localStorage.getItem(MESHCORE_OBSERVER_OVERFLOW_STORAGE_KEY),
    'readStoredMeshcoreObserverOverflowDocument',
  );
  return isRecord(parsed) ? parsed : null;
}

/** Startup probe that keeps the observer itself out of the App chunk. Off unless stored as on. */
export function isMeshcoreObserverEnabled(): boolean {
  return readStoredMeshcoreObserver()?.enabled === true;
}
