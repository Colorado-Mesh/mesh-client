import type { HeardRepeater } from '@/renderer/lib/relayCoverage/relayCoverageStore';
import { useRelayCoverageStore } from '@/renderer/lib/relayCoverage/relayCoverageStore';
import type { IdentityId } from '@/renderer/lib/types';
import { decodeMeshcoreGroupText, meshcoreChannelHash } from '@/shared/meshcoreGroupText';
import { meshcoreNodeHash, type NodeHashCandidate } from '@/shared/meshcoreNodeHash';
import { meshcoreSplitPathHashSegments } from '@/shared/meshcorePathHash';
import {
  type MeshCorePathInvariantPayloadId,
  meshCorePathInvariantPayloadIdsEqual,
} from '@/shared/meshcoreRfPacketParse';

/** Window after a channel TX during which we credit rebroadcasts to that message.
 * Large meshes often need ≥60s for multi-hop floods to return; keep headroom. */
export const MESHCORE_HEARD_REPEAT_WINDOW_MS = 120_000;

export type MeshcoreHashSizeBytes = 1 | 2 | 3;

export type MeshcoreHeardRepeater = HeardRepeater;

/** Seconds before the recorded send time a decrypted GRP_TXT timestamp may fall (clock rounding). */
const OWN_GRP_TXT_TIMESTAMP_EARLY_SEC = 2;

/** What our own channel flood decrypts to; used to recognise its rebroadcasts. */
export interface MeshcoreOwnChannelFloodExpectation {
  channelIndex: number;
  /** Radio node name; firmware prefixes channel text with `"name: "`. */
  senderName: string;
  wireText: string;
  sentAtSec: number;
}

interface PendingWindow {
  messageId: string;
  identityId: IdentityId;
  openedAt: number;
  windowMs: number;
  expect?: MeshcoreOwnChannelFloodExpectation;
  /**
   * Path-invariant flood id (type||payload). Bound from own TX or a GRP_TXT that decrypts to
   * {@link expect}; once set, only matching rebroadcasts credit.
   */
  payloadIdentity?: MeshCorePathInvariantPayloadId;
}

/** Keep at most this many concurrent open listen windows per identity (120s TTL each). */
const MAX_OPEN_WINDOWS_PER_IDENTITY = 8;

/** Recent open listen windows per identity (oldest → newest). */
const pendingByIdentity = new Map<IdentityId, PendingWindow[]>();

/** Radio channel secrets by index, published by the MeshCore runtime. */
const channelSecretsByIndex = new Map<number, Uint8Array>();

export function setMeshcoreHeardRepeatChannelSecrets(
  channels: readonly { index: number; secret: Uint8Array }[],
): void {
  channelSecretsByIndex.clear();
  for (const ch of channels) {
    if (ch.secret.length === 16) channelSecretsByIndex.set(ch.index, ch.secret);
  }
}

/** Configured channel keys by radio channel index (also read by the late hop correction). */
export function getMeshcoreChannelSecretsByIndex(): ReadonlyMap<number, Uint8Array> {
  return channelSecretsByIndex;
}

export function clearMeshcoreHeardRepeatChannelSecrets(): void {
  channelSecretsByIndex.clear();
}

export function resetHeardRepeatWindowsForTests(): void {
  pendingByIdentity.clear();
  channelSecretsByIndex.clear();
}

/** True when a GRP_TXT inner payload decrypts to our expected channel message. */
function grpTxtMatchesExpectation(
  innerPayload: Uint8Array,
  expect: MeshcoreOwnChannelFloodExpectation,
  windowMs: number,
): boolean {
  const secret = channelSecretsByIndex.get(expect.channelIndex);
  if (!secret || innerPayload.length === 0) return false;
  if (innerPayload[0] !== meshcoreChannelHash(secret)) return false;
  const decoded = decodeMeshcoreGroupText(secret, innerPayload);
  if (!decoded) return false;
  const latestSec = expect.sentAtSec + Math.ceil(windowMs / 1000);
  if (
    decoded.timestampSec < expect.sentAtSec - OWN_GRP_TXT_TIMESTAMP_EARLY_SEC ||
    decoded.timestampSec > latestSec
  ) {
    return false;
  }
  return decoded.text === `${expect.senderName}: ${expect.wireText}`;
}

/** Drop all listen windows for an identity (disconnect / session teardown). */
export function clearHeardRepeatWindow(identityId: IdentityId): void {
  pendingByIdentity.delete(identityId);
}

