// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { bytesToHex } from '@/shared/hexBytes';

import { connectionDriver } from '../drivers/ConnectionDriver';
import {
  checkListedMeshcoreContact,
  markMeshcoreLocallyDeletedContact,
  meshcoreContactListOrigin,
  requestMeshcoreRadioRemove,
  resetMeshcoreLocallyDeletedContactsForTests,
} from '../meshcoreLocallyDeletedContacts';
import { meshcoreContactToMeshNode, pubkeyToNodeId } from '../meshcoreUtils';
import { getMeshProfileState, setMeshProfileState } from '../meshProfiles/meshProfileStore';
import { MESHCORE_ROOM_LOGIN_PATH_SYNC_TIMEOUT_MS } from '../timeConstants';
import {
  registerMeshcoreContactFlagsListener,
  setMeshcoreContactOnRadio,
} from './meshcoreContactOnRadio';

const ID = 'meshcore-on-radio-test';
const RADIO = 0x1001;
const KEY = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const NODE_ID = pubkeyToNodeId(KEY);
const CONTACT = {
  publicKey: KEY,
  type: 2,
  advName: 'Hill',
  lastAdvert: 1_790_000_000,
  advLat: 0,
  advLon: 0,
  flags: 0,
};
const NODE = meshcoreContactToMeshNode(CONTACT);

