import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  cancelMeshcoreRadioRemoves,
  checkListedMeshcoreContact,
  clearMeshcoreLocallyDeletedContact,
  filterOutMeshcoreLocallyDeletedContacts,
  finishMeshcoreContactList,
  finishMeshcoreRadioRemove,
  isMeshcoreLocallyDeletedContact,
  markMeshcoreLocallyDeletedContact,
  meshcoreContactListOrigin,
  requestMeshcoreRadioRemove,
  resetMeshcoreLocallyDeletedContactsForTests,
  restoreMeshcoreLocallyDeletedContactsFromStorage,
  shouldApplyMeshcoreContact,
} from './meshcoreLocallyDeletedContacts';
import { setMeshProfileState } from './meshProfiles/meshProfileStore';

/** What localStorage holds; `restart` keeps it. */
let store: Map<string, string>;

function stubLocalStorage(): void {
  store = new Map();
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

/** Cold start: wipe memory, keep storage. */
function restart(): void {
  const saved = [...store];
  resetMeshcoreLocallyDeletedContactsForTests();
  for (const [key, value] of saved) store.set(key, value);
}

/** Which of the contacts 0x11, 0x22 and 0x33 count as deleted on a mesh profile. */
function deletedOn(activeProfileId: string): number[] {
  setMeshProfileState({ activeProfileId });
  return [0x11, 0x22, 0x33].filter((id) => isMeshcoreLocallyDeletedContact(id));
}

/** What happens to contact 0x11 when a radio lists it on a mesh profile. */
function listedOn(profileId: string, radioId = 0x99): string {
  return checkListedMeshcoreContact(0x11, meshcoreContactListOrigin(radioId), profileId);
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
    expect({ home: deletedOn('home'), travel: deletedOn('travel') }).toEqual({
      home: [0x11],
      travel: [0x22, 0x33],
    });

    restart();

    expect({ home: deletedOn('home'), travel: deletedOn('travel') }).toEqual({
      home: [0x11],
      travel: [0x22, 0x33],
    });
  });

  it('remembers a Remove for the radio of its mesh profile across a restart, until it is done', () => {
    setMeshProfileState({ activeProfileId: 'travel' });
    finishMeshcoreContactList(meshcoreContactListOrigin(0x99), true, 'travel');
    restart();
    markMeshcoreLocallyDeletedContact(0x11);
    requestMeshcoreRadioRemove(0x11);
    restart();
    expect({
      home: listedOn('home'),
      travel: listedOn('travel'),
      otherRadio: listedOn('travel', 0x77),
    }).toEqual({ home: 'keep', travel: 'remove', otherRadio: 'keep' });

    finishMeshcoreRadioRemove(0x11, 0x99, 'travel');
    restart();

    expect({ listed: listedOn('travel'), deleted: deletedOn('travel') }).toEqual({
      listed: 'keep',
      deleted: [0x11],
    });
  });

  it('forgets the Remove of one contact across a restart, and leaves it hidden', () => {
    markMeshcoreLocallyDeletedContact(0x11);
    requestMeshcoreRadioRemove(0x11, 0x99);
    requestMeshcoreRadioRemove(0x22, 0x99);
    cancelMeshcoreRadioRemoves(0x11);
    restart();

    const other = checkListedMeshcoreContact(0x22, meshcoreContactListOrigin(0x99), 'home');
    expect({ listed: listedOn('home'), other, deleted: deletedOn('home') }).toEqual({
      listed: 'keep',
      other: 'remove',
      deleted: [0x11],
    });
  });

  it('removes nothing from a radio for a damaged record', () => {
    localStorage.setItem('mesh-client:meshcoreRadioRemoves:home', '{"pending":');
    expect(listedOn('home')).toBe('keep');
  });

  describe('with the contacts deleted in a version that had one set for all profiles', () => {
    beforeEach(() => {
      localStorage.setItem('mesh-client:meshcoreLocallyDeletedContacts', JSON.stringify([0x11]));
    });

    it('leaves them on a radio that has them', () => {
      expect({ deleted: deletedOn('home'), listed: listedOn('home') }).toEqual({
        deleted: [0x11],
        listed: 'keep',
      });
    });

    it('keeps them deleted on every profile', () => {
      expect({ home: deletedOn('home'), travel: deletedOn('travel') }).toEqual({
        home: [0x11],
        travel: [0x11],
      });
    });

    it('does not bring one back that a radio of the profile listed again', () => {
      setMeshProfileState({ activeProfileId: 'travel' });
      clearMeshcoreLocallyDeletedContact(0x11);

      restart();

      expect({ home: deletedOn('home'), travel: deletedOn('travel') }).toEqual({
        home: [0x11],
        travel: [],
      });
    });

    it('does not add one deleted on Home later to a profile that is opened after that', () => {
      setMeshProfileState({ activeProfileId: 'home' });
      markMeshcoreLocallyDeletedContact(0x22);

      expect(deletedOn('travel')).toEqual([0x11]);
      restart();
      expect({ home: deletedOn('home'), travel: deletedOn('travel') }).toEqual({
        home: [0x11, 0x22],
        travel: [0x11],
      });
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
    restart();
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
