import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { MeshCoreContactRaw } from '../../lib/meshcore/meshcoreHookTypes';
import { getMeshcoreContacts } from '../../lib/meshcore/meshcoreInitContacts';
import {
  checkListedMeshcoreContact,
  clearMeshcoreLocallyDeletedContact,
  isMeshcoreLocallyDeletedContact,
  markMeshcoreLocallyDeletedContact,
  meshcoreContactListOrigin,
  requestMeshcoreRadioRemove,
  resetMeshcoreLocallyDeletedContactsForTests,
  showMeshcoreLocallyDeletedContact,
} from '../../lib/meshcoreLocallyDeletedContacts';
import { pubkeyToNodeId } from '../../lib/meshcoreUtils';
import { setMeshProfileState } from '../../lib/meshProfiles/meshProfileStore';
import {
  removeMeshcoreContactFromRadio,
  retryRadioRemoveDeletedContacts,
} from './meshcoreHookPreamble';

const RADIO = 0x1001;
const OTHER_RADIO = 0x2002;
const listNow = (radioId = RADIO) => meshcoreContactListOrigin(radioId);

function contact(seed: number): MeshCoreContactRaw {
  const publicKey = new Uint8Array(32);
  for (let i = 0; i < publicKey.length; i++) publicKey[i] = (seed + i * 7) & 0xff;
  return {
    publicKey,
    type: 1,
    advName: `Node-${seed}`,
    lastAdvert: 0,
    advLat: 0,
    advLon: 0,
    flags: 0,
  };
}

/** The list that the app gets from a radio with these contacts when no frame is lost. */
const completeList = (...contacts: MeshCoreContactRaw[]) =>
  getMeshcoreContacts({
    on: (_event, cb) => {
      cb({ count: contacts.length });
    },
    off: vi.fn(),
    getContacts: () => Promise.resolve(contacts),
  });
const emptyList = () => completeList();

/** What the app does when the user removes a contact. */
function removeInApp(nodeId: number, radioId?: number): void {
  markMeshcoreLocallyDeletedContact(nodeId);
  requestMeshcoreRadioRemove(nodeId, radioId);
}

