// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { bytesToHex } from '@/shared/hexBytes';

import { upsertNode, useNodeStore } from '../../stores/nodeStore';
import {
  isMeshcoreLocallyDeletedContact,
  markMeshcoreLocallyDeletedContact,
  resetMeshcoreLocallyDeletedContactsForTests,
} from '../meshcoreLocallyDeletedContacts';
import { meshcoreSyntheticPlaceholderPubKeyHex } from '../meshcoreUtils';
import { setMeshProfileState } from '../meshProfiles/meshProfileStore';
import type { NodeInfoEvent } from '../protocols/Protocol';
import {
  forgetMeshcoreLiveAdvertName,
  meshcoreLiveAdvertNameCacheSize,
  persistMeshcoreNodeInfoAfterAdvert,
  persistMeshcorePathUpdatedNewContact,
  rememberMeshcoreLiveAdvertName,
  resetMeshcoreLiveAdvertNames,
  resetMeshcoreLiveAdvertNamesForTests,
} from './meshcoreLiveContactPersist';

const ID = 'meshcore-persist-test';
const PUBKEY = Uint8Array.from({ length: 32 }, (_, i) => (i + 1) & 0xff);
const NODE_ID = 0x12345678;

const flushPromises = () => new Promise((resolve) => setTimeout(resolve, 0));

function advertEvent(overrides?: Partial<NodeInfoEvent>): NodeInfoEvent {
  return {
    nodeId: NODE_ID,
    publicKey: PUBKEY,
    longName: 'Alice',
    lastHeardAt: 1_700_000_000,
    ...overrides,
  };
}