describe('setMeshcoreContactOnRadio', () => {
  const db = { getMeshcoreContactById: vi.fn(), saveMeshcoreContact: vi.fn() };
  let listed: (typeof CONTACT)[];
  let announced: number;
  const radio = {
    addOrUpdateContact: vi.fn(),
    removeContact: vi.fn(),
    on: (_event: number, cb: (start: { count: number }) => void) => {
      cb({ count: announced });
    },
    off: () => {},
    getContacts: () => Promise.resolve(listed),
  };

  beforeEach(() => {
    vi.stubGlobal('electronAPI', { db });
    resetMeshcoreLocallyDeletedContactsForTests();
    listed = [];
    announced = 0;
    db.getMeshcoreContactById.mockReset().mockResolvedValue(null);
    db.saveMeshcoreContact.mockReset().mockResolvedValue(undefined);
    radio.addOrUpdateContact.mockReset().mockResolvedValue(undefined);
    radio.removeContact.mockReset().mockResolvedValue(undefined);
    vi.spyOn(connectionDriver, 'getHandle').mockReturnValue(radio);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.mocked(connectionDriver.getHandle).mockRestore();
    vi.unstubAllGlobals();
  });

  const setOnRadio = (onRadio: boolean) =>
    setMeshcoreContactOnRadio(ID, NODE, bytesToHex(KEY), onRadio);
  const checkInList = (list: ReturnType<typeof meshcoreContactListOrigin>) =>
    checkListedMeshcoreContact(NODE_ID, list, getMeshProfileState().activeProfileId);

  it('saves nothing without a connected radio', async () => {
    vi.mocked(connectionDriver.getHandle).mockReturnValue(null);

    await expect(setOnRadio(true)).rejects.toThrow('meshcore.errors.notConnected');

    expect(db.saveMeshcoreContact).not.toHaveBeenCalled();
  });

  it('sends nothing to the radio without a complete public key', async () => {
    await expect(setMeshcoreContactOnRadio(ID, NODE, '0102', true)).rejects.toThrow();

    expect(radio.addOrUpdateContact).not.toHaveBeenCalled();
  });

  it.each([
    { way: 'add', onRadio: true },
    { way: 'remove', onRadio: false },
  ])('does not $way a contact when its node id is saved with another key', async ({ onRadio }) => {
    const row = { node_id: NODE_ID, public_key: 'ab'.repeat(32), on_radio: onRadio ? 0 : 1 };
    db.getMeshcoreContactById.mockResolvedValue(row);

    await expect(setOnRadio(onRadio)).rejects.toThrow('qrIngest.meshcoreContactKeyCollision');

    expect(radio.addOrUpdateContact).not.toHaveBeenCalled();
    expect(radio.removeContact).not.toHaveBeenCalled();
    expect(db.saveMeshcoreContact).not.toHaveBeenCalled();
  });

  it.each([
    { starred: true, favorited: 1, saved: 0x06, flags: 0x07 },
    { starred: false, favorited: 0, saved: 0x06, flags: 0x06 },
    // The permission to run commands on our radio needs a new confirmation.
    { starred: false, favorited: 0, saved: 0x16, flags: 0x06 },
  ])('adds the advertised name and the saved flags $saved (starred: $starred)', async (c) => {
    const row = { adv_name: 'Hill 12', favorited: c.favorited, contact_flags: c.saved };
    db.getMeshcoreContactById.mockResolvedValue({ public_key: bytesToHex(KEY), ...row });

    await setMeshcoreContactOnRadio(
      ID,
      { ...NODE, long_name: 'My nickname' },
      bytesToHex(KEY),
      true,
    );

    const [, , flags, , , name] = radio.addOrUpdateContact.mock.calls[0] as unknown[];
    expect({ flags, name }).toEqual({ flags: c.flags, name: 'Hill 12' });
  });

  it.each([
    // The next write to the radio must not give back the permission to run commands on it.
    { title: 'the radio removed it', onRadio: false, onList: undefined, flags: 0x07 },
    { title: 'the radio added it', onRadio: true, onList: undefined, flags: 0x07 },
    { title: 'the radio already had it', onRadio: true, onList: 0x12, flags: 0x12 },
  ])('tells the flags of a contact after $title', async ({ onRadio, onList, flags }) => {
    const row = { public_key: bytesToHex(KEY), favorited: 1, contact_flags: 0x16 };
    db.getMeshcoreContactById.mockResolvedValue(row);
    if (onList !== undefined) listed = [{ ...CONTACT, flags: onList }];
    const told = vi.fn();
    registerMeshcoreContactFlagsListener(told);

    await setOnRadio(onRadio);

    expect(told.mock.calls).toEqual([[radio, NODE_ID, flags]]);
    registerMeshcoreContactFlagsListener(null);
  });

  it('tells no flags when the radio refuses', async () => {
    radio.addOrUpdateContact.mockRejectedValue(new Error('refused'));
    radio.removeContact.mockRejectedValue(new Error('refused'));
    const told = vi.fn();
    registerMeshcoreContactFlagsListener(told);

    await expect(setOnRadio(true)).rejects.toThrow();
    await expect(setOnRadio(false)).rejects.toThrow();

    expect(told).not.toHaveBeenCalled();
    registerMeshcoreContactFlagsListener(null);
  });

  it('adds the shown name when no advertised name is saved', async () => {
    db.getMeshcoreContactById.mockResolvedValue({ public_key: bytesToHex(KEY), adv_name: null });

    await setOnRadio(true);

    expect(radio.addOrUpdateContact.mock.calls[0]?.[5]).toBe('Hill');
  });

  it.each([
    { case: 'the saved type', saved: 1, shown: '', type: 1 },
    { case: 'the shown type when none is saved', saved: 0, shown: 'Sensor', type: 4 },
    { case: 'no type when it is unknown', saved: 0, shown: '', type: 0 },
  ])('adds $case', async ({ saved, shown, type }) => {
    db.getMeshcoreContactById.mockResolvedValue({
      public_key: bytesToHex(KEY),
      contact_type: saved,
    });

    await setMeshcoreContactOnRadio(ID, { ...NODE, hw_model: shown }, bytesToHex(KEY), true);

    expect(radio.addOrUpdateContact.mock.calls[0]?.[1]).toBe(type);
  });

  it('leaves the contact alone when the radio already has it', async () => {
    requestMeshcoreRadioRemove(NODE_ID, RADIO);
    listed = [CONTACT];
    announced = 2;

    await setOnRadio(true);

    expect(radio.addOrUpdateContact).not.toHaveBeenCalled();
    expect(db.saveMeshcoreContact).toHaveBeenCalledWith(expect.objectContaining({ on_radio: 1 }));
    expect(checkInList(meshcoreContactListOrigin(RADIO))).toBe('keep');
  });

  it('adds the contact when the radio has another one with the same node id', async () => {
    // The node id is the XOR of the 4 byte words, so it stays the same when two of them change places.
    const other = Uint8Array.from([...KEY.slice(4, 8), ...KEY.slice(0, 4), ...KEY.slice(8)]);
    expect(pubkeyToNodeId(other)).toBe(NODE_ID);
    listed = [{ ...CONTACT, publicKey: other }];
    announced = 1;

    await setOnRadio(true);

    expect(radio.addOrUpdateContact).toHaveBeenCalledOnce();
  });

  it('adds nothing when the contact can be in the lost part of the list', async () => {
    announced = 1;

    await expect(setOnRadio(true)).rejects.toThrow('nodeDetailModal.addToRadioFailed');

    expect(radio.addOrUpdateContact).not.toHaveBeenCalled();
    expect(db.saveMeshcoreContact).not.toHaveBeenCalled();
  });

  it('gives up when the end of the contact list does not arrive', async () => {
    vi.useFakeTimers();
    vi.spyOn(radio, 'getContacts').mockReturnValueOnce(new Promise(() => {}));
    const failed = vi.fn();
    setOnRadio(true).catch(failed);

    await vi.advanceTimersByTimeAsync(MESHCORE_ROOM_LOGIN_PATH_SYNC_TIMEOUT_MS);

    expect(failed).toHaveBeenCalledOnce();
    expect(radio.addOrUpdateContact).not.toHaveBeenCalled();
    expect(db.saveMeshcoreContact).not.toHaveBeenCalled();
  });

  it('takes an open Remove back when the contact is added', async () => {
    requestMeshcoreRadioRemove(NODE_ID, RADIO);
    expect(checkInList(meshcoreContactListOrigin(RADIO))).toBe('remove');

    await setOnRadio(true);

    expect(checkInList(meshcoreContactListOrigin(RADIO))).toBe('keep');
  });

  it('saves the state although the contact is removed in a profile opened meanwhile', async () => {
    radio.addOrUpdateContact.mockImplementation(() => {
      setMeshProfileState({ activeProfileId: 'travel' });
      markMeshcoreLocallyDeletedContact(NODE_ID);
      return Promise.resolve();
    });

    await setOnRadio(true);

    setMeshProfileState({ activeProfileId: null });
    expect(db.saveMeshcoreContact).toHaveBeenCalledWith(expect.objectContaining({ on_radio: 1 }));
  });

  it('ignores the contact in a list that was requested before it was removed', async () => {
    const list = meshcoreContactListOrigin(RADIO);

    await setOnRadio(false);

    expect(checkInList(list)).toBe('stale');
  });
});
