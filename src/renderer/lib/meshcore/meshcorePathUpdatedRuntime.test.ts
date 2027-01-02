import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { usePathHistoryStore } from '../../stores/pathHistoryStore';
import {
  requestMeshcoreRadioRemove,
  resetMeshcoreLocallyDeletedContactsForTests,
} from '../meshcoreLocallyDeletedContacts';
import { pubkeyToNodeId } from '../meshcoreUtils';
import { setMeshProfileState } from '../meshProfiles/meshProfileStore';
import type { MeshNode } from '../types';
import type { MeshCoreConnection, MeshCoreContactRaw } from './meshcoreHookTypes';
import {
  rebuildMeshcoreContactsAfterPathUpdated,
  refreshMeshcoreOutPathAfterPathUpdated,
} from './meshcorePathUpdatedRuntime';

function makePubKey(seed: number): Uint8Array {
  const key = new Uint8Array(32);
  key[0] = seed;
  key[1] = seed + 1;
  return key;
}

function contact(
  overrides: Partial<MeshCoreContactRaw> & { publicKey: Uint8Array },
): MeshCoreContactRaw {
  return {
    type: 1,
    advName: 'Peer',
    lastAdvert: 1_700_000_000,
    advLat: 0,
    advLon: 0,
    flags: 0,
    ...overrides,
  };
}

const noListeners = { on: vi.fn(), off: vi.fn() };