/** Drop the listen window matching `messageId` without disturbing other open sends. */
export function clearHeardRepeatWindowIfMessage(identityId: IdentityId, messageId: string): void {
  const list = pendingByIdentity.get(identityId);
  if (!list) return;
  const next = list.filter((w) => w.messageId !== messageId);
  if (next.length === 0) {
    pendingByIdentity.delete(identityId);
  } else if (next.length !== list.length) {
    pendingByIdentity.set(identityId, next);
  }
}

/** Keep the listen window message id in sync when the bubble id is renamed. */
export function renameHeardRepeatWindowMessageId(
  identityId: IdentityId,
  fromMessageId: string,
  toMessageId: string,
): void {
  if (fromMessageId === toMessageId) return;
  const list = pendingByIdentity.get(identityId);
  if (!list?.some((w) => w.messageId === fromMessageId)) return;
  pendingByIdentity.set(
    identityId,
    list.map((w) => (w.messageId === fromMessageId ? { ...w, messageId: toMessageId } : w)),
  );
}

function activeWindows(identityId: IdentityId, now: number): PendingWindow[] {
  const list = pendingByIdentity.get(identityId);
  if (!list || list.length === 0) return [];
  const live = list.filter((w) => now - w.openedAt <= w.windowMs);
  if (live.length === 0) {
    pendingByIdentity.delete(identityId);
    return [];
  }
  if (live.length !== list.length) {
    pendingByIdentity.set(identityId, live);
  }
  return live;
}

export function openHeardRepeatWindow(
  identityId: IdentityId,
  messageId: string,
  windowMs: number = MESHCORE_HEARD_REPEAT_WINDOW_MS,
  openedAt: number = Date.now(),
  expect?: MeshcoreOwnChannelFloodExpectation,
): void {
  const live = activeWindows(identityId, openedAt);
  const prev = live.at(-1);
  if (prev && prev.messageId !== messageId) {
    // Drop the prior bubble's empty confirmed seed so back-to-back sends do not leave orphan
    // empty coverage entries; if a late rebroadcast later matches prev's expectation/payload,
    // recordMeshcoreRfRx will recreate its coverage entry with the credited repeaters.
    const prior = useRelayCoverageStore.getState().coverageFor(identityId, prev.messageId);
    if (
      prior?.protocol === 'meshcore' &&
      prior.mode === 'confirmed' &&
      (prior.heardRepeaters?.length ?? 0) === 0
    ) {
      useRelayCoverageStore.getState().remove(identityId, prev.messageId);
    }
  }
  // Retain earlier windows that carry a payload identity or channel expectation so late
  // rebroadcasts for an earlier message still credit after a follow-up message is sent.
  const retained = live.filter(
    (w) => w.messageId !== messageId && (w.payloadIdentity != null || w.expect != null),
  );
  retained.push({
    identityId,
    messageId,
    openedAt,
    windowMs,
    ...(expect ? { expect } : {}),
  });
  const bounded =
    retained.length > MAX_OPEN_WINDOWS_PER_IDENTITY
      ? retained.slice(retained.length - MAX_OPEN_WINDOWS_PER_IDENTITY)
      : retained;
  pendingByIdentity.set(identityId, bounded);
  useRelayCoverageStore.getState().set(identityId, messageId, {
    protocol: 'meshcore',
    mode: 'confirmed',
    heardRepeaters: [],
  });
}

/** True when a non-expired listen window is open for this identity (same rule as credit path). */
export function hasOpenHeardRepeatWindow(
  identityId: IdentityId,
  now: number = Date.now(),
): boolean {
  return activeWindows(identityId, now).length > 0;
}

function prefixMatches(pubKey: Uint8Array, segment: Uint8Array): boolean {
  if (segment.length === 0 || pubKey.length < segment.length) return false;
  for (let i = 0; i < segment.length; i++) {
    if ((pubKey[i] & 0xff) !== (segment[i] & 0xff)) return false;
  }
  return true;
}

/**
 * All known nodes matching a path-hash segment, freshest first.
 * Unlike {@link meshcoreResolveNodeFromPathPrefix}, does not collapse collisions to one id —
 * callers can prefer Repeater/Room among matches.
 */
export function listMeshcorePathPrefixMatches(
  prefixBytes: Uint8Array,
  candidates: readonly NodeHashCandidate[],
  pubKeyByNodeId?: ReadonlyMap<number, Uint8Array>,
): number[] {
  if (prefixBytes.length === 0 || candidates.length === 0) return [];

  const matches: NodeHashCandidate[] = [];
  if (prefixBytes.length === 1) {
    // Air format: 1-byte path hash = first pubkey byte. XOR-fold of node_id is fallback only.
    const prefix = prefixBytes[0] & 0xff;
    for (const node of candidates) {
      const pubKey = pubKeyByNodeId?.get(node.node_id);
      if (pubKey && pubKey.length > 0) {
        if ((pubKey[0] & 0xff) === prefix) matches.push(node);
      } else if (meshcoreNodeHash(node.node_id) === prefix) {
        matches.push(node);
      }
    }
  } else {
    for (const node of candidates) {
      const pubKey = pubKeyByNodeId?.get(node.node_id);
      if (!pubKey || !prefixMatches(pubKey, prefixBytes)) continue;
      matches.push(node);
    }
  }

  matches.sort((a, b) => b.last_heard - a.last_heard);
  return matches.map((m) => m.node_id);
}

