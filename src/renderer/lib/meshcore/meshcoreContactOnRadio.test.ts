// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { bytesToHex } from '@/shared/hexBytes';

import { connectionDriver } from '../drivers/ConnectionDriver';
import {
  checkListedMeshcoreContact,
  meshcoreContactListOrigin,
  requestMeshcoreRadioRemove,
  resetMeshcoreLocallyDeletedContactsForTests,
} from '../meshcoreLocallyDeletedContacts';
import { meshcoreContactToMeshNode, pubkeyToNodeId } from '../meshcoreUtils';
import { getMeshProfileState } from '../meshProfiles/meshProfileStore';
import { setMeshcoreContactOnRadio } from './meshcoreContactOnRadio';

const ID = 'meshcore-on-radio-test';
const RADIO = 0x1001;
const KEY = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const NODE_ID = pubkeyToNodeId(KEY);
const NODE = meshcoreContactToMeshNode({
  publicKey: KEY,
  type: 2,
  advName: 'Hill',
  lastAdvert: 1_790_000_000,
  advLat: 0,
  advLon: 0,
  flags: 0,
});

describe('setMeshcoreContactOnRadio', () => {
  const db = { getMeshcoreContactById: vi.fn(), saveMeshcoreContact: vi.fn() };
  const radio = { addOrUpdateContact: vi.fn(), removeContact: vi.fn() };

  beforeEach(() => {
    vi.stubGlobal('electronAPI', { db });
    resetMeshcoreLocallyDeletedContactsForTests();
    db.getMeshcoreContactById.mockReset().mockResolvedValue(null);
    db.saveMeshcoreContact.mockReset().mockResolvedValue(undefined);
    radio.addOrUpdateContact.mockReset().mockResolvedValue(undefined);
    radio.removeContact.mockReset().mockResolvedValue(undefined);
    vi.spyOn(connectionDriver, 'getHandle').mockReturnValue(radio);
  });

  afterEach(() => {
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

  it('takes an open Remove back when the contact is added', async () => {
    requestMeshcoreRadioRemove(NODE_ID, RADIO);
    expect(checkInList(meshcoreContactListOrigin(RADIO))).toBe('remove');

    await setOnRadio(true);

    expect(checkInList(meshcoreContactListOrigin(RADIO))).toBe('keep');
  });

  it('ignores the contact in a list that was requested before it was removed', async () => {
    const list = meshcoreContactListOrigin(RADIO);

    await setOnRadio(false);

    expect(checkInList(list)).toBe('stale');
  });
});
