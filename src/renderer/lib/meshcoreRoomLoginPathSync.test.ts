import { describe, expect, it, vi } from 'vitest';

import type { MeshCoreContactRaw } from './meshcore/meshcoreHookTypes';
import {
  addMeshcoreNodeContactToRadio,
  encodePathLenByte,
  setMeshcoreRadioContactZeroHop,
  syncMeshcoreRoomContactPathBeforeLogin,
} from './meshcoreRoomLoginPathSync';
import { pubkeyToNodeId } from './meshcoreUtils';

function makePubKey(seed: number): Uint8Array {
  const key = new Uint8Array(32);
  key[0] = seed & 0xff;
  key[1] = (seed >>> 8) & 0xff;
  return key;
}

describe('syncMeshcoreRoomContactPathBeforeLogin', () => {
  it('skips direct (0-hop) rooms', async () => {
    const pubKey = makePubKey(1);
    const conn = { getContacts: vi.fn(), setContactPath: vi.fn() };
    const result = await syncMeshcoreRoomContactPathBeforeLogin(
      conn,
      pubkeyToNodeId(pubKey),
      pubKey,
      {
        long_name: 'R',
        hw_model: 'Room',
        hops_away: 0,
        latitude: null,
        longitude: null,
        last_heard: 0,
      },
      undefined,
      0,
    );
    expect(result.reason).toBe('direct');
    expect(conn.setContactPath).not.toHaveBeenCalled();
  });

  it('syncs path from map bytes before login (fast path, no getContacts)', async () => {
    const pubKey = makePubKey(0x39);
    const nodeId = pubkeyToNodeId(pubKey);
    const path = new Uint8Array([0x11, 0x22, 0x33, 0x44]);
    const addOrUpdateContact = vi.fn().mockResolvedValue(undefined);
    const getContacts = vi.fn();
    const result = await syncMeshcoreRoomContactPathBeforeLogin(
      { getContacts, setContactPath: vi.fn(), addOrUpdateContact },
      nodeId,
      pubKey,
      {
        long_name: 'Far Room',
        hw_model: 'Room',
        hops_away: 2,
        latitude: null,
        longitude: null,
        last_heard: 1,
      },
      path,
      2,
    );
    expect(result).toEqual({ synced: true, pathByteLen: 4, reason: 'synced' });
    expect(getContacts).not.toHaveBeenCalled();
    expect(addOrUpdateContact).toHaveBeenCalled();
    expect(addOrUpdateContact.mock.calls[0]?.[3]).toBe(3);
  });

  it('flags tableFull when the radio rejects the push with ERR_CODE_TABLE_FULL', async () => {
    const pubKey = makePubKey(0x3a);
    const nodeId = pubkeyToNodeId(pubKey);
    const addOrUpdateContact = vi.fn().mockRejectedValue({ errCode: 3 });
    const node = {
      long_name: 'Far Room',
      hw_model: 'Room',
      hops_away: 2,
      latitude: null,
      longitude: null,
      last_heard: 1,
    };
    const result = await syncMeshcoreRoomContactPathBeforeLogin(
      { getContacts: vi.fn().mockResolvedValue([]), setContactPath: vi.fn(), addOrUpdateContact },
      nodeId,
      pubKey,
      node,
      new Uint8Array([0x11, 0x22, 0x33, 0x44]),
      2,
    );
    expect(result.synced).toBe(false);
    expect(result.reason).toBe('sync_failed');
    expect(result.tableFull).toBe(true);
  });

  it('keeps tableFull when the fast push is table-full but the fallback push succeeds', async () => {
    const pubKey = makePubKey(0x3c);
    const nodeId = pubkeyToNodeId(pubKey);
    const addOrUpdateContact = vi
      .fn()
      .mockRejectedValueOnce({ errCode: 3 })
      .mockResolvedValueOnce(undefined);
    const result = await syncMeshcoreRoomContactPathBeforeLogin(
      { getContacts: vi.fn().mockResolvedValue([]), setContactPath: vi.fn(), addOrUpdateContact },
      nodeId,
      pubKey,
      {
        long_name: 'Far Room',
        hw_model: 'Room',
        hops_away: 2,
        latitude: null,
        longitude: null,
        last_heard: 1,
      },
      new Uint8Array([0x11, 0x22, 0x33, 0x44]),
      2,
    );
    expect(addOrUpdateContact).toHaveBeenCalledTimes(2);
    expect(result).toEqual({ synced: true, pathByteLen: 4, reason: 'synced', tableFull: true });
  });

  it('does not flag tableFull for other push failures', async () => {
    const pubKey = makePubKey(0x3b);
    const nodeId = pubkeyToNodeId(pubKey);
    const result = await syncMeshcoreRoomContactPathBeforeLogin(
      {
        getContacts: vi.fn().mockResolvedValue([]),
        setContactPath: vi.fn(),
        addOrUpdateContact: vi.fn().mockRejectedValue({ errCode: 4 }),
      },
      nodeId,
      pubKey,
      {
        long_name: 'Far Room',
        hw_model: 'Room',
        hops_away: 2,
        latitude: null,
        longitude: null,
        last_heard: 1,
      },
      new Uint8Array([0x11, 0x22, 0x33, 0x44]),
      2,
    );
    expect(result.reason).toBe('sync_failed');
    expect(result.tableFull).toBeUndefined();
  });

  it('ignores leftover buffer bytes when radio outPathLen is zero-hop', async () => {
    const pubKey = makePubKey(0xab);
    const nodeId = pubkeyToNodeId(pubKey);
    const outPath = new Uint8Array(64);
    outPath[0] = 0xaa;
    outPath[1] = 0xbb;
    outPath[2] = 0xcc;
    const contact: MeshCoreContactRaw = {
      publicKey: pubKey,
      type: 3,
      flags: 0,
      advName: 'Room',
      lastAdvert: 1,
      advLat: 0,
      advLon: 0,
      outPathLen: 0,
      outPath,
    };
    const addOrUpdateContact = vi.fn().mockResolvedValue(undefined);
    const result = await syncMeshcoreRoomContactPathBeforeLogin(
      {
        getContacts: vi.fn().mockResolvedValue([contact]),
        setContactPath: vi.fn(),
        addOrUpdateContact,
      },
      nodeId,
      pubKey,
      {
        long_name: 'Room',
        hw_model: 'Room',
        hops_away: 2,
        latitude: null,
        longitude: null,
        last_heard: 1,
      },
      undefined,
      2,
    );
    // Length byte owns the route; leftover hashes after CMD_RESET_PATH / direct hear are not a path.
    expect(result.reason).toBe('no_path');
    expect(addOrUpdateContact).not.toHaveBeenCalled();
  });

  it('syncs multi-hop route bytes when radio outPathLen matches hop count', async () => {
    const pubKey = makePubKey(0xcd);
    const nodeId = pubkeyToNodeId(pubKey);
    const outPath = new Uint8Array(64);
    outPath[0] = 0xaa;
    outPath[1] = 0xbb;
    const contact: MeshCoreContactRaw = {
      publicKey: pubKey,
      type: 3,
      flags: 0,
      advName: 'Room',
      lastAdvert: 1,
      advLat: 0,
      advLon: 0,
      outPathLen: 2,
      outPath,
    };
    const addOrUpdateContact = vi.fn().mockResolvedValue(undefined);
    const result = await syncMeshcoreRoomContactPathBeforeLogin(
      {
        getContacts: vi.fn().mockResolvedValue([contact]),
        setContactPath: vi.fn(),
        addOrUpdateContact,
      },
      nodeId,
      pubKey,
      {
        long_name: 'Room',
        hw_model: 'Room',
        hops_away: 2,
        latitude: null,
        longitude: null,
        last_heard: 1,
      },
      undefined,
      2,
    );
    expect(result.reason).toBe('synced');
    expect(addOrUpdateContact).toHaveBeenCalled();
  });

  it('LORA-08: encodePathLenByte packs 1-byte, 2-byte, and 3-byte descriptors accurately', () => {
    expect(encodePathLenByte(new Uint8Array([0x11, 0x22, 0x33, 0x44]), 1)).toBe(3);
    expect(encodePathLenByte(new Uint8Array([0x11, 0x22]), 2)).toBe(0x41);
    expect(encodePathLenByte(new Uint8Array([0x11, 0x22, 0x33, 0x44]), 2)).toBe(0x42);
    expect(encodePathLenByte(new Uint8Array([0x11, 0x22, 0x33]), 3)).toBe(0x81);
    expect(encodePathLenByte(new Uint8Array([0x11, 0x22, 0x33, 0x44, 0x55, 0x66]), 3)).toBe(0x82);
  });

  it('LORA-08: fast path encodes 2-byte/3-byte outPathLen and preserves companion contact flags', async () => {
    const pubKey = makePubKey(0xce);
    const nodeId = pubkeyToNodeId(pubKey);
    const addOrUpdateContact = vi.fn().mockResolvedValue(undefined);
    const node = {
      long_name: 'MultiHash Room',
      hw_model: 'Room',
      hops_away: 1,
      latitude: null,
      longitude: null,
      last_heard: 1,
    };

    // 2-byte 1-hop route (0x41) preserving flags=0x05
    await syncMeshcoreRoomContactPathBeforeLogin(
      { getContacts: vi.fn(), setContactPath: vi.fn(), addOrUpdateContact },
      nodeId,
      pubKey,
      node,
      new Uint8Array([0xaa, 0xbb]),
      1,
      undefined,
      { companionPathHashMode: 1, contactFlags: 0x05 },
    );
    expect(addOrUpdateContact.mock.calls[0]?.[2]).toBe(0x05);
    expect(addOrUpdateContact.mock.calls[0]?.[3]).toBe(0x41);

    // 3-byte 2-hop route (0x82) preserving flags=0x03
    await syncMeshcoreRoomContactPathBeforeLogin(
      { getContacts: vi.fn(), setContactPath: vi.fn(), addOrUpdateContact },
      nodeId,
      pubKey,
      node,
      new Uint8Array([0x11, 0x22, 0x33, 0x44, 0x55, 0x66]),
      2,
      undefined,
      { companionPathHashMode: 2, contactFlags: 0x03 },
    );
    expect(addOrUpdateContact.mock.calls[1]?.[2]).toBe(0x03);
    expect(addOrUpdateContact.mock.calls[1]?.[3]).toBe(0x82);
  });

  it('LORA-08: fallback decodes negative int8 3-byte outPathLen (-127) and updates hop count when route changes', async () => {
    const pubKey = makePubKey(0xcf);
    const nodeId = pubkeyToNodeId(pubKey);
    const outPath = new Uint8Array(64);
    outPath.set([0x11, 0x22, 0x33]);
    const contact: MeshCoreContactRaw = {
      publicKey: pubKey,
      type: 3,
      flags: 0x07,
      advName: '3B Room',
      lastAdvert: 1,
      advLat: 0,
      advLon: 0,
      // Signed int8 representation of 0x81 (3-byte hash, 1 hop) returned by meshcore.js readInt8().
      outPathLen: -127,
      outPath,
    };
    const addOrUpdateContact = vi.fn().mockResolvedValue(undefined);
    const newTwoHopPath = new Uint8Array([0x11, 0x22, 0x33, 0x44, 0x55, 0x66]);
    const result = await syncMeshcoreRoomContactPathBeforeLogin(
      {
        getContacts: vi.fn().mockResolvedValue([contact]),
        setContactPath: vi.fn(),
        addOrUpdateContact,
      },
      nodeId,
      pubKey,
      undefined, // forces fallback path using getContacts()
      newTwoHopPath,
      2,
    );
    expect(result.reason).toBe('synced');
    expect(addOrUpdateContact.mock.calls[0]?.[2]).toBe(0x07);
    expect(addOrUpdateContact.mock.calls[0]?.[3]).toBe(0x82);
  });
});