describe('meshcorePathUpdatedRuntime', () => {
  beforeEach(() => {
    vi.stubGlobal('window', {
      electronAPI: {
        db: {
          upsertMeshcorePathHistory: vi.fn().mockResolvedValue(undefined),
        },
      },
    });
    usePathHistoryStore.setState({ records: new Map(), lruOrder: [] });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('refreshMeshcoreOutPathAfterPathUpdated records a learned zero-hop path length', async () => {
    const publicKey = makePubKey(12);
    const nodeId = pubkeyToNodeId(publicKey);
    const conn = {
      getContacts: vi
        .fn()
        .mockResolvedValue([contact({ publicKey, outPathLen: 0, outPath: new Uint8Array(64) })]),
    } as unknown as MeshCoreConnection;
    // The radio was flooding (0xFF) until this path update taught it a zero-hop route.
    const pathLenByNode = new Map<number, number>([[nodeId, 0xff]]);

    await refreshMeshcoreOutPathAfterPathUpdated(
      conn,
      nodeId,
      new Map(),
      new Set<number>([nodeId]),
      () => pathLenByNode,
    );

    expect(pathLenByNode.get(nodeId)).toBe(0);
  });

  it('refreshMeshcoreOutPathAfterPathUpdated writes the length to the map current after the await', async () => {
    const publicKey = makePubKey(13);
    const nodeId = pubkeyToNodeId(publicKey);
    const before = new Map<number, number>([[nodeId, 0xff]]);
    const after = new Map<number, number>([[nodeId, 0xff]]);
    let current = before;
    const conn = {
      getContacts: vi.fn().mockImplementation(() => {
        // A staged contacts rebuild publishes a replacement map while the radio is read.
        current = after;
        return Promise.resolve([
          contact({ publicKey, outPathLen: 0, outPath: new Uint8Array(64) }),
        ]);
      }),
    } as unknown as MeshCoreConnection;

    await refreshMeshcoreOutPathAfterPathUpdated(
      conn,
      nodeId,
      new Map(),
      new Set<number>([nodeId]),
      () => current,
    );

    expect(after.get(nodeId)).toBe(0);
    expect(before.get(nodeId)).toBe(0xff);
  });

  it('refreshMeshcoreOutPathAfterPathUpdated stores outPath and clears pending', async () => {
    const publicKey = makePubKey(10);
    const nodeId = pubkeyToNodeId(publicKey);
    const outPath = Uint8Array.from([0xab, 0xcd]);
    const conn = {
      getContacts: vi
        .fn()
        .mockResolvedValue([
          contact({ publicKey, outPathLen: 2, outPath }),
          contact({ publicKey: makePubKey(99), outPathLen: 1, outPath: Uint8Array.from([0x11]) }),
        ]),
    } as unknown as MeshCoreConnection;
    const outPathMap = new Map<number, Uint8Array>();
    const pending = new Set<number>([nodeId]);

    await refreshMeshcoreOutPathAfterPathUpdated(conn, nodeId, outPathMap, pending);

    expect(outPathMap.get(nodeId)).toEqual(outPath);
    expect(pending.has(nodeId)).toBe(false);
    expect(usePathHistoryStore.getState().records.get(nodeId)?.length).toBeGreaterThan(0);
  });

  it('refreshMeshcoreOutPathAfterPathUpdated leaves pending when getContacts fails', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const publicKey = makePubKey(11);
    const nodeId = pubkeyToNodeId(publicKey);
    const conn = {
      getContacts: vi.fn().mockRejectedValue(new Error('getContacts timeout')),
    } as unknown as MeshCoreConnection;
    const pending = new Set<number>([nodeId]);

    await refreshMeshcoreOutPathAfterPathUpdated(conn, nodeId, new Map(), pending);

    expect(pending.has(nodeId)).toBe(true);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('[meshcorePathUpdatedRuntime] getContacts refresh failed'),
    );
  });

  it.each([
    { name: 'a route of the radio keeps its own hop count', outPathLen: 0x42, hopCount: 2 },
    { name: 'without a route the displayed hop count is used', outPathLen: -1, hopCount: 1 },
  ])('path history after a rebuild: $name', async ({ outPathLen, hopCount }) => {
    const publicKey = makePubKey(14);
    const nodeId = pubkeyToNodeId(publicKey);
    const outPath = new Uint8Array(64);
    outPath.set([0x57, 0xa1, 0x21, 0xb2]);
    const contacts = [contact({ publicKey, outPathLen, outPath })];

    await rebuildMeshcoreContactsAfterPathUpdated({
      conn: {
        ...noListeners,
        getContacts: vi.fn().mockResolvedValue(contacts),
      } as unknown as MeshCoreConnection,
      // The app keeps the lowest hop count that it ever saw.
      buildNodesFromContacts: vi
        .fn()
        .mockResolvedValue(new Map([[nodeId, { node_id: nodeId, hops_away: 1 } as MeshNode]])),
      self: null,
      myNodeId: 1,
      previousNodes: new Map(),
      pendingPathUpdateNodeIds: new Set([nodeId]),
      onContacts: vi.fn(),
      onNodes: vi.fn(),
    });

    expect(usePathHistoryStore.getState().records.get(nodeId)).toMatchObject([
      { pathBytes: [0x57, 0xa1, 0x21, 0xb2], hopCount },
    ]);
  });

  it('rebuildMeshcoreContactsAfterPathUpdated rebuilds nodes and records pending paths', async () => {
    const publicKey = makePubKey(12);
    const nodeId = pubkeyToNodeId(publicKey);
    const outPath = Uint8Array.from([0x01, 0x02, 0x03]);
    const contacts = [contact({ publicKey, outPathLen: 3, outPath, advName: 'Relay' })];
    const conn = {
      ...noListeners,
      getContacts: vi.fn().mockResolvedValue(contacts),
    } as unknown as MeshCoreConnection;
    const onContacts = vi.fn();
    const onNodes = vi.fn();
    const nodeMap = new Map<number, MeshNode>([
      [
        nodeId,
        {
          node_id: nodeId,
          long_name: 'Relay',
          short_name: '',
          hw_model: 'Repeater',
          snr: 0,
          rssi: 0,
          last_heard: 0,
          battery: 0,
          latitude: null,
          longitude: null,
          hops_away: 2,
        },
      ],
    ]);
    const buildNodesFromContacts = vi.fn().mockResolvedValue(nodeMap);

    await rebuildMeshcoreContactsAfterPathUpdated({
      conn,
      buildNodesFromContacts,
      self: null,
      myNodeId: 1,
      previousNodes: new Map(),
      pendingPathUpdateNodeIds: new Set([nodeId]),
      onContacts,
      onNodes,
    });

    expect(onContacts).toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({ publicKey, flags: 0 })]),
      false,
    );
    expect(onNodes).toHaveBeenCalledWith(nodeMap);
    expect(buildNodesFromContacts).toHaveBeenCalledWith(
      expect.any(Array),
      null,
      expect.objectContaining({ contactsFromRadio: true }),
    );
    expect(usePathHistoryStore.getState().records.has(nodeId)).toBe(true);
  });

  it.each([
    { title: 'a complete list', announced: 1, snapshot: expect.any(String) },
    { title: 'a list that lacks a contact', announced: 2, snapshot: undefined },
  ])(
    'rebuildMeshcoreContactsAfterPathUpdated saves what is gone only after $title',
    async ({ announced, snapshot }) => {
      let start: (start: { count: number }) => void = () => {};
      const conn = {
        on: (_event: number, cb: typeof start) => {
          start = cb;
        },
        off: vi.fn(),
        getContacts: () => {
          start({ count: announced });
          return Promise.resolve([contact({ publicKey: makePubKey(23) })]);
        },
      } as unknown as MeshCoreConnection;
      const buildNodesFromContacts = vi.fn().mockResolvedValue(new Map<number, MeshNode>());

      await rebuildMeshcoreContactsAfterPathUpdated({
        conn,
        buildNodesFromContacts,
        self: null,
        myNodeId: 1,
        previousNodes: new Map(),
        pendingPathUpdateNodeIds: new Set(),
        onContacts: vi.fn(),
        onNodes: vi.fn(),
      });

      expect(buildNodesFromContacts).toHaveBeenCalledWith(
        expect.any(Array),
        null,
        expect.objectContaining({ radioSnapshotBefore: snapshot }),
      );
    },
  );

  it('rebuildMeshcoreContactsAfterPathUpdated leaves out a contact removed while it read the list', async () => {
    const publicKey = makePubKey(22);
    const removeContact = vi.fn();
    const conn = {
      ...noListeners,
      getContacts: () => {
        requestMeshcoreRadioRemove(pubkeyToNodeId(publicKey), 1);
        return Promise.resolve([contact({ publicKey })]);
      },
      removeContact,
    } as unknown as MeshCoreConnection;
    const onContacts = vi.fn();

    await rebuildMeshcoreContactsAfterPathUpdated({
      conn,
      buildNodesFromContacts: vi.fn().mockResolvedValue(new Map<number, MeshNode>()),
      self: null,
      myNodeId: 1,
      previousNodes: new Map(),
      pendingPathUpdateNodeIds: new Set(),
      onContacts,
      onNodes: vi.fn(),
    });

    expect(onContacts).toHaveBeenCalledWith([], false);
    expect(removeContact).not.toHaveBeenCalled();
    resetMeshcoreLocallyDeletedContactsForTests();
  });

  it('rebuildMeshcoreContactsAfterPathUpdated keeps to the profile that requested the list', async () => {
    const publicKey = makePubKey(24);
    setMeshProfileState({ activeProfileId: 'travel' });
    requestMeshcoreRadioRemove(pubkeyToNodeId(publicKey));
    setMeshProfileState({ activeProfileId: 'home' });
    const removeContact = vi.fn();
    const conn = {
      ...noListeners,
      getContacts: () => {
        setMeshProfileState({ activeProfileId: 'travel' });
        return Promise.resolve([contact({ publicKey })]);
      },
      removeContact,
    } as unknown as MeshCoreConnection;
    const buildNodesFromContacts = vi.fn().mockResolvedValue(new Map<number, MeshNode>());

    await rebuildMeshcoreContactsAfterPathUpdated({
      conn,
      buildNodesFromContacts,
      self: null,
      myNodeId: 1,
      previousNodes: new Map(),
      pendingPathUpdateNodeIds: new Set(),
      onContacts: vi.fn(),
      onNodes: vi.fn(),
    });

    expect(removeContact).not.toHaveBeenCalled();
    expect(buildNodesFromContacts).toHaveBeenCalledWith(
      [expect.objectContaining({ publicKey })],
      'home',
      expect.anything(),
    );
    setMeshProfileState({ activeProfileId: null });
    resetMeshcoreLocallyDeletedContactsForTests();
  });

  it('rebuildMeshcoreContactsAfterPathUpdated marks contacts on-radio even with no pending ids', async () => {
    // Regression: a debounced rebuild after a live sync must not re-save contacts with
    // on_radio=0. The helper signals this by passing contactsFromRadio: true to the builder.
    const publicKey = makePubKey(21);
    const nodeId = pubkeyToNodeId(publicKey);
    const contacts = [contact({ publicKey, outPathLen: 0, advName: 'Direct' })];
    const conn = {
      ...noListeners,
      getContacts: vi.fn().mockResolvedValue(contacts),
    } as unknown as MeshCoreConnection;
    const buildNodesFromContacts = vi.fn().mockResolvedValue(new Map<number, MeshNode>());

    await rebuildMeshcoreContactsAfterPathUpdated({
      conn,
      buildNodesFromContacts,
      self: null,
      myNodeId: 1,
      previousNodes: new Map(),
      pendingPathUpdateNodeIds: new Set(),
      onContacts: vi.fn(),
      onNodes: vi.fn(),
    });

    expect(buildNodesFromContacts).toHaveBeenCalledWith(
      expect.any(Array),
      null,
      expect.objectContaining({ contactsFromRadio: true }),
    );
    // No pending ids and no outPath → no path-history rows written.
    expect(usePathHistoryStore.getState().records.has(nodeId)).toBe(false);
  });

  it('rebuildMeshcoreContactsAfterPathUpdated logs and keeps prior nodes on failure', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const onContacts = vi.fn();
    const onNodes = vi.fn();
    const conn = {
      ...noListeners,
      getContacts: vi.fn().mockRejectedValue(new Error('radio busy')),
    } as unknown as MeshCoreConnection;

    await rebuildMeshcoreContactsAfterPathUpdated({
      conn,
      buildNodesFromContacts: vi.fn(),
      self: null,
      myNodeId: 1,
      previousNodes: new Map(),
      pendingPathUpdateNodeIds: new Set([7]),
      onContacts,
      onNodes,
    });

    expect(onContacts).not.toHaveBeenCalled();
    expect(onNodes).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('[meshcorePathUpdatedRuntime] debounced contacts refresh error'),
    );
  });
});
