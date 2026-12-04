import { type NodeHashCandidate, resolveNodeId } from '../../shared/meshcoreNodeHash';
import { meshcoreResolvePathSenderFromBytes } from '../../shared/meshcorePathHash';
import { type MeshCoreRfParseOk, parseMeshCoreRfPacket } from '../../shared/meshcoreRfPacketParse';
import {
  decodeMeshCorePathPrefix,
  MESHCORE_PAYLOAD_TYPE_ANON_REQ_NIBBLE,
  MESHCORE_PAYLOAD_TYPE_GRP_TXT_NIBBLE,
  meshCorePayloadTypeNibble,
  meshCorePayloadTypeStringFromByte0,
  meshCoreRouteTypeStringFromByte0,
} from '../../shared/meshcoreRfPath';
import { meshcoreIsSyntheticPlaceholderPubKeyPrefixHex, pubkeyToNodeId } from './meshcoreUtils';
import {
  MESHCORE_ADVERT_PUBKEY_BYTE_LEN,
  MESHCORE_PAYLOAD_TYPE_ADVERT,
} from './rawPacketLogConstants';
import type { MeshNode } from './types';

function pubkeyPrefixHex6(key: Uint8Array): string {
  return Array.from(key.subarray(0, 6), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * MeshCore REQ, RESPONSE, TXT_MSG and PATH payloads start with the destination and source hashes,
 * the first byte of each public key (`PATH_HASH_SIZE` 1 in `Mesh::createDatagram`), then a MAC.
 */
const MESHCORE_DATAGRAM_PAYLOAD_TYPES: ReadonlySet<number> = new Set([0x00, 0x01, 0x02, 0x08]);

export function meshcoreIsDatagramPayloadType(payloadTypeNibble: number): boolean {
  return MESHCORE_DATAGRAM_PAYLOAD_TYPES.has(payloadTypeNibble);
}

/**
 * Sender of a datagram addressed to this radio: the one contact whose key starts with the source
 * hash. The radio only accepts these from its contacts, while a datagram for another node can come
 * from anyone, so those give null, as do ties, our own byte (our echo) and placeholder keys.
 * The prefix scan runs only for packets addressed to us.
 */
function meshcoreResolveDatagramSender(
  destHash: number,
  srcHash: number,
  pubKeyPrefixMap: ReadonlyMap<string, number>,
  selfPublicKey: Uint8Array | null | undefined,
): number | null {
  if (selfPublicKey?.length !== 32) return null;
  if (destHash !== selfPublicKey[0] || srcHash === selfPublicKey[0]) return null;
  const wantHex = srcHash.toString(16).padStart(2, '0');
  let found: number | null = null;
  for (const [prefixHex, nodeId] of pubKeyPrefixMap) {
    if (nodeId === 0 || !prefixHex.toLowerCase().startsWith(wantHex)) continue;
    if (meshcoreIsSyntheticPlaceholderPubKeyPrefixHex(prefixHex)) continue;
    if (found != null && found !== nodeId) return null;
    found = nodeId;
  }
  return found;
}

/**
 * Diagnostics-only best-effort source for a REQ flood that is not addressed to this radio.
 * The datagram carries only a 1-byte source hash, so require a unique contact match and skip
 * self/placeholders; ambiguity returns null rather than guessing.
 */
export function meshcoreResolveDatagramSourceForDiagnostics(
  inner: Uint8Array,
  pubKeyPrefixMap: ReadonlyMap<string, number>,
  selfPublicKey: Uint8Array | null | undefined,
): number | null {
  if (inner.length < 2) return null;
  const srcHash = inner[1];
  if (selfPublicKey?.length === 32 && srcHash === selfPublicKey[0]) return null;
  const wantHex = srcHash.toString(16).padStart(2, '0');
  let found: number | null = null;
  for (const [prefixHex, nodeId] of pubKeyPrefixMap) {
    if (nodeId === 0 || !prefixHex.toLowerCase().startsWith(wantHex)) continue;
    if (meshcoreIsSyntheticPlaceholderPubKeyPrefixHex(prefixHex)) continue;
    if (found != null && found !== nodeId) return null;
    found = nodeId;
  }
  return found;
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * True when the RF frame originated from this device (own advert, loopback TX, etc.).
 * ADVERT payloads always carry a 32-byte pubkey; channel GRP_TXT/tapbacks may not.
 */
export function meshcoreRfIsSelfOriginated(
  raw: Uint8Array,
  selfPublicKey: Uint8Array | null | undefined,
  myNodeId: number,
): boolean {
  if (myNodeId === 0 || selfPublicKey?.length !== 32) return false;

  const parsed = parseMeshCoreRfPacket(raw);
  if (parsed.ok) {
    if (parsed.advert && bytesEqual(parsed.advert.publicKey, selfPublicKey)) return true;
    if (parsed.innerPayload.length >= 32) {
      const key = parsed.innerPayload.subarray(0, 32);
      if (bytesEqual(key, selfPublicKey)) return true;
      if (pubkeyToNodeId(key) === myNodeId) return true;
    }
    const resolved = meshcoreRawPacketResolveFromParsed(parsed, new Map());
    if (resolved === myNodeId) return true;
  }

  for (let i = 0; i <= raw.length - 32; i++) {
    if (bytesEqual(raw.subarray(i, i + 32), selfPublicKey)) return true;
  }
  return false;
}

/**
 * Resolve sender node id for Raw Packets (MeshCore `Packet` after `fromBytes`).
 * - ADVERT: canonical id from first 32 bytes (pubkey), matching contact `node_id` elsewhere.
 * - Other types: REQ/TXT_MSG ciphertext layouts need decryption for names — here we only try the
 *   6-byte pubkey prefix map when those bytes align (legacy / non-encrypted shapes).
 */
export function meshcoreRawPacketResolveFromNodeId(
  pkt: { payload: Uint8Array; payload_type: number },
  pubKeyPrefixMap: Map<string, number>,
): number | null {
  if (
    pkt.payload_type === MESHCORE_PAYLOAD_TYPE_ADVERT &&
    pkt.payload.length >= MESHCORE_ADVERT_PUBKEY_BYTE_LEN
  ) {
    const id = pubkeyToNodeId(pkt.payload.subarray(0, MESHCORE_ADVERT_PUBKEY_BYTE_LEN));
    if (id !== 0) return id;
  }
  if (pkt.payload.length >= 6) {
    const id = pubKeyPrefixMap.get(pubkeyPrefixHex6(pkt.payload)) ?? 0;
    if (id !== 0) return id;
  }
  return null;
}

/** Build routing-hash candidates from a node map (prefers recently heard nodes for strong RSSI). */
export function meshcoreRfNodeHashCandidates(
  nodes: Map<number, MeshNode>,
  excludeNodeId: number,
  options?: { rssi?: number; recentWindowSec?: number },
): NodeHashCandidate[] {
  const nowSec = Math.floor(Date.now() / 1000);
  const recentWindowSec = options?.recentWindowSec ?? 600;
  const preferRecent = options?.rssi !== undefined && options.rssi > -80 && recentWindowSec > 0;
  const recentCutoff = preferRecent ? nowSec - recentWindowSec : 0;
  const all = [...nodes.values()].filter((n) => n.node_id !== excludeNodeId);
  const filtered = recentCutoff > 0 ? all.filter((n) => n.last_heard >= recentCutoff) : all;
  const pool = filtered.length > 0 ? filtered : all;
  return pool.map((n) => ({ node_id: n.node_id, last_heard: n.last_heard }));
}

/**
 * Resolve flood-path originator from routing hashes (tries every hop segment; prefers freshest contact).
 */
export function meshcoreRfResolvePathSender(
  pathBytes: number[],
  candidates: NodeHashCandidate[],
  options?: {
    hashSizeBytes?: 1 | 2 | 3;
    pubKeyByNodeId?: ReadonlyMap<number, Uint8Array>;
  },
): number | null {
  if (pathBytes.length === 0 || candidates.length === 0) return null;
  const hashSizeBytes = options?.hashSizeBytes ?? 1;
  if (hashSizeBytes === 1 && !options?.pubKeyByNodeId) {
    const byId = new Map(candidates.map((c) => [c.node_id, c]));
    let bestId: number | null = null;
    let bestHeard = 0;
    for (const byte of pathBytes) {
      const id = resolveNodeId(byte, candidates);
      if (id == null) continue;
      const heard = byId.get(id)?.last_heard ?? 0;
      if (bestId == null || heard >= bestHeard) {
        bestId = id;
        bestHeard = heard;
      }
    }
    return bestId;
  }
  return meshcoreResolvePathSenderFromBytes(
    pathBytes,
    hashSizeBytes,
    candidates,
    options?.pubKeyByNodeId,
  );
}

/**
 * Resolve sender node id from a full in-house RF parse (preferred for raw log).
 * `selfPublicKey` is needed for REQ / RESPONSE / TXT_MSG / PATH, which carry 1-byte hashes.
 */
export function meshcoreRawPacketResolveFromParsed(
  parsed: MeshCoreRfParseOk,
  pubKeyPrefixMap: Map<string, number>,
  selfPublicKey?: Uint8Array | null,
): number | null {
  const inner = parsed.innerPayload;
  if (
    parsed.payloadTypeNibble === MESHCORE_PAYLOAD_TYPE_ADVERT &&
    inner.length >= MESHCORE_ADVERT_PUBKEY_BYTE_LEN
  ) {
    if (parsed.advert) {
      const id = pubkeyToNodeId(parsed.advert.publicKey);
      if (id !== 0) return id;
    }
    const key = inner.subarray(0, MESHCORE_ADVERT_PUBKEY_BYTE_LEN);
    const id = pubkeyToNodeId(key);
    if (id !== 0) return id;
    const mapped = pubKeyPrefixMap.get(pubkeyPrefixHex6(key)) ?? 0;
    if (mapped !== 0) return mapped;
  } else if (parsed.payloadTypeNibble === MESHCORE_PAYLOAD_TYPE_ANON_REQ_NIBBLE) {
    // ANON_REQ inner: dest_hash(1) | sender_pubkey(32) | mac(2) | ciphertext
    if (inner.length >= 33) {
      const key = inner.subarray(1, 33);
      const id = pubkeyToNodeId(key);
      if (id !== 0) return id;
      const mapped = pubKeyPrefixMap.get(pubkeyPrefixHex6(key)) ?? 0;
      if (mapped !== 0) return mapped;
    }
  } else if (meshcoreIsDatagramPayloadType(parsed.payloadTypeNibble)) {
    if (inner.length < 2) return null;
    return meshcoreResolveDatagramSender(inner[0], inner[1], pubKeyPrefixMap, selfPublicKey);
  } else if (
    parsed.payloadTypeNibble !== MESHCORE_PAYLOAD_TYPE_GRP_TXT_NIBBLE &&
    inner.length >= 6
  ) {
    // GRP_TXT inner starts with channel_hash, not a pubkey prefix — skip prefix lookup
    const mapped = pubKeyPrefixMap.get(pubkeyPrefixHex6(inner)) ?? 0;
    if (mapped !== 0) return mapped;
  }
  return null;
}

/**
 * When `Packet.fromBytes` throws, recover route/payload labels, hop count, and (for ADVERT) sender
 * from the raw RF buffer using the same path-prefix layout as main `meshcore-path-decoder`.
 */
export function meshcoreRawPacketLogFromBytesFallback(
  raw: Uint8Array,
  pubKeyPrefixMap: Map<string, number>,
  selfPublicKey?: Uint8Array | null,
): {
  routeTypeString: string;
  payloadTypeString: string;
  hopCount: number;
  pathBytes: number[];
  pathHashSizeBytes: 1 | 2 | 3;
  fromNodeId: number | null;
} | null {
  try {
    const { hops, pathEndOffset, path, hashSizeBytes } = decodeMeshCorePathPrefix(raw);
    const byte0 = raw[0];
    const routeTypeString = meshCoreRouteTypeStringFromByte0(byte0);
    const payloadTypeString = meshCorePayloadTypeStringFromByte0(byte0);
    const payloadNibble = meshCorePayloadTypeNibble(byte0);
    let fromNodeId: number | null = null;
    if (payloadNibble === MESHCORE_PAYLOAD_TYPE_ADVERT) {
      if (raw.length >= pathEndOffset + MESHCORE_ADVERT_PUBKEY_BYTE_LEN) {
        const key = raw.subarray(pathEndOffset, pathEndOffset + MESHCORE_ADVERT_PUBKEY_BYTE_LEN);
        const id = pubkeyToNodeId(key);
        if (id !== 0) {
          fromNodeId = id;
        } else if (raw.length >= pathEndOffset + 6) {
          const prefix = pubkeyPrefixHex6(key);
          const mapped = pubKeyPrefixMap.get(prefix) ?? 0;
          if (mapped !== 0) fromNodeId = mapped;
        }
      }
    } else if (payloadNibble === MESHCORE_PAYLOAD_TYPE_ANON_REQ_NIBBLE) {
      // ANON_REQ inner: dest_hash(1) | sender_pubkey(32) | mac(2) | ciphertext
      if (raw.length >= pathEndOffset + 33) {
        const key = raw.subarray(pathEndOffset + 1, pathEndOffset + 33);
        const id = pubkeyToNodeId(key);
        if (id !== 0) {
          fromNodeId = id;
        } else {
          const prefix = pubkeyPrefixHex6(key);
          const mapped = pubKeyPrefixMap.get(prefix) ?? 0;
          if (mapped !== 0) fromNodeId = mapped;
        }
      }
    } else if (meshcoreIsDatagramPayloadType(payloadNibble)) {
      if (raw.length >= pathEndOffset + 2) {
        fromNodeId = meshcoreResolveDatagramSender(
          raw[pathEndOffset],
          raw[pathEndOffset + 1],
          pubKeyPrefixMap,
          selfPublicKey,
        );
      }
    } else if (
      payloadNibble !== MESHCORE_PAYLOAD_TYPE_GRP_TXT_NIBBLE &&
      raw.length >= pathEndOffset + 6
    ) {
      // GRP_TXT inner starts with channel_hash, not a pubkey prefix — skip prefix lookup
      const inner = raw.subarray(pathEndOffset);
      const mapped = pubKeyPrefixMap.get(pubkeyPrefixHex6(inner)) ?? 0;
      if (mapped !== 0) fromNodeId = mapped;
    }
    return {
      routeTypeString,
      payloadTypeString,
      hopCount: hops,
      pathBytes: path,
      pathHashSizeBytes: hashSizeBytes,
      fromNodeId,
    };
  } catch (e: unknown) {
    console.debug('[renderer/lib/meshcoreRawPacketSender] catch:', e);

    return null;
  }
}
