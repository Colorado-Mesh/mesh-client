import { MESH_PROFILE_DEFAULT_ID } from '@/shared/meshProfileIdentityIds';

import { getMeshProfileState } from './meshProfiles/meshProfileStore';

/**
 * Node ids the user explicitly deleted from the MeshCore contact list.
 * Prevents `mergeMeshcoreChatStubNodes` / store upserts from resurrecting them until the
 * radio re-adds the contact (or the set is cleared via `clearMeshcoreLocallyDeletedContact`
 * when a live `getContacts` / `fromRadio` apply includes the id).
 *
 * Persisted in localStorage so tombstones survive renderer restart before hydration. Each mesh
 * profile has its own set: another profile can still have the contact. Home keeps the plain key.
 */
const STORAGE_KEY = 'mesh-client:meshcoreLocallyDeletedContacts';

/** Valid MeshCore contact node ids are uint32 in 1..=0xffffffff (not zero). */
const MAX_MESHCORE_NODE_ID = 0xffffffff;

const locallyDeletedByStorageKey = new Map<string, Set<number>>();

function activeProfileStorageKey(): string {
  const profileId = getMeshProfileState().activeProfileId ?? MESH_PROFILE_DEFAULT_ID;
  return profileId === MESH_PROFILE_DEFAULT_ID ? STORAGE_KEY : `${STORAGE_KEY}:${profileId}`;
}

function isValidMeshcoreTombstoneId(id: unknown): id is number {
  return typeof id === 'number' && Number.isInteger(id) && id >= 1 && id <= MAX_MESHCORE_NODE_ID;
}

function persistLocallyDeleted(): void {
  try {
    const key = activeProfileStorageKey();
    const ids = [...restoreMeshcoreLocallyDeletedContactsFromStorage()];
    if (ids.length === 0) {
      localStorage.removeItem(key);
      return;
    }
    localStorage.setItem(key, JSON.stringify(ids));
  } catch (e) {
    console.debug('[meshcoreLocallyDeletedContacts] persist failed', e);
  }
}

/** The active mesh profile's tombstones, read from localStorage once. */
export function restoreMeshcoreLocallyDeletedContactsFromStorage(): Set<number> {
  const key = activeProfileStorageKey();
  const restored = locallyDeletedByStorageKey.get(key);
  if (restored) return restored;
  const locallyDeleted = new Set<number>();
  locallyDeletedByStorageKey.set(key, locallyDeleted);
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return locallyDeleted;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return locallyDeleted;
    for (const id of parsed) {
      if (isValidMeshcoreTombstoneId(id)) {
        locallyDeleted.add(id);
      }
    }
  } catch (e) {
    console.debug('[meshcoreLocallyDeletedContacts] restore failed', e);
  }
  return locallyDeleted;
}

export function markMeshcoreLocallyDeletedContact(nodeId: number): void {
  if (isValidMeshcoreTombstoneId(nodeId)) {
    restoreMeshcoreLocallyDeletedContactsFromStorage().add(nodeId);
    persistLocallyDeleted();
  }
}

export function clearMeshcoreLocallyDeletedContact(nodeId: number): void {
  if (isValidMeshcoreTombstoneId(nodeId)) {
    restoreMeshcoreLocallyDeletedContactsFromStorage().delete(nodeId);
    persistLocallyDeleted();
  }
}

export function isMeshcoreLocallyDeletedContact(nodeId: number): boolean {
  return (
    isValidMeshcoreTombstoneId(nodeId) &&
    restoreMeshcoreLocallyDeletedContactsFromStorage().has(nodeId)
  );
}

/** True when UI/DB upsert paths may apply this contact id (not user-tombstoned). */
export function shouldApplyMeshcoreContact(nodeId: number): boolean {
  return nodeId > 0 && !isMeshcoreLocallyDeletedContact(nodeId);
}

export function filterOutMeshcoreLocallyDeletedContacts<T>(nodes: Map<number, T>): Map<number, T> {
  const locallyDeleted = restoreMeshcoreLocallyDeletedContactsFromStorage();
  if (locallyDeleted.size === 0) return nodes;
  let changed = false;
  for (const id of locallyDeleted) {
    if (nodes.has(id)) {
      changed = true;
      break;
    }
  }
  if (!changed) return nodes;
  const next = new Map(nodes);
  for (const id of locallyDeleted) {
    next.delete(id);
  }
  return next;
}

/** Test helper — clears the in-memory deleted sets and Home's storage. */
export function resetMeshcoreLocallyDeletedContactsForTests(): void {
  locallyDeletedByStorageKey.clear();
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch (e: unknown) {
    console.debug('[renderer/lib/meshcoreLocallyDeletedContacts] catch:', e);
  }
}
