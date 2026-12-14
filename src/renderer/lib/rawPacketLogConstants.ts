/** Ring-buffer size for the Sniffer tab (MeshCore LOG_RX_DATA and Meshtastic onMeshPacket). */
export const MAX_RAW_PACKET_LOG_ENTRIES = 2500;

function rawPacketPrefixHex(raw: Uint8Array): string {
  return raw.length > 0
    ? Array.from(raw.subarray(0, Math.min(4, raw.length)))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('')
    : 'empty';
}

/** Content identity for a sniffer row (ts + length + first 4 bytes). Can collide for duplicate captures. */
export function rawPacketContentKey(ts: number, raw: Uint8Array): string {
  return `${ts}-${raw.length}-${rawPacketPrefixHex(raw)}`;
}

const rawPacketObjectIds = new WeakMap<object, number>();
let nextRawPacketObjectId = 1;

function getRawPacketObjectId(entry: object): number {
  let id = rawPacketObjectIds.get(entry);
  if (id === undefined) {
    id = nextRawPacketObjectId++;
    rawPacketObjectIds.set(entry, id);
  }
  return id;
}

/**
 * Stable, index-independent virtualizer/React key for a sniffer packet entry.
 *
 * Uses a WeakMap-backed monotonic id per entry object so duplicate captures stay unique and
 * remaining rows keep their exact key (and expanded state) when older entries evict from the
 * ring buffer. Falls back cleanly if the same object reference appears twice in a list.
 */
export function buildRawPacketVirtualizerKeys(
  entries: readonly { ts: number; raw: Uint8Array }[],
): string[] {
  const counts = new Map<string, number>();
  const keys = new Array<string>(entries.length);
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const base = `${rawPacketContentKey(entry.ts, entry.raw)}#${getRawPacketObjectId(entry)}`;
    const seen = counts.get(base) ?? 0;
    counts.set(base, seen + 1);
    keys[i] = seen === 0 ? base : `${base}~${seen + 1}`;
  }
  return keys;
}

/** Returns keys that appear more than once when mapped with index. */
export function findDuplicateVirtualizerKeys<T>(
  entries: readonly T[],
  getKey: (entry: T, index: number) => string,
): string[] {
  const seen = new Set<string>();
  const dupes: string[] = [];
  for (let i = 0; i < entries.length; i++) {
    const key = getKey(entries[i], i);
    if (seen.has(key)) {
      if (!dupes.includes(key)) dupes.push(key);
    } else {
      seen.add(key);
    }
  }
  return dupes;
}

/**
 * MeshCore header payload type bits 2–5 (`PAYLOAD_TYPE_ADVERT`). Inner payload begins with a
 * 32-byte Ed25519 public key per MeshCore `docs/payloads.md`.
 */
export const MESHCORE_PAYLOAD_TYPE_ADVERT = 4;

/** Ed25519 public key length in ADVERT inner payload (same as contact / `pubkeyToNodeId`). */
export const MESHCORE_ADVERT_PUBKEY_BYTE_LEN = 32;

/** Meshtastic row for the raw packet log (protobuf-serialized mesh packet). */
export interface MeshtasticRawPacketEntry {
  ts: number;
  snr: number;
  rssi: number;
  raw: Uint8Array;
  fromNodeId: number | null;
  portLabel: string;
  viaMqtt: boolean;
  isLocal?: boolean;
  /** RF hop count (hopStart − hopLimit); undefined for MQTT or undecodable packets. */
  hopsAway?: number;
  /** MeshPacket id; with `fromNodeId` it finds a chat message's capture. */
  packetId?: number;
  /** Low byte of the last relaying node's number (`relay_node`); absent when not reported. */
  relayNode?: number;
}

export type MeshcomRawPacketKind = 'msg' | 'pos' | 'tele' | 'ack' | 'other';
export type MeshcomRawPacketTransport = 'extudp' | 'kiss' | 'ble' | 'serial';

/** MeshCom inbound capture (EXTUDP, KISS, BLE phone APRS, serial JSON). */
export interface MeshcomRawPacketEntry {
  ts: number;
  snr: number | null;
  rssi: number | null;
  kind: MeshcomRawPacketKind;
  transport: MeshcomRawPacketTransport;
  originCallsign: string;
  digis: string[];
  hopsAway: number;
  fromNodeId: number | null;
  msgId?: number | string;
  viaServer?: boolean;
  /** Wire bytes when available; may be empty for EXTUDP JSON-only. */
  raw: Uint8Array;
}

/** Reticulum RNS wire frame from sidecar packet tap. */
export interface ReticulumRawPacketEntry {
  ts: number;
  direction: 'rx' | 'tx';
  interfaceId: number;
  interfaceName: string;
  raw: Uint8Array;
  rssi?: number | null;
  snr?: number | null;
  q?: number | null;
  packetType?: string | null;
  headerType?: string | null;
  destinationHash?: string | null;
  transportType?: string | null;
  context?: string | null;
}