/** Stable negative id for an unresolved on-air path segment (avoids real node_id space). */
function syntheticHeardNodeIdFromPathSegment(segment: Uint8Array): number {
  let h = 0x811c9dc5;
  for (const byte of segment) {
    h ^= byte;
    h = Math.imul(h, 0x01000193);
  }
  // Force signed high bit → always negative in JS (real node ids use >>> 0, so ≥ 0).
  return h | 0x80000000 | 0;
}

/** True when `nodeId` was minted by {@link syntheticHeardNodeIdFromPathSegment} (negative). */
export function isSyntheticHeardNodeId(nodeId: number): boolean {
  return nodeId < 0;
}

function pathSegmentHex(segment: Uint8Array): string {
  return Array.from(segment, (b) => (b & 0xff).toString(16).padStart(2, '0')).join('');
}

/**
 * True when a path segment matches this node's routing hash.
 * MeshCore flood paths do **not** include the originator — only forwarders append
 * hashes — so this is used to skip self if it ever appears, not as an origin gate.
 */
function meshcorePathOriginIsSelf(
  firstSegment: Uint8Array,
  myNodeNum: number,
  pathHashSizeBytes: MeshcoreHashSizeBytes,
  myPubKey?: Uint8Array | null,
): boolean {
  if (firstSegment.length === 0) return false;
  if (pathHashSizeBytes === 1) {
    if (myPubKey && myPubKey.length > 0) {
      return (firstSegment[0] & 0xff) === (myPubKey[0] & 0xff);
    }
    return (firstSegment[0] & 0xff) === meshcoreNodeHash(myNodeNum);
  }
  if (!myPubKey || myPubKey.length < pathHashSizeBytes) return false;
  return prefixMatches(myPubKey, firstSegment);
}

export interface RecordMeshcoreRfRxArgs {
  identityId: IdentityId;
  isOwnMeshcoreTx: boolean;
  /**
   * GRP_TXT channel floods do not carry a cleartext originator pubkey, so
   * `isOwnMeshcoreTx` is usually false on repeater overhears. When true, the packet
   * is credited only once it (or an earlier rebroadcast of the same payload) decrypts
   * to the window's {@link MeshcoreOwnChannelFloodExpectation}.
   */
  treatAsOwnChannelFlood?: boolean;
  pathBytes: readonly number[];
  pathHashSizeBytes: MeshcoreHashSizeBytes;
  myNodeNum: number;
  /** Used to skip self on path segments; prefer pubkey prefix over XOR-fold. */
  myPubKey?: Uint8Array | null;
  /**
   * Path-invariant flood id ({@link MeshCorePathInvariantPayloadId}). When the
   * window already bound an id, mismatched packets are ignored (foreign floods).
   * Own TX, or a GRP_TXT whose `innerPayload` decrypts to the expectation, binds the id.
   */
  payloadIdentity?: MeshCorePathInvariantPayloadId | null;
  snr?: number;
  rssi?: number;
  now?: number;
  candidates: readonly NodeHashCandidate[];
  pubKeyByNodeId?: ReadonlyMap<number, Uint8Array>;
  /** Repeater/Room only; return null for other roles (Chat / users are never credited). */
  resolveRepeater: (nodeId: number) => MeshcoreHeardRepeater | null;
}

/**
 * Credit flood-path forwarder hashes on a channel-flood / own-TX RF overhear to the open TX window.
 *
 * Correlation:
 * - Bind the path-invariant payload id from own-TX echo, or from a GRP_TXT that decrypts with the
 *   send's channel secret to `"senderName: wireText"` with a timestamp near the send.
 * - Once bound, mismatched ids are ignored. Unbound windows never credit GRP_TXT forwarders,
 *   so other people's channel traffic in the window does not count as "Heard by".
 */
