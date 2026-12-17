/** Windowed, privacy-preserving analytics over MeshCore session RX observations. */
import type { NodeHashCandidate } from '@/shared/meshcoreNodeHash';

import {
  isMeshcoreHeardRepeatRole,
  listMeshcorePathPrefixMatches,
} from './meshcore/heardRepeatTracker';
import { getMeshcorePubKey } from './meshcore/meshcorePubKeyRegistry';
import { meshcoreIsSyntheticPlaceholderPubKeyHex } from './meshcoreUtils';
import { haversineDistanceKm } from './nodeStatus';
import type { MeshNode } from './types';

export interface MeshcoreObservedPacket {
  ts: number;
  snr: number;
  rssi: number;
  raw: Uint8Array;
  parseOk?: boolean;
  routeTypeString: string | null;
  payloadTypeString: string | null;
  hopCount: number;
  pathBytes: number[];
  pathHashSizeBytes: 1 | 2 | 3;
  fromNodeId: number | null;
  advertName: string | null;
  advertTimestampSec: number | null;
}

export interface MeshcoreObservationCountRow {
  key: string;
  count: number;
  share: number;
}

export interface MeshcoreObservationTalker {
  nodeId: number;
  count: number;
  floodCount: number;
  lastTs: number;
}

export interface MeshcoreObservationAdvert {
  nodeId: number | null;
  name: string;
  count: number;
  lastTs: number;
  snr: number;
  hops: number;
  pathSignatures: number;
}

export interface MeshcoreObservationRepeater {
  nodeId: number;
  count: number;
  lastTs: number;
}

export interface MeshcoreObservationLink {
  from: number;
  to: number;
  count: number;
}

export interface MeshcoreObservationSignal {
  nodeId: number;
  samples: number;
  min: number;
  max: number;
  latest: number;
}

export interface MeshcoreObservationDx {
  nodeId: number;
  distanceKm: number;
  snr: number;
  lastTs: number;
}

export interface MeshcoreObservationAnalytics {
  total: number;
  floodCount: number;
  directCount: number;
  trafficMix: MeshcoreObservationCountRow[];
  hops: MeshcoreObservationCountRow[];
  hashSizes: MeshcoreObservationCountRow[];
  packetSizes: MeshcoreObservationCountRow[];
  talkers: MeshcoreObservationTalker[];
  adverts: MeshcoreObservationAdvert[];
  repeatersHeard: MeshcoreObservationRepeater[];
  links: MeshcoreObservationLink[];
  backbone: MeshcoreObservationRepeater[];
  routeFlap: { nodeId: number; routeChanges: number; paths: number }[];
  signals: MeshcoreObservationSignal[];
  dx: MeshcoreObservationDx[];
}

function countRows(
  counts: Map<string, number>,
  total: number,
  order?: string[],
): MeshcoreObservationCountRow[] {
  const keys = order ?? [...counts.keys()];
  return keys
    .filter((key) => (counts.get(key) ?? 0) > 0)
    .map((key) => ({
      key,
      count: counts.get(key) ?? 0,
      share: total > 0 ? ((counts.get(key) ?? 0) / total) * 100 : 0,
    }));
}

function addCount(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}

