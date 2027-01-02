import type { MeshProfileId } from '@/shared/hobbyistGapsContracts';
import { MESH_PROFILE_DEFAULT_ID } from '@/shared/meshProfileIdentityIds';

import { getMeshProfileState } from './meshProfiles/meshProfileStore';

/**
 * Node ids the user explicitly deleted from the MeshCore contact list.
 * Prevents `mergeMeshcoreChatStubNodes` / store upserts from resurrecting them until the
 * contact is heard again or a radio lists it although it has nothing left to remove (`RadioRemoves`).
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

const RADIO_REMOVES_KEY = 'mesh-client:meshcoreRadioRemoves';

/**
 * The Removes of a mesh profile that a radio still has to carry out. They are kept apart from the
 * marks: a mark alone, such as one from an older version, never deletes a contact from a radio.
 */
interface RadioRemoves {
  /** `<node id of the radio>:<node id of the contact>`; radio 0 is the next one that syncs. */
  pending: Set<string>;
  /** The radio that synced last. */
  lastRadio: number;
}

const radioRemovesByStorageKey = new Map<string, RadioRemoves>();

/** A contact list: from which radio, when it was requested, and for which mesh profile. */
export interface MeshcoreContactListOrigin {
  radioId: number;
  requestedAt: number;
  /** Another profile can be active when the list arrives. */
  profileId: MeshProfileId | null;
}

/** Counts contact list requests and Removes, to see which of them came first. */
let eventCount = 0;
/**
 * When a radio was asked last to remove a contact, or has removed it, with the keys of
 * `RadioRemoves.pending`. A radio handles one command after the other, so a list that was requested
 * after the Remove was sent shows whether the radio carried it out.
 */
const removedAt = new Map<string, number>();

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

function radioRemovesStorageKey(profileId: MeshProfileId | null): string {
  return `${RADIO_REMOVES_KEY}:${profileId ?? MESH_PROFILE_DEFAULT_ID}`;
}

function radioRemovesOf(profileId: MeshProfileId | null): RadioRemoves {
  const key = radioRemovesStorageKey(profileId);
  const known = radioRemovesByStorageKey.get(key);
  if (known) return known;
  const removes: RadioRemoves = { pending: new Set(), lastRadio: 0 };
  radioRemovesByStorageKey.set(key, removes);
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? '{}') as {
      pending?: string[];
      lastRadio?: number;
    };
    removes.pending = new Set(saved.pending);
    removes.lastRadio = saved.lastRadio ?? 0;
  } catch (e: unknown) {
    console.debug('[meshcoreLocallyDeletedContacts] restore radio removes failed', e);
  }
  return removes;
}

