import type { MeshProfileId } from '@/shared/hobbyistGapsContracts';
import { MESH_PROFILE_DEFAULT_ID } from '@/shared/meshProfileIdentityIds';

import { getMeshProfileState } from './meshProfiles/meshProfileStore';

/**
 * Node ids the user explicitly deleted from the MeshCore contact list.
 * Prevents `mergeMeshcoreChatStubNodes` / store upserts from resurrecting them until the
 * radio re-adds the contact (or the set is cleared via `clearMeshcoreLocallyDeletedContact`
 * when a live `getContacts` / `fromRadio` apply includes the id).
 *
 * Persisted in localStorage so tombstones survive renderer restart before hydration. Each mesh
 * profile has its own set: another profile can still have the contact.
 *
 * The plain key is from versions with one set for all profiles. It is only read: a profile that has
 * no set of its own yet starts from it, or the contacts deleted there would come back. A new profile
 * gets an empty set (`startMeshcoreLocallyDeletedContacts`).
 */
const STORAGE_KEY = 'mesh-client:meshcoreLocallyDeletedContacts';

/** Valid MeshCore contact node ids are uint32 in 1..=0xffffffff (not zero). */
const MAX_MESHCORE_NODE_ID = 0xffffffff;

const locallyDeletedByStorageKey = new Map<string, Set<number>>();

function activeProfileId(): MeshProfileId | null {
  return getMeshProfileState().activeProfileId;
}

function profileStorageKey(profileId: MeshProfileId | null): string {
  return `${STORAGE_KEY}:${profileId ?? MESH_PROFILE_DEFAULT_ID}`;
}

function isValidMeshcoreTombstoneId(id: unknown): id is number {
  return typeof id === 'number' && Number.isInteger(id) && id >= 1 && id <= MAX_MESHCORE_NODE_ID;
}

function persistLocallyDeleted(profileId: MeshProfileId | null): void {
  try {
    // An empty set is saved too, or the next start would read the plain key again.
    const ids = [...restoreMeshcoreLocallyDeletedContactsFromStorage(profileId)];
    localStorage.setItem(profileStorageKey(profileId), JSON.stringify(ids));
  } catch (e) {
    console.debug('[meshcoreLocallyDeletedContacts] persist failed', e);
  }
}

/** The tombstones of a mesh profile (the active one by default), read from localStorage once. */
export function restoreMeshcoreLocallyDeletedContactsFromStorage(
  profileId = activeProfileId(),
): Set<number> {
  const key = profileStorageKey(profileId);
  const restored = locallyDeletedByStorageKey.get(key);
  if (restored) return restored;
  const locallyDeleted = new Set<number>();
  locallyDeletedByStorageKey.set(key, locallyDeleted);
  try {
    const raw = localStorage.getItem(key) ?? localStorage.getItem(STORAGE_KEY);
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

/** Call this once for a mesh profile that was just created: nothing is deleted on it yet. */
export function startMeshcoreLocallyDeletedContacts(profileId: MeshProfileId): void {
  locallyDeletedByStorageKey.set(profileStorageKey(profileId), new Set());
  persistLocallyDeleted(profileId);
}

export function markMeshcoreLocallyDeletedContact(nodeId: number): void {
  if (isValidMeshcoreTombstoneId(nodeId)) {
    restoreMeshcoreLocallyDeletedContactsFromStorage().add(nodeId);
    persistLocallyDeleted(activeProfileId());
  }
}

/** Pass the profile when the mark was made before an await: another one can be active by now. */
export function clearMeshcoreLocallyDeletedContact(
  nodeId: number,
  profileId = activeProfileId(),
): void {
  if (isValidMeshcoreTombstoneId(nodeId)) {
    restoreMeshcoreLocallyDeletedContactsFromStorage(profileId).delete(nodeId);
    persistLocallyDeleted(profileId);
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

/** Test helper — clears the in-memory deleted sets and their storage. */
export function resetMeshcoreLocallyDeletedContactsForTests(): void {
  const keys = [STORAGE_KEY, ...locallyDeletedByStorageKey.keys()];
  locallyDeletedByStorageKey.clear();
  try {
    for (const key of keys) localStorage.removeItem(key);
  } catch (e: unknown) {
    console.debug('[renderer/lib/meshcoreLocallyDeletedContacts] catch:', e);
  }
}
