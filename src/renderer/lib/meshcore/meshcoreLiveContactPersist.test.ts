// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { upsertNode, useNodeStore } from '../../stores/nodeStore';
import {
  isMeshcoreLocallyDeletedContact,
  markMeshcoreLocallyDeletedContact,
  resetMeshcoreLocallyDeletedContactsForTests,
} from '../meshcoreLocallyDeletedContacts';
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
        on_radio: 1,
      }),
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
        on_radio: 1,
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