describe('retryRadioRemoveDeletedContacts', () => {
  beforeEach(() => {
    resetMeshcoreLocallyDeletedContactsForTests();
  });

  afterEach(() => {
    vi.useRealTimers();
    setMeshProfileState({ activeProfileId: null });
    resetMeshcoreLocallyDeletedContactsForTests();
  });

  it('drops a tombstoned contact when radio removal succeeds', async () => {
    const kept = contact(0x11);
    const deleted = contact(0x22);
    removeInApp(pubkeyToNodeId(deleted.publicKey));
    const removeContact = vi.fn().mockResolvedValue(undefined);

    const result = await retryRadioRemoveDeletedContacts(
      { removeContact },
      [kept, deleted],
      listNow(),
    );

    expect(removeContact).toHaveBeenCalledTimes(1);
    expect(removeContact).toHaveBeenCalledWith(deleted.publicKey);
    expect(result).toEqual([kept]);
  });

  it('keeps a tombstoned contact when radio removal fails (radio stays authority)', async () => {
    const deleted = contact(0x33);
    removeInApp(pubkeyToNodeId(deleted.publicKey));
    const removeContact = vi.fn().mockRejectedValue(new Error('offline'));
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    const result = await retryRadioRemoveDeletedContacts({ removeContact }, [deleted], listNow());

    expect(removeContact).toHaveBeenCalledTimes(1);
    expect(result).toEqual([deleted]);
  });

  it('never calls removeContact for contacts that are not tombstoned', async () => {
    const removeContact = vi.fn().mockResolvedValue(undefined);
    const contacts = [contact(0x44), contact(0x55)];

    const result = await retryRadioRemoveDeletedContacts({ removeContact }, contacts, listNow());

    expect(removeContact).not.toHaveBeenCalled();
    expect(result).toEqual(contacts);
  });

  const deleted = contact(0x22);
  const deletedId = pubkeyToNodeId(deleted.publicKey);
  const radioThatRemoves = () => ({ removeContact: vi.fn(() => Promise.resolve()) });

  it.each([
    { title: 'this radio', radioId: RADIO },
    { title: 'any radio', radioId: undefined },
  ])(
    'removes a contact from $title once; listed later, it was added again',
    async ({ radioId }) => {
      removeInApp(deletedId, radioId);
      const conn = radioThatRemoves();
      await retryRadioRemoveDeletedContacts(conn, [deleted], listNow());
      expect(isMeshcoreLocallyDeletedContact(deletedId)).toBe(true);

      const result = await retryRadioRemoveDeletedContacts(conn, [deleted], listNow());

      expect(result).toEqual([deleted]);
      expect(conn.removeContact).toHaveBeenCalledTimes(1);
      expect(isMeshcoreLocallyDeletedContact(deletedId)).toBe(false);
    },
  );

  describe('saves a contact that it removes from the radio', () => {
    const save = vi.fn();

    beforeEach(() => {
      save.mockReset().mockResolvedValue(undefined);
      vi.stubGlobal('electronAPI', { db: { saveMeshcoreContact: save } });
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it('with its name and type when it was heard again, as the app only has its key', async () => {
      setMeshProfileState({ activeProfileId: 'trip' });
      removeInApp(deletedId, RADIO);
      showMeshcoreLocallyDeletedContact(deletedId);

      await retryRadioRemoveDeletedContacts(radioThatRemoves(), [deleted], listNow());

      expect(save).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          identity_id: 'mp:trip:mc',
          node_id: deletedId,
          adv_name: 'Node-34',
          contact_type: 1,
          on_radio: 0,
          create_only: true,
        }),
      );
    });

    it('also when a profile in which it is hidden is opened meanwhile', async () => {
      setMeshProfileState({ activeProfileId: 'home' });
      markMeshcoreLocallyDeletedContact(deletedId);
      setMeshProfileState({ activeProfileId: 'trip' });
      requestMeshcoreRadioRemove(deletedId, RADIO);
      const conn = radioThatRemoves();
      conn.removeContact.mockImplementation(() => {
        setMeshProfileState({ activeProfileId: 'home' });
        return Promise.resolve();
      });

      await retryRadioRemoveDeletedContacts(conn, [deleted], listNow());

      expect(save).toHaveBeenCalledWith(expect.objectContaining({ identity_id: 'mp:trip:mc' }));
    });

    it('not when it is hidden', async () => {
      removeInApp(deletedId, RADIO);

      await retryRadioRemoveDeletedContacts(radioThatRemoves(), [deleted], listNow());

      expect(save).not.toHaveBeenCalled();
    });

    it('and does not keep it in the list when that fails', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      save.mockRejectedValue(new Error('disk full'));
      removeInApp(deletedId, RADIO);
      showMeshcoreLocallyDeletedContact(deletedId);

      const list = await retryRadioRemoveDeletedContacts(radioThatRemoves(), [deleted], listNow());

      expect(list).toEqual([]);
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/mcL\d{4}.*disk full/));
    });
  });

  it('tries again at the next list when the radio did not answer', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    removeInApp(deletedId, RADIO);
    const silent = { removeContact: () => new Promise<void>(() => {}) };
    const failed = retryRadioRemoveDeletedContacts(silent, [deleted], listNow());
    await vi.advanceTimersByTimeAsync(25_000);
    await expect(failed).resolves.toEqual([deleted]);
    expect(isMeshcoreLocallyDeletedContact(deletedId)).toBe(true);

    const conn = radioThatRemoves();
    await expect(retryRadioRemoveDeletedContacts(conn, [deleted], listNow())).resolves.toEqual([]);
    expect(conn.removeContact).toHaveBeenCalledTimes(1);
  });

  it('leaves the contact on another radio, and still removes it from the right one', async () => {
    removeInApp(deletedId, RADIO);
    const other = radioThatRemoves();
    await expect(
      retryRadioRemoveDeletedContacts(other, [deleted], listNow(OTHER_RADIO)),
    ).resolves.toEqual([deleted]);
    expect(other.removeContact).not.toHaveBeenCalled();
    expect(isMeshcoreLocallyDeletedContact(deletedId)).toBe(false);

    const conn = radioThatRemoves();
    await expect(retryRadioRemoveDeletedContacts(conn, [deleted], listNow())).resolves.toEqual([]);
    expect(conn.removeContact).toHaveBeenCalledTimes(1);
  });

  it('means the radio that synced last when none is connected', async () => {
    const conn = radioThatRemoves();
    await retryRadioRemoveDeletedContacts(conn, await emptyList(), listNow());
    removeInApp(deletedId);

    await retryRadioRemoveDeletedContacts(conn, [deleted], listNow(OTHER_RADIO));
    expect(conn.removeContact).not.toHaveBeenCalled();
    await retryRadioRemoveDeletedContacts(conn, [deleted], listNow());
    expect(conn.removeContact).toHaveBeenCalledTimes(1);
  });

  it.each([
    { title: 'of a known radio', radioId: RADIO },
    { title: 'from before any radio synced', radioId: undefined },
  ])('asks for nothing when a list no longer has the contact ($title)', async ({ radioId }) => {
    removeInApp(deletedId, radioId);
    const conn = radioThatRemoves();

    await retryRadioRemoveDeletedContacts(conn, await emptyList(), listNow());
    await retryRadioRemoveDeletedContacts(conn, [deleted], listNow());

    expect(conn.removeContact).not.toHaveBeenCalled();
  });

  it.each([
    { title: 'of another radio', list: () => listNow(OTHER_RADIO) },
    { title: 'requested before the Remove', list: () => ({ ...listNow(), requestedAt: 0 }) },
  ])('still asks after a list without the contact $title', async ({ list }) => {
    removeInApp(deletedId, RADIO);
    const conn = radioThatRemoves();

    await retryRadioRemoveDeletedContacts(conn, await emptyList(), list());
    await retryRadioRemoveDeletedContacts(conn, [deleted], listNow());

    expect(conn.removeContact).toHaveBeenCalledTimes(1);
  });

  it('is done for the profile of the list, not for the one that is open now', async () => {
    setMeshProfileState({ activeProfileId: 'home' });
    removeInApp(deletedId, RADIO);
    const list = listNow();
    setMeshProfileState({ activeProfileId: 'travel' });

    const conn = radioThatRemoves();
    await retryRadioRemoveDeletedContacts(conn, [deleted], list);

    expect(conn.removeContact).toHaveBeenCalledTimes(1);
    expect(checkListedMeshcoreContact(deletedId, listNow(), 'home')).toBe('keep');
  });

  describe('while a radio is asked to remove a contact', () => {
    /** Asks a radio, which answers when `answer` is called. */
    const ask = (radioId: number) => {
      let answer: (error?: Error) => void = () => {};
      const answered = new Promise<void>((resolve, reject) => {
        answer = (error) => {
          if (error) reject(error);
          else resolve();
        };
      });
      const conn = { removeContact: () => answered };
      const removing = removeMeshcoreContactFromRadio(conn, deleted.publicKey, radioId, 'home');
      return { answer, removing };
    };

    beforeEach(() => {
      vi.useFakeTimers();
      setMeshProfileState({ activeProfileId: 'home' });
    });

    it.each(['home', 'travel'])(
      'keeps the contact that another radio lists on profile %s',
      async (profileId) => {
        const lists = [listNow(OTHER_RADIO)];
        removeInApp(deletedId, RADIO);
        const { answer, removing } = ask(RADIO);
        lists.push(listNow(OTHER_RADIO));
        setMeshProfileState({ activeProfileId: profileId });
        const other = radioThatRemoves();
        const check = () =>
          Promise.all(lists.map((list) => retryRadioRemoveDeletedContacts(other, [deleted], list)));

        await expect(check()).resolves.toEqual([[deleted], [deleted]]);
        answer();
        await removing;
        await expect(check()).resolves.toEqual([[deleted], [deleted]]);

        expect(other.removeContact).not.toHaveBeenCalled();
      },
    );

    it.each([
      { title: 'of this radio', asked: RADIO },
      { title: 'when the number of the radio came later', asked: 0 },
    ])('ignores it in a list from before, also after the answer ($title)', async ({ asked }) => {
      const list = listNow();
      removeInApp(deletedId, asked);
      const { answer, removing } = ask(asked);
      const conn = radioThatRemoves();
      const check = () => retryRadioRemoveDeletedContacts(conn, [deleted], list);
      await expect(check()).resolves.toEqual([]);
      expect(isMeshcoreLocallyDeletedContact(deletedId)).toBe(true);
      // Heard again meanwhile: shown, but the list still says nothing about the radio.
      showMeshcoreLocallyDeletedContact(deletedId);
      answer();
      await removing;
      await expect(check()).resolves.toEqual([]);

      expect(conn.removeContact).not.toHaveBeenCalled();
    });

    it('keeps it when a list requested after that still has it, but not for an older one', async () => {
      const lists = [listNow()];
      const { answer, removing } = ask(RADIO);
      lists.push(listNow());
      const conn = radioThatRemoves();
      const check = () =>
        Promise.all(lists.map((list) => retryRadioRemoveDeletedContacts(conn, [deleted], list)));

      await expect(check()).resolves.toEqual([[], [deleted]]);
      answer(new Error('refused'));
      await expect(removing).rejects.toThrow('refused');
      await expect(check()).resolves.toEqual([[], [deleted]]);
    });

    it('asks again when the user deleted it and a list requested after that still has it', async () => {
      removeInApp(deletedId, RADIO);
      ask(RADIO);
      const conn = radioThatRemoves();

      await expect(retryRadioRemoveDeletedContacts(conn, [deleted], listNow())).resolves.toEqual(
        [],
      );

      expect(conn.removeContact).toHaveBeenCalledTimes(1);
      expect(isMeshcoreLocallyDeletedContact(deletedId)).toBe(true);
    });

    it('ignores it when the radio has removed it: the list then holds the rest of an older one', async () => {
      const { answer, removing } = ask(RADIO);
      const list = listNow();
      answer();
      await removing;

      await expect(
        retryRadioRemoveDeletedContacts(radioThatRemoves(), [deleted], list),
      ).resolves.toEqual([]);
    });
  });

  it('means only the radio that synced last when none is connected, also for older lists', async () => {
    const conn = radioThatRemoves();
    await retryRadioRemoveDeletedContacts(conn, await emptyList(), listNow());
    const lists = [listNow(), listNow(OTHER_RADIO)];
    removeInApp(deletedId);

    const results = [];
    for (const list of lists) {
      results.push(await retryRadioRemoveDeletedContacts(conn, [deleted], list));
    }

    expect(results).toEqual([[], [deleted]]);
  });

  it('asks again after a refusal when no radio was known at the Remove', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    removeInApp(deletedId);
    const conn = radioThatRemoves();
    conn.removeContact.mockRejectedValueOnce({ errCode: 4 });
    const list = await completeList(deleted);
    await expect(retryRadioRemoveDeletedContacts(conn, list, listNow())).resolves.toEqual(list);

    await expect(retryRadioRemoveDeletedContacts(conn, [deleted], listNow())).resolves.toEqual([]);
    expect(conn.removeContact).toHaveBeenCalledTimes(2);
  });

  it('asks for nothing after the Remove was taken back', async () => {
    const list = listNow();
    const alsoDeleted = contact(0x33);
    removeInApp(deletedId, RADIO);
    removeInApp(pubkeyToNodeId(alsoDeleted.publicKey), RADIO);
    clearMeshcoreLocallyDeletedContact(deletedId);
    const conn = radioThatRemoves();

    // Also in a list from before the Remove.
    await expect(
      retryRadioRemoveDeletedContacts(conn, [deleted, alsoDeleted], list),
    ).resolves.toEqual([deleted]);
    const result = await retryRadioRemoveDeletedContacts(conn, [deleted, alsoDeleted], listNow());

    expect(result).toEqual([deleted]);
    expect(conn.removeContact.mock.calls).toEqual([[alsoDeleted.publicKey]]);
  });

  it('still removes a contact that was only heard again', async () => {
    removeInApp(deletedId, RADIO);
    showMeshcoreLocallyDeletedContact(deletedId);
    const conn = radioThatRemoves();

    await expect(retryRadioRemoveDeletedContacts(conn, [deleted], listNow())).resolves.toEqual([]);
    expect(conn.removeContact).toHaveBeenCalledTimes(1);
  });

  it('notes the result for the profile of the list when another one is opened meanwhile', async () => {
    setMeshProfileState({ activeProfileId: 'travel' });
    removeInApp(deletedId, RADIO);
    const conn = radioThatRemoves();
    conn.removeContact.mockImplementationOnce(() => {
      setMeshProfileState({ activeProfileId: 'home' });
      return Promise.resolve();
    });
    await retryRadioRemoveDeletedContacts(conn, [deleted], listNow());
    expect(localStorage.getItem('mesh-client:meshcoreRadioRemoves:home')).toBeNull();

    setMeshProfileState({ activeProfileId: 'travel' });
    await retryRadioRemoveDeletedContacts(conn, [deleted], listNow());
    expect(conn.removeContact).toHaveBeenCalledTimes(1);
  });
});