describe('resetMeshcoreRoomCompanionSyncSinceForCatchUp', () => {
  it('skips when remove/add APIs are missing', async () => {
    const pubKey = makePubKey(2);
    const conn = { getContacts: vi.fn(), setContactPath: vi.fn() };
    const { resetMeshcoreRoomCompanionSyncSinceForCatchUp } =
      await import('./meshcoreRoomLoginPathSync');
    await expect(
      resetMeshcoreRoomCompanionSyncSinceForCatchUp(conn, pubkeyToNodeId(pubKey), pubKey),
    ).resolves.toBe('skipped');
  });

  it('remove+readds room contact to zero companion sync_since', async () => {
    const pubKey = makePubKey(0x40);
    const nodeId = pubkeyToNodeId(pubKey);
    const contact: MeshCoreContactRaw = {
      publicKey: pubKey,
      type: 3,
      flags: 0,
      outPathLen: 0,
      outPath: new Uint8Array(64),
      advName: 'CatchUp Room',
      lastAdvert: 1,
      advLat: 0,
      advLon: 0,
    };
    const removeContact = vi.fn().mockResolvedValue(undefined);
    const addOrUpdateContact = vi.fn().mockResolvedValue(undefined);
    const conn = {
      getContacts: vi.fn().mockResolvedValue([contact]),
      setContactPath: vi.fn(),
      removeContact,
      addOrUpdateContact,
    };
    const { resetMeshcoreRoomCompanionSyncSinceForCatchUp } =
      await import('./meshcoreRoomLoginPathSync');
    await expect(resetMeshcoreRoomCompanionSyncSinceForCatchUp(conn, nodeId, pubKey)).resolves.toBe(
      'reset',
    );
    expect(removeContact).toHaveBeenCalledWith(pubKey);
    expect(addOrUpdateContact).toHaveBeenCalled();
  });

  it('retries add after remove if the first add fails', async () => {
    const pubKey = makePubKey(0x41);
    const nodeId = pubkeyToNodeId(pubKey);
    const contact: MeshCoreContactRaw = {
      publicKey: pubKey,
      type: 3,
      flags: 0,
      outPathLen: 0,
      outPath: new Uint8Array(64),
      advName: 'Retry Room',
      lastAdvert: 1,
      advLat: 0,
      advLon: 0,
    };
    const removeContact = vi.fn().mockResolvedValue(undefined);
    const addOrUpdateContact = vi
      .fn()
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce(undefined);
    const conn = {
      getContacts: vi.fn().mockResolvedValue([contact]),
      setContactPath: vi.fn(),
      removeContact,
      addOrUpdateContact,
    };
    const { resetMeshcoreRoomCompanionSyncSinceForCatchUp } =
      await import('./meshcoreRoomLoginPathSync');
    await expect(resetMeshcoreRoomCompanionSyncSinceForCatchUp(conn, nodeId, pubKey)).resolves.toBe(
      'reset',
    );
    expect(removeContact).toHaveBeenCalledTimes(1);
    expect(addOrUpdateContact).toHaveBeenCalledTimes(2);
  });

  it('returns failed when both add attempts reject after remove', async () => {
    const pubKey = makePubKey(0x44);
    const nodeId = pubkeyToNodeId(pubKey);
    const contact: MeshCoreContactRaw = {
      publicKey: pubKey,
      type: 3,
      flags: 0,
      outPathLen: 0,
      outPath: new Uint8Array(64),
      advName: 'Missing Room',
      lastAdvert: 1,
      advLat: 0,
      advLon: 0,
    };
    const removeContact = vi.fn().mockResolvedValue(undefined);
    const addOrUpdateContact = vi.fn().mockRejectedValue(new Error('timeout'));
    const conn = {
      getContacts: vi.fn().mockResolvedValue([contact]),
      setContactPath: vi.fn(),
      removeContact,
      addOrUpdateContact,
    };
    const { resetMeshcoreRoomCompanionSyncSinceForCatchUp } =
      await import('./meshcoreRoomLoginPathSync');
    await expect(resetMeshcoreRoomCompanionSyncSinceForCatchUp(conn, nodeId, pubKey)).resolves.toBe(
      'failed',
    );
    expect(removeContact).toHaveBeenCalledTimes(1);
    expect(addOrUpdateContact).toHaveBeenCalledTimes(2);
  });

  it('invokes catch-up remove/add with conn as this', async () => {
    const pubKey = makePubKey(0x43);
    const nodeId = pubkeyToNodeId(pubKey);
    const contact: MeshCoreContactRaw = {
      publicKey: pubKey,
      type: 3,
      flags: 0,
      outPathLen: 0,
      outPath: new Uint8Array(64),
      advName: 'This Room',
      lastAdvert: 1,
      advLat: 0,
      advLon: 0,
    };
    const conn = {
      commands: [] as string[],
      getContacts() {
        return Promise.resolve([contact]);
      },
      setContactPath: vi.fn(),
      removeContact(this: { commands: string[] }) {
        this.commands.push('remove');
        return Promise.resolve();
      },
      addOrUpdateContact(this: { commands: string[] }) {
        this.commands.push('add');
        return Promise.resolve();
      },
    };
    const { resetMeshcoreRoomCompanionSyncSinceForCatchUp } =
      await import('./meshcoreRoomLoginPathSync');
    await expect(resetMeshcoreRoomCompanionSyncSinceForCatchUp(conn, nodeId, pubKey)).resolves.toBe(
      'reset',
    );
    expect(conn.commands).toEqual(['remove', 'add']);
  });

  it('skips catch-up reset when the login abort signal is already aborted', async () => {
    const pubKey = makePubKey(0x42);
    const conn = {
      getContacts: vi.fn(),
      setContactPath: vi.fn(),
      removeContact: vi.fn(),
      addOrUpdateContact: vi.fn(),
    };
    const { resetMeshcoreRoomCompanionSyncSinceForCatchUp } =
      await import('./meshcoreRoomLoginPathSync');
    const signal = AbortSignal.abort();
    await expect(
      resetMeshcoreRoomCompanionSyncSinceForCatchUp(conn, pubkeyToNodeId(pubKey), pubKey, signal),
    ).resolves.toBe('skipped');
    expect(conn.getContacts).not.toHaveBeenCalled();
    expect(conn.removeContact).not.toHaveBeenCalled();
  });
});