function saveRadioRemoves(profileId: MeshProfileId | null): void {
  const { pending, lastRadio } = radioRemovesOf(profileId);
  try {
    localStorage.setItem(
      radioRemovesStorageKey(profileId),
      JSON.stringify({ pending: [...pending], lastRadio }),
    );
  } catch (e: unknown) {
    console.debug('[meshcoreLocallyDeletedContacts] save radio removes failed', e);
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

/**
 * `radioId` still has to remove this contact. Without a connected radio leave `radioId` out: then
 * the radio that synced last is meant.
 */
export function requestMeshcoreRadioRemove(nodeId: number, radioId?: number): void {
  const profileId = activeProfileId();
  const removes = radioRemovesOf(profileId);
  const entry = `${radioId ?? removes.lastRadio}:${nodeId}`;
  removes.pending.add(entry);
  saveRadioRemoves(profileId);
  removedAt.set(entry, ++eventCount);
}

/**
 * Takes a Remove back. Pass the profile when the mark was made before an await: another one can be
 * active by now.
 */
export function clearMeshcoreLocallyDeletedContact(
  nodeId: number,
  profileId = activeProfileId(),
): void {
  if (isValidMeshcoreTombstoneId(nodeId)) {
    showMeshcoreLocallyDeletedContact(nodeId, profileId);
    for (const entry of removedAt.keys()) {
      if (entry.endsWith(`:${nodeId}`)) removedAt.delete(entry);
    }
    cancelMeshcoreRadioRemoves(nodeId, profileId);
  }
}

/**
 * The user wants a contact after all, so no radio has to remove it any more. A contact that is
 * hidden stays hidden until a radio lists it or hears it.
 */
export function cancelMeshcoreRadioRemoves(nodeId: number, profileId = activeProfileId()): void {
  const { pending } = radioRemovesOf(profileId);
  for (const entry of pending) {
    if (!entry.endsWith(`:${nodeId}`)) continue;
    pending.delete(entry);
    saveRadioRemoves(profileId);
  }
}

/** Shows a removed contact again. A Remove that a radio still has to carry out stays. */
export function showMeshcoreLocallyDeletedContact(
  nodeId: number,
  profileId = activeProfileId(),
): void {
  if (restoreMeshcoreLocallyDeletedContactsFromStorage(profileId).delete(nodeId)) {
    persistLocallyDeleted(profileId);
  }
}

/** Call it right before a contact list is requested from a radio. */
export function meshcoreContactListOrigin(radioId: number): MeshcoreContactListOrigin {
  return { radioId, requestedAt: ++eventCount, profileId: activeProfileId() };
}

/** Call it right before a radio is asked to remove a contact. */
export function startMeshcoreRadioRemove(nodeId: number, radioId: number): void {
  removedAt.set(`${radioId}:${nodeId}`, ++eventCount);
}

/** Whether a contact was removed from the radio of a list after the list was requested. */
function isRemovedAfterList(nodeId: number, list: MeshcoreContactListOrigin): boolean {
  return [list.radioId, 0].some(
    (radioId) => (removedAt.get(`${radioId}:${nodeId}`) ?? 0) > list.requestedAt,
  );
}

/**
 * What to do with a contact in the list of a radio:
 * - `stale`: it was removed after the list was requested.
 * - `remove`: the radio still has to remove it.
 * - `keep`: it is on the radio. If it was removed before, somebody added it again.
 */
export function checkListedMeshcoreContact(
  nodeId: number,
  list: MeshcoreContactListOrigin,
  profileId: MeshProfileId | null,
): 'stale' | 'remove' | 'keep' {
  const { pending } = radioRemovesOf(profileId);
  if (isRemovedAfterList(nodeId, list)) return 'stale';
  return pending.has(`${list.radioId}:${nodeId}`) || pending.has(`0:${nodeId}`) ? 'remove' : 'keep';
}

/** A radio has removed a contact, or did not have it. */
export function finishMeshcoreRadioRemove(
  nodeId: number,
  radioId: number,
  profileId: MeshProfileId | null,
): void {
  const { pending } = radioRemovesOf(profileId);
  pending.delete(`${radioId}:${nodeId}`);
  pending.delete(`0:${nodeId}`);
  saveRadioRemoves(profileId);
  // A list that is on its way can hold the rest of one that was requested before the Remove.
  removedAt.set(`${radioId}:${nodeId}`, ++eventCount);
}

/**
 * Call it after the contacts of a list were checked. A Remove that is left from before a complete
 * list is for a contact that this radio does not have.
 */
export function finishMeshcoreContactList(
  list: MeshcoreContactListOrigin,
  complete: boolean,
  profileId: MeshProfileId | null,
): void {
  const removes = radioRemovesOf(profileId);
  for (const entry of removes.pending) {
    const [radioId, nodeId] = entry.split(':').map(Number);
    const ofThisRadio = radioId === list.radioId || radioId === 0;
    if (complete && ofThisRadio && !isRemovedAfterList(nodeId, list)) removes.pending.delete(entry);
  }
  removes.lastRadio = list.radioId;
  saveRadioRemoves(profileId);
}

/** Pass the profile when you ask after an await: another one can be active by now. */
export function isMeshcoreLocallyDeletedContact(
  nodeId: number,
  profileId = activeProfileId(),
): boolean {
  return (
    isValidMeshcoreTombstoneId(nodeId) &&
    restoreMeshcoreLocallyDeletedContactsFromStorage(profileId).has(nodeId)
  );
}

/** True when UI/DB upsert paths may apply this contact id (not user-tombstoned). */
export function shouldApplyMeshcoreContact(nodeId: number, profileId = activeProfileId()): boolean {
  return nodeId > 0 && !isMeshcoreLocallyDeletedContact(nodeId, profileId);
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
  const keys = [
    STORAGE_KEY,
    ...locallyDeletedByStorageKey.keys(),
    ...radioRemovesByStorageKey.keys(),
  ];
  locallyDeletedByStorageKey.clear();
  radioRemovesByStorageKey.clear();
  removedAt.clear();
  try {
    for (const key of keys) localStorage.removeItem(key);
  } catch (e: unknown) {
    console.debug('[renderer/lib/meshcoreLocallyDeletedContacts] catch:', e);
  }
}
