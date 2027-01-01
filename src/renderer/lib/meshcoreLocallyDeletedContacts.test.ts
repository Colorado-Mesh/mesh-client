import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  clearMeshcoreLocallyDeletedContact,
  filterOutMeshcoreLocallyDeletedContacts,
  isMeshcoreLocallyDeletedContact,
  markMeshcoreLocallyDeletedContact,
  resetMeshcoreLocallyDeletedContactsForTests,
  restoreMeshcoreLocallyDeletedContactsFromStorage,
  shouldApplyMeshcoreContact,
} from './meshcoreLocallyDeletedContacts';
import { setMeshProfileState } from './meshProfiles/meshProfileStore';

function stubLocalStorage(): void {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
    key: () => null,
    get length() {
      return store.size;
    },
  } satisfies Storage);
}

describe('meshcoreLocallyDeletedContacts', () => {
  beforeEach(() => {
    stubLocalStorage();
    resetMeshcoreLocallyDeletedContactsForTests();
  });

  afterEach(() => {
    setMeshProfileState({ activeProfileId: null });
  });

  it('keeps the deleted contacts of each mesh profile apart, also across a restart', () => {
    setMeshProfileState({ activeProfileId: 'home' });
    markMeshcoreLocallyDeletedContact(0x11);
    setMeshProfileState({ activeProfileId: 'travel' });
    markMeshcoreLocallyDeletedContact(0x22);
    markMeshcoreLocallyDeletedContact(0x33);
    const deletedOn = (activeProfileId: string) => {
      setMeshProfileState({ activeProfileId });
      return [0x11, 0x22, 0x33].filter(isMeshcoreLocallyDeletedContact);
    };
    expect({ home: deletedOn('home'), travel: deletedOn('travel') }).toEqual({
      home: [0x11],
      travel: [0x22, 0x33],
    });

    // Cold start: wipe memory, keep storage. The reset also empties Home's key.
    const saved = localStorage.getItem('mesh-client:meshcoreLocallyDeletedContacts');
    resetMeshcoreLocallyDeletedContactsForTests();
    localStorage.setItem('mesh-client:meshcoreLocallyDeletedContacts', saved!);

    expect({ home: deletedOn('home'), travel: deletedOn('travel') }).toEqual({
      home: [0x11],
      travel: [0x22, 0x33],
    });
  });

  it('tracks and filters deleted contact ids', () => {
    markMeshcoreLocallyDeletedContact(0xabc);
    expect(isMeshcoreLocallyDeletedContact(0xabc)).toBe(true);
    expect(shouldApplyMeshcoreContact(0xabc)).toBe(false);
    expect(shouldApplyMeshcoreContact(0xdef)).toBe(true);
    const nodes = new Map([
      [0xabc, { name: 'gone' }],
      [0xdef, { name: 'keep' }],
    ]);
    const filtered = filterOutMeshcoreLocallyDeletedContacts(nodes);
    expect(filtered.has(0xabc)).toBe(false);
    expect(filtered.get(0xdef)?.name).toBe('keep');
    clearMeshcoreLocallyDeletedContact(0xabc);
    expect(isMeshcoreLocallyDeletedContact(0xabc)).toBe(false);
  });

  it('persists tombstones across restart so stale messages cannot recreate contacts', () => {
    markMeshcoreLocallyDeletedContact(0x3456789a);
    const saved = localStorage.getItem('mesh-client:meshcoreLocallyDeletedContacts');
    expect(saved).toBeTruthy();
    // Simulate cold start: wipe memory, keep storage.
    resetMeshcoreLocallyDeletedContactsForTests();
    localStorage.setItem('mesh-client:meshcoreLocallyDeletedContacts', saved!);
    restoreMeshcoreLocallyDeletedContactsFromStorage();
    expect(shouldApplyMeshcoreContact(0x3456789a)).toBe(false);
    const stubbed = filterOutMeshcoreLocallyDeletedContacts(
      new Map([[0x3456789a, { name: 'stale-from-message' }]]),
    );
    expect(stubbed.has(0x3456789a)).toBe(false);
  });

  it('rejects decimal, zero, negative, and out-of-range ids on restore', () => {
    localStorage.setItem(
      'mesh-client:meshcoreLocallyDeletedContacts',
      JSON.stringify([0, -1, 1.5, 0x100000000, '123', 0xabc]),
    );
    restoreMeshcoreLocallyDeletedContactsFromStorage();
    expect(isMeshcoreLocallyDeletedContact(0)).toBe(false);
    expect(isMeshcoreLocallyDeletedContact(-1)).toBe(false);
    expect(isMeshcoreLocallyDeletedContact(1)).toBe(false);
    expect(isMeshcoreLocallyDeletedContact(1.5)).toBe(false);
    expect(isMeshcoreLocallyDeletedContact(0x100000000)).toBe(false);
    expect(isMeshcoreLocallyDeletedContact(0xabc)).toBe(true);
  });
});