function bytesFromHex(hex: string): Uint8Array | null {
  if (hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function isValidPosition(lat: number, lon: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= -90 &&
    lat <= 90 &&
    lon >= -180 &&
    lon <= 180 &&
    !(lat === 0 && lon === 0)
  );
}

function prefixKeyFromBytes(
  bytes: readonly number[] | Uint8Array,
  offset: number,
  size: number,
): string {
  let out = `${size}:`;
  for (let i = 0; i < size; i += 1) {
    out += (bytes[offset + i] ?? 0).toString(16).padStart(2, '0');
  }
  return out;
}

function relayCandidates(nodes: ReadonlyMap<number, MeshNode>): {
  candidates: NodeHashCandidate[];
  pubKeyByNodeId: Map<number, Uint8Array>;
  bestByPrefix: Map<string, number>;
} {
  const candidates: NodeHashCandidate[] = [];
  const pubKeyByNodeId = new Map<number, Uint8Array>();
  for (const [nodeId, node] of nodes) {
    if (!isMeshcoreHeardRepeatRole(node.hw_model)) continue;
    const persistedHex =
      node.public_key_hex && !meshcoreIsSyntheticPlaceholderPubKeyHex(node.public_key_hex)
        ? node.public_key_hex
        : null;
    const key = getMeshcorePubKey(nodeId) ?? (persistedHex ? bytesFromHex(persistedHex) : null);
    if (key?.length !== 32) continue;
    candidates.push({ node_id: nodeId, last_heard: node.last_heard });
    pubKeyByNodeId.set(nodeId, key);
  }
  // Pre-index best candidate per 1/2/3-byte prefix (highest last_heard, then lowest node_id)
  // matching listMeshcorePathPrefixMatches without O(P * H * C) linear scans.
  const ordered = [...candidates].toSorted(
    (a, b) => b.last_heard - a.last_heard || a.node_id - b.node_id,
  );
  const bestByPrefix = new Map<string, number>();
  for (const candidate of ordered) {
    const key = pubKeyByNodeId.get(candidate.node_id);
    if (!key) continue;
    for (const size of [1, 2, 3] as const) {
      const prefix = prefixKeyFromBytes(key, 0, size);
      if (!bestByPrefix.has(prefix)) bestByPrefix.set(prefix, candidate.node_id);
    }
  }
  return { candidates, pubKeyByNodeId, bestByPrefix };
}

export function resolveObservationRelays(
  packet: Pick<MeshcoreObservedPacket, 'pathBytes' | 'pathHashSizeBytes'>,
  candidates: readonly NodeHashCandidate[],
  pubKeyByNodeId: ReadonlyMap<number, Uint8Array>,
): (number | null)[] {
  const size = packet.pathHashSizeBytes;
  const relays: (number | null)[] = [];
  for (let offset = 0; offset + size <= packet.pathBytes.length; offset += size) {
    const segment = new Uint8Array(packet.pathBytes.slice(offset, offset + size));
    const matches = listMeshcorePathPrefixMatches(segment, candidates, pubKeyByNodeId);
    // Keep an explicit gap so links are only inferred between adjacent original hops.
    relays.push(matches.length > 0 ? matches[0] : null);
  }
  return relays;
}

/**
 * Aggregate packets inside [nowMs - windowMs, nowMs]. Counts and signal values only;
 * no message payloads are read or returned. Relay/link inference is best-effort from the
 * path hashes and known Repeater/Room public keys.
 */
export function buildMeshcoreObservationAnalytics(input: {
  packets: readonly MeshcoreObservedPacket[];
  nowMs: number;
  windowMs: number;
  nodes: ReadonlyMap<number, MeshNode>;
  ourPosition?: { lat: number; lon: number } | null;
  unknownTypeLabel?: string;
}): MeshcoreObservationAnalytics {
  const fromTs = input.nowMs - input.windowMs;
  const packets = input.packets.filter(
    (packet) => packet.parseOk !== false && packet.ts >= fromTs && packet.ts <= input.nowMs,
  );
  const total = packets.length;
  const unknownType = input.unknownTypeLabel?.trim() || 'Unknown';
  const typeCounts = new Map<string, number>();
  const hopCounts = new Map<string, number>();
  const hashCounts = new Map<string, number>();
  const sizeCounts = new Map<string, number>();
  const talkerMap = new Map<number, MeshcoreObservationTalker>();
  const advertMap = new Map<string, MeshcoreObservationAdvert & { paths: Set<string> }>();
  const repeaterMap = new Map<number, MeshcoreObservationRepeater>();
  const linkMap = new Map<string, MeshcoreObservationLink>();
  const routeEvents = new Map<number, { ts: number; pathSig: string }[]>();
  const signalMap = new Map<
    number,
    { min: number; max: number; latest: number; count: number; lastTs: number }
  >();
  const dxMap = new Map<number, MeshcoreObservationDx>();
  const { bestByPrefix } = relayCandidates(input.nodes);
  const validOurPosition =
    input.ourPosition && isValidPosition(input.ourPosition.lat, input.ourPosition.lon)
      ? input.ourPosition
      : null;
  let floodCount = 0;
  let directCount = 0;

  for (const packet of packets) {
    const type = packet.payloadTypeString?.trim() || unknownType;
    addCount(typeCounts, type);
    if (Number.isFinite(packet.hopCount) && packet.hopCount >= 0) {
      const hopInt = Math.floor(packet.hopCount);
      addCount(hopCounts, hopInt >= 7 ? '7+' : String(hopInt));
    }
    addCount(hashCounts, `${packet.pathHashSizeBytes} B`);
    const size = packet.raw.length;
    const bucket = size < 32 ? '<32 B' : size < 64 ? '32–63 B' : size < 128 ? '64–127 B' : '128+ B';
    addCount(sizeCounts, bucket);
    const routeType = (packet.routeTypeString ?? '').trim().toLowerCase();
    const flood = routeType.includes('flood');
    const direct = routeType.includes('direct');
    if (flood) floodCount += 1;
    else if (direct) directCount += 1;
    const pathSig = `${packet.pathHashSizeBytes}:${packet.pathBytes.join('.')}`;

    if (packet.fromNodeId != null && packet.fromNodeId > 0) {
      const existing = talkerMap.get(packet.fromNodeId);
      talkerMap.set(packet.fromNodeId, {
        nodeId: packet.fromNodeId,
        count: (existing?.count ?? 0) + 1,
        floodCount: (existing?.floodCount ?? 0) + (flood ? 1 : 0),
        lastTs: Math.max(existing?.lastTs ?? 0, packet.ts),
      });
      const sig = signalMap.get(packet.fromNodeId);
      if (Number.isFinite(packet.snr)) {
        const isLatest = !sig || packet.ts >= sig.lastTs;
        signalMap.set(packet.fromNodeId, {
          min: sig ? Math.min(sig.min, packet.snr) : packet.snr,
          max: sig ? Math.max(sig.max, packet.snr) : packet.snr,
          latest: isLatest ? packet.snr : sig.latest,
          count: (sig?.count ?? 0) + 1,
          lastTs: isLatest ? packet.ts : sig.lastTs,
        });
      }
      const events = routeEvents.get(packet.fromNodeId);
      if (events) events.push({ ts: packet.ts, pathSig });
      else routeEvents.set(packet.fromNodeId, [{ ts: packet.ts, pathSig }]);
    }

    const hashSize = packet.pathHashSizeBytes;
    const relays: (number | null)[] = [];
    for (let offset = 0; offset + hashSize <= packet.pathBytes.length; offset += hashSize) {
      const match = bestByPrefix.get(prefixKeyFromBytes(packet.pathBytes, offset, hashSize));
      relays.push(match ?? null);
    }
    for (const relayId of relays) {
      if (relayId == null) continue;
      const existing = repeaterMap.get(relayId);
      repeaterMap.set(relayId, {
        nodeId: relayId,
        count: (existing?.count ?? 0) + 1,
        lastTs: Math.max(existing?.lastTs ?? 0, packet.ts),
      });
    }
    for (let i = 0; i < relays.length - 1; i += 1) {
      const from = relays[i];
      const to = relays[i + 1];
      if (from == null || to == null || from === to) continue;
      const key = `${from}>${to}`;
      const existing = linkMap.get(key);
      linkMap.set(key, {
        from,
        to,
        count: (existing?.count ?? 0) + 1,
      });
    }
    if (packet.advertName?.trim()) {
      const key = `${packet.fromNodeId ?? 'unknown'}:${packet.advertName.trim()}`;
      const existing = advertMap.get(key);
      const safeSnr = Number.isFinite(packet.snr) ? packet.snr : Number.NaN;
      if (!existing) {
        advertMap.set(key, {
          nodeId: packet.fromNodeId,
          name: packet.advertName.trim(),
          count: 1,
          lastTs: packet.ts,
          snr: safeSnr,
          hops: packet.hopCount,
          pathSignatures: 1,
          paths: new Set([pathSig]),
        });
      } else {
        existing.paths.add(pathSig);
        existing.count += 1;
        existing.pathSignatures = existing.paths.size;
        if (packet.ts >= existing.lastTs) {
          existing.lastTs = packet.ts;
          if (Number.isFinite(packet.snr)) existing.snr = packet.snr;
          existing.hops = packet.hopCount;
        }
      }
    }

    // Only zero-hop Flood packets or zero-hop ADVERTs prove direct RF reception; DIRECT-routed
    // multi-hop packets pop hops along the way and arrive at the destination with hopCount === 0.
    const directRfEligible = packet.hopCount === 0 && (flood || type.toUpperCase() === 'ADVERT');
    if (
      validOurPosition &&
      directRfEligible &&
      packet.fromNodeId != null &&
      packet.fromNodeId > 0
    ) {
      const node = input.nodes.get(packet.fromNodeId);
      if (
        node?.latitude != null &&
        node.longitude != null &&
        isValidPosition(node.latitude, node.longitude)
      ) {
        const distanceKm = haversineDistanceKm(
          validOurPosition.lat,
          validOurPosition.lon,
          node.latitude,
          node.longitude,
        );
        if (Number.isFinite(distanceKm)) {
          const existing = dxMap.get(packet.fromNodeId);
          const safeSnr = Number.isFinite(packet.snr) ? packet.snr : (existing?.snr ?? Number.NaN);
          if (
            !existing ||
            distanceKm > existing.distanceKm ||
            (distanceKm === existing.distanceKm && packet.ts >= existing.lastTs)
          ) {
            dxMap.set(packet.fromNodeId, {
              nodeId: packet.fromNodeId,
              distanceKm,
              snr: safeSnr,
              lastTs: packet.ts,
            });
          }
        }
      }
    }
  }

  const repeatersHeard = [...repeaterMap.values()].toSorted((a, b) => b.count - a.count);
  const backboneTraffic = new Map<number, { count: number; peers: Set<number> }>();
  for (const link of linkMap.values()) {
    for (const [nodeId, peerId] of [
      [link.from, link.to],
      [link.to, link.from],
    ] as const) {
      const entry = backboneTraffic.get(nodeId) ?? { count: 0, peers: new Set<number>() };
      entry.count += link.count;
      entry.peers.add(peerId);
      backboneTraffic.set(nodeId, entry);
    }
  }
  const backbone: MeshcoreObservationRepeater[] = [...backboneTraffic.entries()]
    .map(([nodeId, info]) => ({
      nodeId,
      count: info.count,
      peers: info.peers.size,
      lastTs: repeaterMap.get(nodeId)?.lastTs ?? 0,
    }))
    .toSorted((a, b) => b.peers - a.peers || b.count - a.count || a.nodeId - b.nodeId)
    .slice(0, 10)
    .map(({ nodeId, count, lastTs }) => ({ nodeId, count, lastTs }));

  return {
    total,
    floodCount,
    directCount,
    trafficMix: countRows(typeCounts, total).toSorted((a, b) => b.count - a.count),
    hops: countRows(hopCounts, total, ['0', '1', '2', '3', '4', '5', '6', '7+']),
    hashSizes: countRows(hashCounts, total, ['1 B', '2 B', '3 B']),
    packetSizes: countRows(sizeCounts, total, ['<32 B', '32–63 B', '64–127 B', '128+ B']),
    talkers: [...talkerMap.values()].toSorted((a, b) => b.count - a.count).slice(0, 12),
    adverts: [...advertMap.values()]
      .map((advert) => ({
        nodeId: advert.nodeId,
        name: advert.name,
        count: advert.count,
        lastTs: advert.lastTs,
        snr: advert.snr,
        hops: advert.hops,
        pathSignatures: advert.pathSignatures,
      }))
      .toSorted((a, b) => b.lastTs - a.lastTs)
      .slice(0, 12),
    repeatersHeard: repeatersHeard.slice(0, 12),
    links: [...linkMap.values()].toSorted((a, b) => b.count - a.count).slice(0, 12),
    backbone,
    routeFlap: [...routeEvents.entries()]
      .map(([nodeId, events]) => {
        const ordered = events.toSorted((a, b) => a.ts - b.ts);
        const paths = new Set<string>();
        let changes = 0;
        let lastPath: string | null = null;
        for (const ev of ordered) {
          paths.add(ev.pathSig);
          if (lastPath !== null && lastPath !== ev.pathSig) changes += 1;
          lastPath = ev.pathSig;
        }
        return { nodeId, paths: paths.size, routeChanges: changes };
      })
      .filter((row) => row.routeChanges > 0)
      .toSorted((a, b) => b.routeChanges - a.routeChanges)
      .slice(0, 12),
    signals: [...signalMap.entries()]
      .map(([nodeId, sig]) => ({
        nodeId,
        samples: sig.count,
        min: sig.min,
        max: sig.max,
        latest: sig.latest,
      }))
      .toSorted((a, b) => b.samples - a.samples)
      .slice(0, 12),
    dx: [...dxMap.values()].toSorted((a, b) => b.distanceKm - a.distanceKm).slice(0, 10),
  };
}