export function recordMeshcoreRfRx(args: RecordMeshcoreRfRxArgs): void {
  const {
    identityId,
    isOwnMeshcoreTx,
    treatAsOwnChannelFlood,
    pathBytes,
    pathHashSizeBytes,
    myNodeNum,
    myPubKey,
    payloadIdentity,
    snr,
    rssi,
    candidates,
    pubKeyByNodeId,
    resolveRepeater,
  } = args;
  const now = args.now ?? Date.now();
  if (!isOwnMeshcoreTx && !treatAsOwnChannelFlood) return;
  const windows = activeWindows(identityId, now);
  if (windows.length === 0) return;

  const incomingId = payloadIdentity ?? null;
  let target: PendingWindow | null = null;

  // 1. Prefer an exact payload-identity match across any open window (newest first).
  if (incomingId) {
    for (let i = windows.length - 1; i >= 0; i--) {
      const candidate = windows[i];
      if (
        candidate.payloadIdentity &&
        meshCorePathInvariantPayloadIdsEqual(candidate.payloadIdentity, incomingId)
      ) {
        target = candidate;
        break;
      }
    }
  }

  // 2. Otherwise match an unbound channel-flood window whose expectation decrypts this GRP_TXT.
  if (!target && incomingId && !isOwnMeshcoreTx && treatAsOwnChannelFlood) {
    for (let i = windows.length - 1; i >= 0; i--) {
      const candidate = windows[i];
      if (
        !candidate.payloadIdentity &&
        candidate.expect != null &&
        grpTxtMatchesExpectation(incomingId.innerPayload, candidate.expect, candidate.windowMs)
      ) {
        candidate.payloadIdentity = incomingId;
        target = candidate;
        break;
      }
    }
  }

  // 3. Fall back to the latest open window for self-originated TX echoes (binding if unbound).
  if (!target && isOwnMeshcoreTx) {
    const latest = windows[windows.length - 1];
    if (!latest.payloadIdentity) {
      if (incomingId) {
        latest.payloadIdentity = incomingId;
      }
      target = latest;
    } else if (!incomingId) {
      target = latest;
    }
  }

  if (!target) return;

  if (pathBytes.length === 0) return;

  const segments = meshcoreSplitPathHashSegments(pathBytes, pathHashSizeBytes);
  if (segments.length === 0) return;

  const prev =
    useRelayCoverageStore.getState().coverageFor(identityId, target.messageId)?.heardRepeaters ??
    [];
  const byId = new Map<number, HeardRepeater>(prev.map((r) => [r.nodeId, r]));
  let changed = false;

  for (const segment of segments) {
    const matches = listMeshcorePathPrefixMatches(segment, candidates, pubKeyByNodeId);
    let credited: MeshcoreHeardRepeater | null = null;
    let skippedSelf = false;

    for (const nodeId of matches) {
      if (nodeId === myNodeNum) {
        skippedSelf = true;
        continue;
      }
      const repeater = resolveRepeater(nodeId);
      if (repeater) {
        credited = repeater;
        break;
      }
    }
    if (!credited && meshcorePathOriginIsSelf(segment, myNodeNum, pathHashSizeBytes, myPubKey)) {
      skippedSelf = true;
    }
    // Flood path hops are forwarders. Unresolved hashes still prove network reach.
    if (!credited && !skippedSelf && matches.length === 0 && segment.length > 0) {
      const hex = pathSegmentHex(segment);
      credited = {
        nodeId: syntheticHeardNodeIdFromPathSegment(segment),
        name: hex,
      };
    }
    if (!credited) continue;

    const next: HeardRepeater = {
      nodeId: credited.nodeId,
      name: credited.name,
      snr: snr ?? credited.snr,
      rssi: rssi ?? credited.rssi,
    };
    const existing = byId.get(next.nodeId);
    if (
      existing &&
      existing.name === next.name &&
      existing.snr === next.snr &&
      existing.rssi === next.rssi
    ) {
      continue;
    }
    byId.set(next.nodeId, next);
    changed = true;
  }

  if (!changed && byId.size === prev.length) return;

  useRelayCoverageStore.getState().set(identityId, target.messageId, {
    protocol: 'meshcore',
    mode: 'confirmed',
    heardRepeaters: [...byId.values()],
  });
}

/** True when MeshCore contact `hw_model` is a relay role we prefer for heard-repeat. */
export function isMeshcoreHeardRepeatRole(hwModel: string | null | undefined): boolean {
  return hwModel === 'Repeater' || hwModel === 'Room';
}

export function resolveMeshcoreHeardRepeaterFromNode(
  nodeId: number,
  node: { long_name?: string | null; short_name?: string | null; hw_model?: string | null } | null,
): MeshcoreHeardRepeater | null {
  if (!node || !isMeshcoreHeardRepeatRole(node.hw_model)) return null;
  const name = node.long_name?.trim() || node.short_name?.trim() || undefined;
  return { nodeId, name };
}
