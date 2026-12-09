import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  clearMeshcorePubKeyRegistry,
  forgetMeshcorePubKey,
  getMeshcorePubKey,
  meshcorePubKeyRegistrySize,
  registerMeshcorePubKey,
  resolveMeshcoreNodeIdFromPubKeyPrefix,
  seedMeshcorePrefixLookupMaps,
  setMeshcorePubKeyRegistryRefSync,
} from './meshcorePubKeyRegistry';

describe('meshcorePubKeyRegistry', () => {
  beforeEach(() => {
    setMeshcorePubKeyRegistryRefSync(null);
    clearMeshcorePubKeyRegistry();
  });

  it('registers pubkey and resolves by prefix', () => {
    const pk = new Uint8Array(32);
    for (let i = 0; i < 32; i++) pk[i] = i;
    registerMeshcorePubKey(0x1234, pk);
    expect(meshcorePubKeyRegistrySize()).toBe(1);
    expect(getMeshcorePubKey(0x1234)).toEqual(pk);
    const prefix = Array.from(pk.slice(0, 6))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    expect(resolveMeshcoreNodeIdFromPubKeyPrefix(prefix)).toBe(0x1234);
  });

  it('notifies ref sync after register and clear', () => {
    const sync = vi.fn();
    setMeshcorePubKeyRegistryRefSync(sync);
    const pk = new Uint8Array(32).fill(7);
    registerMeshcorePubKey(0xabcd, pk);
    expect(sync).toHaveBeenCalledTimes(1);
    clearMeshcorePubKeyRegistry();
    expect(sync).toHaveBeenCalledTimes(2);
  });

  it('keeps first node on 6-byte prefix collision', () => {
    const pk1 = new Uint8Array(32);
    const pk2 = new Uint8Array(32);
    for (let i = 0; i < 6; i++) {
      pk1[i] = i + 1;
      pk2[i] = i + 1;
    }
    pk1[31] = 0xaa;
    pk2[31] = 0xbb;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    registerMeshcorePubKey(0x1111, pk1);
    registerMeshcorePubKey(0x2222, pk2);
    const prefix = Array.from(pk1.slice(0, 6))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    expect(resolveMeshcoreNodeIdFromPubKeyPrefix(prefix)).toBe(0x1111);
    expect(getMeshcorePubKey(0x2222)).toEqual(pk2);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('forgets one node key and its prefix without touching others', () => {
    const pk1 = new Uint8Array(32).fill(1);
    const pk2 = new Uint8Array(32).fill(2);
    registerMeshcorePubKey(0x1111, pk1);
    registerMeshcorePubKey(0x2222, pk2);

    forgetMeshcorePubKey(0x1111);

    expect(meshcorePubKeyRegistrySize()).toBe(1);
    expect(getMeshcorePubKey(0x1111)).toBeUndefined();
    expect(getMeshcorePubKey(0x2222)).toEqual(pk2);
    const prefix = Array.from(pk2.slice(0, 6))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    expect(resolveMeshcoreNodeIdFromPubKeyPrefix(prefix)).toBe(0x2222);
  });

  it('keeps the first key when two different keys fold to the same node id', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // Fold is XOR of eight little-endian 4-byte words: words 0/1 cancel the second key's change.
    const first = new Uint8Array(32);
    first[0] = 0x78;
    first[1] = 0x56;
    first[2] = 0x34;
    first[3] = 0x12;
    const second = first.slice();
    second[0] ^= 1;
    second[4] = 1;
    const nodeId = 0x12345678;

    registerMeshcorePubKey(nodeId, first);
    registerMeshcorePubKey(nodeId, second);

    expect(getMeshcorePubKey(nodeId)).toEqual(first);
    expect(meshcorePubKeyRegistrySize()).toBe(1);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('seeds per-subscription prefix maps from the global registry', () => {
    const pk = new Uint8Array(32).fill(9);
    registerMeshcorePubKey(0xbeef, pk);
    const prefixByHex = new Map<string, number>();
    const pubKeyByNodeId = new Map<number, Uint8Array>();
    seedMeshcorePrefixLookupMaps(prefixByHex, pubKeyByNodeId);
    const prefix = Array.from(pk.slice(0, 6))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    expect(prefixByHex.get(prefix)).toBe(0xbeef);
    expect(pubKeyByNodeId.get(0xbeef)).toEqual(pk);
  });
});