describe('addMeshcoreNodeContactToRadio', () => {
  const node = {
    long_name: 'Ridge Repeater',
    hw_model: 'Repeater',
    last_heard: 1_791_800_000,
    latitude: 39.5,
    longitude: -105.25,
  };

  it('adds the node with an unknown (flood) route through the serialized queue', async () => {
    const pubKey = makePubKey(0x6f);
    const addOrUpdateContact = vi.fn().mockResolvedValue(undefined);
    const conn = { getContacts: vi.fn(), setContactPath: vi.fn(), addOrUpdateContact };
    let serializedCalls = 0;
    const runSerialized = <T>(fn: () => Promise<T>): Promise<T> => {
      serializedCalls++;
      return fn();
    };
    await addMeshcoreNodeContactToRadio(conn, pubKey, node, runSerialized);
    expect(serializedCalls).toBe(1);
    expect(addOrUpdateContact).toHaveBeenCalledWith(
      pubKey,
      2,
      0,
      0xff,
      new Uint8Array(64),
      'Ridge Repeater',
      1_791_800_000,
      39_500_000,
      -105_250_000,
    );
  });

  it('truncates a long contact name to 31 UTF-8 bytes without splitting a code point', async () => {
    const pubKey = makePubKey(0x72);
    const addOrUpdateContact = vi.fn().mockResolvedValue(undefined);
    const conn = { getContacts: vi.fn(), setContactPath: vi.fn(), addOrUpdateContact };
    await addMeshcoreNodeContactToRadio(conn, pubKey, {
      ...node,
      long_name: `${'é'.repeat(16)}😀`,
    });
    const advName = addOrUpdateContact.mock.calls[0][5] as string;
    expect(advName).toBe('é'.repeat(15));
    expect(new TextEncoder().encode(advName).length).toBeLessThanOrEqual(31);
  });

  it('maps ERR_CODE_TABLE_FULL to a user message and keeps the radio error as cause', async () => {
    const pubKey = makePubKey(0x70);
    const conn = {
      getContacts: vi.fn(),
      setContactPath: vi.fn(),
      addOrUpdateContact: vi.fn().mockRejectedValue({ errCode: 3 }),
    };
    const err = await addMeshcoreNodeContactToRadio(conn, pubKey, node).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe('meshcore.errors.radioContactTableFull');
    expect((err as Error).cause).toEqual({ errCode: 3 });
  });
});

