import { bytesToHex } from '@/shared/hexBytes';

import { pubKeyPrefixHex } from '../meshcoreUtils';
import { MAX_MESH_ENTITY_CAP, setWithMaxSize } from '../sessionMemoryCaps';

const pubKeyByNodeId = new Map<number, Uint8Array>();
const pubKeyPrefixByHex = new Map<string, number>();

export type MeshcorePubKeyRegistryRefSync = () => void;

let refSyncImpl: MeshcorePubKeyRegistryRefSync | null = null;

/** Registered by {@link useMeshcoreRuntime} to mirror maps into `pubKeyMapRef` / prefix ref. */
export function setMeshcorePubKeyRegistryRefSync(fn: MeshcorePubKeyRegistryRefSync | null): void {
  refSyncImpl = fn;
}

function storePubKey(nodeId: number, publicKey: Uint8Array): void {
  const existingKey = pubKeyByNodeId.get(nodeId);
  if (
    existingKey &&
    bytesToHex(existingKey).toLowerCase() !== bytesToHex(publicKey).toLowerCase()
  ) {
    // Node ids are folded (XOR) from the 32-byte key: a different key with the same id is a
    // collision. Keep the first key so a live advert cannot swap the key used for room login.
    // A full contact sync uses replaceMeshcorePubKeyRegistry() when the radio's list changes.
    console.warn(
      `mcL1597 [meshcorePubKeyRegistry] folded node id collision node=0x${nodeId.toString(16)} — keeping first key`,
    );
    return;
  }
  setWithMaxSize(pubKeyByNodeId, nodeId, publicKey, MAX_MESH_ENTITY_CAP);
  const prefixHex = pubKeyPrefixHex(publicKey);
  const existingNodeId = pubKeyPrefixByHex.get(prefixHex);
  if (existingNodeId != null && existingNodeId !== nodeId) {
    console.warn(
      `mcL0898 [meshcorePubKeyRegistry] 6-byte pubkey prefix collision prefix=${prefixHex} ` +
        `existing=0x${existingNodeId.toString(16)} new=0x${nodeId.toString(16)} — keeping first`,
    );
    return;
  }
  setWithMaxSize(pubKeyPrefixByHex, prefixHex, nodeId, MAX_MESH_ENTITY_CAP);
}

function notifyRefSync(): void {
  refSyncImpl?.();
}

/** Register a 32-byte MeshCore pubkey for DM/trace and prefix-based RX decode. */
export function registerMeshcorePubKey(nodeId: number, publicKey: Uint8Array): void {
  if (publicKey.length !== 32 || nodeId === 0) return;
  storePubKey(nodeId, publicKey);
  notifyRefSync();
}

export function getMeshcorePubKey(nodeId: number): Uint8Array | undefined {
  return pubKeyByNodeId.get(nodeId);
}

/** Drop one node's key (contact delete); keeps the prefix map in sync. */
export function forgetMeshcorePubKey(nodeId: number): void {
  const publicKey = pubKeyByNodeId.get(nodeId);
  if (!publicKey) return;
  pubKeyByNodeId.delete(nodeId);
  const prefixHex = pubKeyPrefixHex(publicKey);
  if (pubKeyPrefixByHex.get(prefixHex) === nodeId) pubKeyPrefixByHex.delete(prefixHex);
  notifyRefSync();
}

export function resolveMeshcoreNodeIdFromPubKeyPrefix(prefixHex: string): number | undefined {
  return pubKeyPrefixByHex.get(prefixHex);
}

/**
 * Resolve a SignedPlain room-author prefix (first 4 pubkey bytes as 8 hex chars).
 * The live registry indexes 6-byte companion prefixes; room wire only carries 4 bytes.
 */
export function resolveMeshcoreNodeIdFromFourBytePubKeyPrefix(
  prefixHex: string,
): number | undefined {
  const normalized = prefixHex.replace(/\s/g, '').toLowerCase();
  if (normalized.length !== 8 || !/^[0-9a-f]{8}$/.test(normalized)) return undefined;
  for (const [nodeId, publicKey] of pubKeyByNodeId) {
    if (publicKey.length < 4) continue;
    const four = Array.from(publicKey.slice(0, 4))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    if (four === normalized) return nodeId;
  }
  return undefined;
}

/** Seed a 4-byte pubkey-prefix → nodeId map from the global registry (room author strip). */
export function seedMeshcoreFourBytePrefixLookupMap(out: Map<string, number>): void {
  for (const [nodeId, publicKey] of pubKeyByNodeId) {
    if (publicKey.length < 4 || nodeId === 0) continue;
    const four = Array.from(publicKey.slice(0, 4))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    if (!out.has(four)) out.set(four, nodeId);
  }
}

/** Seed per-subscription MeshCoreProtocol prefix maps from the global registry (post-connect contacts). */
export function seedMeshcorePrefixLookupMaps(
  nodeIdByPrefix: Map<string, number>,
  pubKeyByNodeIdOut: Map<number, Uint8Array>,
): void {
  for (const [nodeId, publicKey] of pubKeyByNodeId) {
    if (publicKey.length !== 32 || nodeId === 0) continue;
    pubKeyByNodeIdOut.set(nodeId, publicKey);
    nodeIdByPrefix.set(pubKeyPrefixHex(publicKey), nodeId);
  }
}

export function clearMeshcorePubKeyRegistry(): void {
  pubKeyByNodeId.clear();
  pubKeyPrefixByHex.clear();
  notifyRefSync();
}

/** Replace registry from a full contact sync (e.g. `buildNodesFromContacts`). */
export function replaceMeshcorePubKeyRegistry(entries: Iterable<[number, Uint8Array]>): void {
  pubKeyByNodeId.clear();
  pubKeyPrefixByHex.clear();
  for (const [nodeId, publicKey] of entries) {
    if (publicKey.length !== 32 || nodeId === 0) continue;
    storePubKey(nodeId, publicKey);
  }
  notifyRefSync();
}

/** Copy module-level maps into runtime refs (legacy hook compatibility). */
export function copyMeshcorePubKeyRegistryToRefs(
  pubKeyMapRef: Map<number, Uint8Array>,
  pubKeyPrefixMapRef: Map<string, number>,
): void {
  pubKeyMapRef.clear();
  pubKeyPrefixMapRef.clear();
  for (const [nodeId, key] of pubKeyByNodeId) {
    pubKeyMapRef.set(nodeId, key);
    pubKeyPrefixMapRef.set(pubKeyPrefixHex(key), nodeId);
  }
}

/** @internal Test helper */
export function meshcorePubKeyRegistrySize(): number {
  return pubKeyByNodeId.size;
}