describe('meshcoreLiveContactPersist', () => {
  beforeEach(() => {
    useNodeStore.setState({ nodes: {}, traceRoutes: {}, waypoints: {}, neighborInfo: {} });
    resetMeshcoreLocallyDeletedContactsForTests();
    resetMeshcoreLiveAdvertNamesForTests();
    vi.clearAllMocks();
    vi.mocked(window.electronAPI.db.updateMeshcoreContactAdvert).mockResolvedValue(undefined);
    vi.mocked(window.electronAPI.db.saveMeshcoreContact).mockResolvedValue(undefined);
    vi.mocked(window.electronAPI.db.updateMeshcoreContactType).mockResolvedValue(undefined);
  });

  it('updates SQLite advert for an existing store contact', () => {
    upsertNode(ID, { nodeId: NODE_ID, longName: 'Alice', lastHeardAt: 1_699_000_000 });
    persistMeshcoreNodeInfoAfterAdvert(ID, advertEvent());
    expect(window.electronAPI.db.updateMeshcoreContactAdvert).toHaveBeenCalledWith(
      ID,
      NODE_ID,
      1_700_000_000,
      null,
      null,
      'Alice',
    );
    expect(window.electronAPI.db.saveMeshcoreContact).not.toHaveBeenCalled();
  });

  it('persists a rename even when the store already has a real name', () => {
    upsertNode(ID, { nodeId: NODE_ID, longName: 'Alice', lastHeardAt: 1_699_000_000 });
    persistMeshcoreNodeInfoAfterAdvert(ID, advertEvent({ longName: 'Bob' }));
    expect(window.electronAPI.db.updateMeshcoreContactAdvert).toHaveBeenCalledWith(
      ID,
      NODE_ID,
      1_700_000_000,
      null,
      null,
      'Bob',
    );
  });

  it('persists the advert name after PacketRouter already upserted it', () => {
    upsertNode(ID, { nodeId: NODE_ID, longName: 'Bob', lastHeardAt: 1_700_000_000 });
    persistMeshcoreNodeInfoAfterAdvert(ID, advertEvent({ longName: 'Bob' }));
    expect(window.electronAPI.db.updateMeshcoreContactAdvert).toHaveBeenCalledWith(
      ID,
      NODE_ID,
      1_700_000_000,
      null,
      null,
      'Bob',
    );
  });

  it('does not persist an empty pubkey-only advert name over an existing contact', () => {
    upsertNode(ID, { nodeId: NODE_ID, longName: 'Alice', lastHeardAt: 1_699_000_000 });
    persistMeshcoreNodeInfoAfterAdvert(ID, advertEvent({ longName: '' }));
    expect(window.electronAPI.db.updateMeshcoreContactAdvert).toHaveBeenCalledWith(
      ID,
      NODE_ID,
      1_700_000_000,
      null,
      null,
      undefined,
    );
  });

  it('does not persist a Node-HEX placeholder name over an existing contact', () => {
    upsertNode(ID, { nodeId: NODE_ID, longName: 'Alice', lastHeardAt: 1_699_000_000 });
    persistMeshcoreNodeInfoAfterAdvert(
      ID,
      advertEvent({ longName: `Node-${NODE_ID.toString(16).toUpperCase()}` }),
    );
    expect(window.electronAPI.db.updateMeshcoreContactAdvert).toHaveBeenCalledWith(
      ID,
      NODE_ID,
      1_700_000_000,
      null,
      null,
      undefined,
    );
  });

  it('inserts a new contact when store row is missing', () => {
    persistMeshcoreNodeInfoAfterAdvert(ID, advertEvent({ nodeId: 0 }), { contactType: 1 });
    expect(window.electronAPI.db.saveMeshcoreContact).toHaveBeenCalledWith(
      expect.objectContaining({
        identity_id: ID,
        adv_name: 'Alice',
        contact_type: 1,
      }),
    );
  });

  it('inserts a removed contact that is heard again with the type of the advert', () => {
    markMeshcoreLocallyDeletedContact(NODE_ID);
    persistMeshcoreNodeInfoAfterAdvert(ID, advertEvent({ onRadio: false, contactType: 2 }));
    expect(window.electronAPI.db.saveMeshcoreContact).toHaveBeenCalledWith(
      expect.objectContaining({ adv_name: 'Alice', contact_type: 2, on_radio: 0 }),
    );
  });

  it('inserts a new contact with null adv_name for a Node-HEX advert', () => {
    persistMeshcoreNodeInfoAfterAdvert(
      ID,
      advertEvent({ longName: `Node-${NODE_ID.toString(16).toUpperCase()}` }),
      { contactType: 1 },
    );
    expect(window.electronAPI.db.saveMeshcoreContact).toHaveBeenCalledWith(
      expect.objectContaining({
        identity_id: ID,
        adv_name: null,
        contact_type: 1,
      }),
    );
    expect(window.electronAPI.db.updateMeshcoreContactAdvert).not.toHaveBeenCalled();
  });

  it('revives a tombstoned contact with stored name when advert is Node-HEX', () => {
    upsertNode(ID, { nodeId: NODE_ID, longName: 'Alice', lastHeardAt: 1_699_000_000 });
    markMeshcoreLocallyDeletedContact(NODE_ID);
    persistMeshcoreNodeInfoAfterAdvert(
      ID,
      advertEvent({ longName: `Node-${NODE_ID.toString(16).toUpperCase()}` }),
    );
    expect(window.electronAPI.db.saveMeshcoreContact).toHaveBeenCalledWith(
      expect.objectContaining({
        node_id: NODE_ID,
        adv_name: 'Alice',
      }),
    );
    expect(window.electronAPI.db.updateMeshcoreContactAdvert).not.toHaveBeenCalled();
  });

  const { db } = window.electronAPI;
  const savedRow = (on_radio: number | null, public_key = '', rest: object = {}) =>
    vi
      .mocked(db.getMeshcoreContactById)
      .mockResolvedValue({ node_id: NODE_ID, public_key, on_radio, ...rest });

  it.each([
    { title: 'that the radio has', onRadio: true, on_radio: 1 },
    { title: 'that the radio does not have', onRadio: false, on_radio: 0 },
    { title: 'only heard over RF', onRadio: undefined, on_radio: null },
  ])('inserts a new contact $title with on_radio=$on_radio', ({ onRadio, on_radio }) => {
    persistMeshcoreNodeInfoAfterAdvert(ID, advertEvent({ onRadio }));
    expect(db.saveMeshcoreContact).toHaveBeenCalledWith(expect.objectContaining({ on_radio }));
  });

  describe('for a known contact', () => {
    beforeEach(() => {
      upsertNode(ID, { nodeId: NODE_ID, longName: 'Alice', hwModel: 'Repeater' });
    });

    it.each([
      { from: 0, onRadio: true, to: 1 },
      { from: null, onRadio: true, to: 1 },
      { from: 1, onRadio: false, to: 0 },
    ])('saves on_radio=$to when the row says $from', async ({ from, onRadio, to }) => {
      savedRow(from);
      persistMeshcoreNodeInfoAfterAdvert(ID, advertEvent({ onRadio }));
      await vi.waitFor(() => {
        expect(db.saveMeshcoreContact).toHaveBeenCalledWith({
          identity_id: ID,
          node_id: NODE_ID,
          public_key: bytesToHex(PUBKEY),
          create_only: true,
          contact_type: 2,
          on_radio: to,
        });
      });
    });

    it.each([
      { title: 'keeps the saved type and flags', saved: 3, to: 3 },
      { title: 'fills in the type of a row without one', saved: 0, to: 2 },
    ])('$title', async ({ saved, to }) => {
      savedRow(0, '', { adv_name: 'Saved', contact_type: saved, contact_flags: 5 });
      persistMeshcoreNodeInfoAfterAdvert(ID, advertEvent({ onRadio: true }));
      await vi.waitFor(() => {
        expect(db.saveMeshcoreContact).toHaveBeenCalledWith({
          identity_id: ID,
          node_id: NODE_ID,
          public_key: bytesToHex(PUBKEY),
          create_only: true,
          contact_type: to,
          contact_flags: 5,
          on_radio: 1,
        });
      });
    });

    it('keeps the saved key when another key has the same node id', async () => {
      savedRow(0, 'ab'.repeat(32));
      persistMeshcoreNodeInfoAfterAdvert(ID, advertEvent({ onRadio: true }));
      await flushPromises();
      expect(db.getMeshcoreContactById).toHaveBeenCalled();
      expect(db.saveMeshcoreContact).not.toHaveBeenCalled();
    });

    it.each([
      { title: 'its own key', key: bytesToHex(PUBKEY).toUpperCase(), create_only: true },
      {
        title: 'a placeholder key',
        key: meshcoreSyntheticPlaceholderPubKeyHex(NODE_ID),
        create_only: false,
      },
    ])('saves the state of a contact saved with $title', async ({ key, create_only }) => {
      savedRow(0, key);
      persistMeshcoreNodeInfoAfterAdvert(ID, advertEvent({ onRadio: true }));
      await vi.waitFor(() => {
        expect(db.saveMeshcoreContact).toHaveBeenCalledWith(
          expect.objectContaining({ public_key: bytesToHex(PUBKEY), create_only, on_radio: 1 }),
        );
      });
    });

    it.each([
      { title: 'the row already says so', onRadio: true },
      { title: 'the radio says nothing about it', onRadio: undefined },
    ])('leaves the row alone when $title', async ({ onRadio }) => {
      savedRow(1);
      persistMeshcoreNodeInfoAfterAdvert(ID, advertEvent({ onRadio }));
      await flushPromises();
      expect(db.saveMeshcoreContact).not.toHaveBeenCalled();
    });

    it('does not bring back a contact removed while it read the row', async () => {
      savedRow(0);
      persistMeshcoreNodeInfoAfterAdvert(ID, advertEvent({ onRadio: true }));
      markMeshcoreLocallyDeletedContact(NODE_ID);
      await flushPromises();
      expect(db.getMeshcoreContactById).toHaveBeenCalled();
      expect(db.saveMeshcoreContact).not.toHaveBeenCalled();
    });

    it('saves it although it is removed in a profile opened while it read the row', async () => {
      savedRow(0);
      persistMeshcoreNodeInfoAfterAdvert(ID, advertEvent({ onRadio: true }));
      setMeshProfileState({ activeProfileId: 'travel' });
      markMeshcoreLocallyDeletedContact(NODE_ID);
      await flushPromises();
      setMeshProfileState({ activeProfileId: null });
      expect(db.saveMeshcoreContact).toHaveBeenCalledWith(expect.objectContaining({ on_radio: 1 }));
    });
  });

  it('skips persist when public key is invalid', () => {
    persistMeshcoreNodeInfoAfterAdvert(ID, advertEvent({ publicKey: new Uint8Array(8) }));
    expect(window.electronAPI.db.saveMeshcoreContact).not.toHaveBeenCalled();
    expect(window.electronAPI.db.updateMeshcoreContactAdvert).not.toHaveBeenCalled();
  });

  it('persistMeshcorePathUpdatedNewContact saves minimal row for path 129', () => {
    persistMeshcorePathUpdatedNewContact(ID, NODE_ID, PUBKEY, 1_700_000_100);
    expect(window.electronAPI.db.saveMeshcoreContact).toHaveBeenCalledWith(
      expect.objectContaining({
        identity_id: ID,
        node_id: NODE_ID,
        last_advert: 1_700_000_100,
        adv_name: null,
      }),
    );
  });

  it('clears a local delete tombstone and inserts when a live advert arrives', () => {
    markMeshcoreLocallyDeletedContact(NODE_ID);
    persistMeshcoreNodeInfoAfterAdvert(ID, advertEvent());
    expect(isMeshcoreLocallyDeletedContact(NODE_ID)).toBe(false);
    expect(window.electronAPI.db.saveMeshcoreContact).toHaveBeenCalledWith(
      expect.objectContaining({
        node_id: NODE_ID,
        adv_name: 'Alice',
      }),
    );
  });

  it('forgets one advert name and resets the cache', () => {
    rememberMeshcoreLiveAdvertName(NODE_ID, 'Alice');
    rememberMeshcoreLiveAdvertName(0x11111111, 'Bob');
    expect(meshcoreLiveAdvertNameCacheSize()).toBe(2);

    forgetMeshcoreLiveAdvertName(NODE_ID);
    expect(meshcoreLiveAdvertNameCacheSize()).toBe(1);

    resetMeshcoreLiveAdvertNames();
    expect(meshcoreLiveAdvertNameCacheSize()).toBe(0);
  });
});
