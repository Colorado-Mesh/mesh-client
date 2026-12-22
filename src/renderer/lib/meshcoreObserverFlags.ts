import { isRecord } from './mqttFeedStorage';
import { parseStoredJson } from './parseStoredJson';

export const MESHCORE_OBSERVER_STORAGE_KEY = 'mesh-client:meshcoreObserver';

/** Fired after the observer settings were saved or swapped with a mesh profile. */
export const MESHCORE_OBSERVER_CHANGED_EVENT = 'mesh-client:meshcore-observer-changed';

export function readStoredMeshcoreObserver(): Record<string, unknown> | null {
  const parsed = parseStoredJson<unknown>(
    localStorage.getItem(MESHCORE_OBSERVER_STORAGE_KEY),
    'readStoredMeshcoreObserver',
  );
  return isRecord(parsed) ? parsed : null;
}

/** Startup probe that keeps the observer itself out of the App chunk. Off unless stored as on. */
export function isMeshcoreObserverEnabled(): boolean {
  return readStoredMeshcoreObserver()?.enabled === true;
}
