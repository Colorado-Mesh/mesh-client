import type { RxPacketEntry } from '@/renderer/lib/meshcore/meshcoreHookTypes';
import type {
  MeshcomRawPacketEntry,
  MeshtasticRawPacketEntry,
  ReticulumRawPacketEntry,
} from '@/renderer/lib/rawPacketLogConstants';

export type TopTalkerVariant = 'meshtastic' | 'meshcore' | 'meshcom' | 'reticulum';

export interface TopTalkerRow {
  key: string;
  label: string;
  packets: number;
  bytes: number;
  /** Packets that repeat an identity already sent by the same node in the window. */
  repeats: number;
  distinct: number;
  lastTs: number;
  share: number;
  txPerMin: number;
  floodLikely: boolean;
}

export const TOP_TALKER_WINDOWS_MIN = [5, 15, 60] as const;
export type TopTalkerWindowMin = (typeof TOP_TALKER_WINDOWS_MIN)[number];
const MAX_ROWS = 256;
const FLOOD_SHARE = 0.4;
const FLOOD_MIN_PACKETS = 20;
const FLOOD_MIN_REPEATS = 5;
const MINUTES_PER_MS = 1 / 60_000;

interface Accumulator {
  key: string;
  label: string;
  packets: number;
  bytes: number;
  identities: Set<string>;
  lastTs: number;
}

function bucket(
  map: Map<string, Accumulator>,
  key: string,
  label: string,
  ts: number,
  bytes: number,
  identity: string,
): void {
  let acc = map.get(key);
  if (!acc) {
    acc = { key, label, packets: 0, bytes: 0, identities: new Set(), lastTs: 0 };
    map.set(key, acc);
  }
  acc.packets += 1;
  acc.bytes += bytes;
  acc.identities.add(identity);
  if (ts > acc.lastTs) acc.lastTs = ts;
}

function finish(map: Map<string, Accumulator>, since: number, now: number): TopTalkerRow[] {
  const rows = [...map.values()];
  const total = rows.reduce((sum, row) => sum + row.packets, 0);
  const minutes = Math.max(1, (now - since) * MINUTES_PER_MS);
  return rows
    .map((row) => {
      const distinct = row.identities.size;
      const repeats = Math.max(0, row.packets - distinct);
      const share = total > 0 ? row.packets / total : 0;
      return {
        key: row.key,
        label: row.label,
        packets: row.packets,
        bytes: row.bytes,
        repeats,
        distinct,
        lastTs: row.lastTs,
        share,
        txPerMin: row.packets / minutes,
        floodLikely:
          (share >= FLOOD_SHARE && row.packets >= FLOOD_MIN_PACKETS) ||
          repeats >= FLOOD_MIN_REPEATS,
      };
    })
    .sort((a, b) => b.packets - a.packets || a.key.localeCompare(b.key))
    .slice(0, MAX_ROWS);
}

function bytesIdentity(bytes: Uint8Array): string {
  // FNV-1a over the wire bytes: identical captures share an identity even at different times,
  // while different frames stay distinct. Capture time must not be part of packet identity.
  let hash = 2166136261;
  for (const byte of bytes) {
    hash ^= byte;
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16);
}

export function buildTopTalkers(
  variant: TopTalkerVariant,
  packets:
    | readonly MeshtasticRawPacketEntry[]
    | readonly RxPacketEntry[]
    | readonly MeshcomRawPacketEntry[]
    | readonly ReticulumRawPacketEntry[],
  opts: {
    windowMin: TopTalkerWindowMin;
    rfOnly: boolean;
    labelFor: (key: string) => string;
    nowMs?: number;
  },
): TopTalkerRow[] {
  const now = opts.nowMs ?? Date.now();
  const since = now - opts.windowMin * 60_000;
  const map = new Map<string, Accumulator>();
  const label = (key: string) => opts.labelFor(key) || key;

  if (variant === 'meshtastic') {
    for (const p of packets as readonly MeshtasticRawPacketEntry[]) {
      if (p.ts < since) continue;
      if (opts.rfOnly && (p.viaMqtt || p.isLocal)) continue;
      const key = p.fromNodeId != null ? String(p.fromNodeId) : 'unknown';
      bucket(map, key, label(key), p.ts, p.raw.length, String(p.packetId ?? p.ts));
    }
  } else if (variant === 'meshcore') {
    for (const p of packets as readonly RxPacketEntry[]) {
      if (p.ts < since) continue;
      if (opts.rfOnly && p.source === 'mqtt') continue;
      const key = p.fromNodeId != null ? String(p.fromNodeId) : (p.advertName ?? 'unknown');
      bucket(map, key, label(key), p.ts, p.raw.length, p.messageFingerprintHex ?? String(p.ts));
    }
  } else if (variant === 'meshcom') {
    for (const p of packets as readonly MeshcomRawPacketEntry[]) {
      if (p.ts < since) continue;
      if (opts.rfOnly && p.viaServer) continue;
      const key = p.originCallsign || 'unknown';
      bucket(map, key, label(key), p.ts, p.raw.length, String(p.msgId ?? p.ts));
    }
  } else {
    for (const p of packets as readonly ReticulumRawPacketEntry[]) {
      if (p.ts < since) continue;
      const key = p.destinationHash ?? p.interfaceName;
      bucket(
        map,
        key,
        label(key),
        p.ts,
        p.raw.length,
        `${p.destinationHash ?? ''}:${bytesIdentity(p.raw)}`,
      );
    }
  }
  return finish(map, since, now);
}