describe('setMeshcoreRadioContactZeroHop', () => {
  const node = {
    long_name: 'Ridge Repeater',
    hw_model: 'Repeater',
    last_heard: 1_791_800_000,
    latitude: 39.5,
    longitude: -105.25,
  };

  it('rewrites the radio contact with a zero-hop route, keeping its own fields', async () => {
    const pubKey = makePubKey(0x71);
    const outPath = new Uint8Array(64);
    outPath.set([0x1a, 0x2b, 0x3c]);
    const contact: MeshCoreContactRaw = {
      publicKey: pubKey,
      type: 2,
      flags: 1,
      outPathLen: 2,
      outPath,
      advName: 'Radio Name',
      lastAdvert: 1_791_700_000,
      advLat: 1,
      advLon: 2,
    };
    const addOrUpdateContact = vi.fn().mockResolvedValue(undefined);
    const conn = {
      getContacts: vi.fn().mockResolvedValue([contact]),
      setContactPath: vi.fn(),
      addOrUpdateContact,
    };
    await setMeshcoreRadioContactZeroHop(conn, pubkeyToNodeId(pubKey), pubKey, node);
    expect(addOrUpdateContact).toHaveBeenCalledWith(
      pubKey,
      2,
      1,
      0,
      new Uint8Array(64),
      'Radio Name',
      1_791_700_000,
      1,
      2,
    );
  });

  it('adds the node with a zero-hop route when the radio has no contact for it', async () => {
    const pubKey = makePubKey(0x72);
    const addOrUpdateContact = vi.fn().mockResolvedValue(undefined);
    const conn = {
      getContacts: vi.fn().mockResolvedValue([]),
      setContactPath: vi.fn(),
      addOrUpdateContact,
    };
    let serializedCalls = 0;
    const runSerialized = <T>(fn: () => Promise<T>): Promise<T> => {
      serializedCalls++;
      return fn();
    };
    await setMeshcoreRadioContactZeroHop(conn, pubkeyToNodeId(pubKey), pubKey, node, runSerialized);
    expect(serializedCalls).toBe(1);
    expect(addOrUpdateContact).toHaveBeenCalledWith(
      pubKey,
      2,
      0,
      0,
      new Uint8Array(64),
      'Ridge Repeater',
      1_791_800_000,
      39_500_000,
      -105_250_000,
    );
  });

  it('matches the radio contact by its whole public key, not a shared node id', async () => {
    const pubKey = makePubKey(0x74);
    const otherKey = makePubKey(0x75);
    const other: MeshCoreContactRaw = {
      publicKey: otherKey,
      type: 1,
      flags: 3,
      outPathLen: 0x42,
      outPath: new Uint8Array(64),
      advName: 'Someone Else',
      lastAdvert: 1_791_600_000,
      advLat: 7,
      advLon: 8,
    };
    const addOrUpdateContact = vi.fn().mockResolvedValue(undefined);
    const conn = {
      getContacts: vi.fn().mockResolvedValue([other]),
      setContactPath: vi.fn(),
      addOrUpdateContact,
    };
    // The other contact folds to the same 32-bit node id the caller passes.
    const written = await setMeshcoreRadioContactZeroHop(
      conn,
      pubkeyToNodeId(otherKey),
      pubKey,
      node,
    );
    expect(written).toBe(0);
    expect(addOrUpdateContact).toHaveBeenCalledWith(
      pubKey,
      2,
      0,
      0,
      new Uint8Array(64),
      'Ridge Repeater',
      1_791_800_000,
      39_500_000,
      -105_250_000,
    );
  });

  it.each([
    ['a 2-byte route', 0x42, 0, 0x40],
    ['a 3-byte route', 0x81, 0, 0x80],
    ['no route, 2-byte companion', -1, 1, 0x40],
    ['no route, 3-byte companion', -1, 2, 0x80],
    ['no route, 1-byte companion', -1, 0, 0],
  ] as const)(
    'keeps the path hash size when it writes zero hops over %s',
    async (_label, outPathLen, companionMode, expected) => {
      const pubKey = makePubKey(0x75);
      const contact: MeshCoreContactRaw = {
        publicKey: pubKey,
        type: 2,
        flags: 0,
        outPathLen,
        outPath: new Uint8Array(64),
        advName: 'Radio Name',
        lastAdvert: 1,
        advLat: 0,
        advLon: 0,
      };
      const addOrUpdateContact = vi.fn().mockResolvedValue(undefined);
      const conn = {
        getContacts: vi.fn().mockResolvedValue([contact]),
        setContactPath: vi.fn(),
        addOrUpdateContact,
      };
      await expect(
        setMeshcoreRadioContactZeroHop(
          conn,
          pubkeyToNodeId(pubKey),
          pubKey,
          node,
          undefined,
          companionMode,
        ),
      ).resolves.toBe(expected);
      expect(addOrUpdateContact.mock.calls[0]?.[3]).toBe(expected);
    },
  );

  it('maps ERR_CODE_TABLE_FULL to a user message and keeps the radio error as cause', async () => {
    const pubKey = makePubKey(0x73);
    const conn = {
      getContacts: vi.fn().mockResolvedValue([]),
      setContactPath: vi.fn(),
      addOrUpdateContact: vi.fn().mockRejectedValue({ errCode: 3 }),
    };
    const err = await setMeshcoreRadioContactZeroHop(
      conn,
      pubkeyToNodeId(pubKey),
      pubKey,
      node,
    ).catch((e: unknown) => e);
    expect((err as Error).message).toBe('meshcore.errors.radioContactTableFull');
    expect((err as Error).cause).toEqual({ errCode: 3 });
  });

  it('rejects when the radio cannot update contacts', async () => {
    const pubKey = makePubKey(0x74);
    const conn = { getContacts: vi.fn().mockResolvedValue([]), setContactPath: vi.fn() };
    await expect(
      setMeshcoreRadioContactZeroHop(conn, pubkeyToNodeId(pubKey), pubKey, node),
    ).rejects.toThrow('meshcore.errors.radioContactMissing');
  });
});
