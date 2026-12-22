/**
 * Fields a MeshCore packet analyzer expects for one heard packet, derived from the raw frame.
 * Layout follows the reference observers (meshcore-packet-capture, meshcoretomqtt).
 */
import { parseMeshCoreRfPacket } from './meshcoreRfPacketParse';

/** `F` flood (scoped or not), `D` direct, `T` direct over a transport scope. */
export type MeshcoreAnalyzerRoute = 'F' | 'D' | 'T';

export interface MeshcoreAnalyzerPacketFields {
  /** Whole frame length in bytes. */
  len: number;
  /** Payload type nibble (0-15). */
  packetType: number;
  route: MeshcoreAnalyzerRoute;
  /** Inner payload length: the frame without header, transport codes and path. */
  payloadLen: number;
  /** Comma-joined path hashes. Direct packets only. */
  path?: string;
  /** Bytes the firmware's `Packet::calculatePacketHash` feeds to SHA-256. */
  hashInput: Uint8Array;
}

const ROUTE_LETTERS: ReadonlyMap<string, MeshcoreAnalyzerRoute> = new Map([
  ['FLOOD', 'F'],
  ['TRANSPORT_FLOOD', 'F'],
  ['DIRECT', 'D'],
  ['TRANSPORT_DIRECT', 'T'],
]);

const PAYLOAD_TYPE_TRACE = 9;
/** Header bits 6-7. Every deployed firmware sends version 0. */
const PAYLOAD_VERSION_MASK = 0xc0;

function toHex(bytes: readonly number[]): string {
  return bytes.map((b) => b.toString(16).padStart(2, '0')).join('');
}

function pathHashes(path: readonly number[], hashSize: number): string {
  const hashes: string[] = [];
  for (let i = 0; i < path.length; i += hashSize) hashes.push(toHex(path.slice(i, i + hashSize)));
  return hashes.join(',');
}

/** Null when the frame is not a MeshCore packet this app can read, so nothing wrong is uploaded. */
export function meshcoreAnalyzerPacketFields(raw: Uint8Array): MeshcoreAnalyzerPacketFields | null {
  const header = raw.at(0);
  if (header === undefined || (header & PAYLOAD_VERSION_MASK) !== 0) return null;
  const parsed = parseMeshCoreRfPacket(raw);
  if (!parsed.ok) return null;
  const route = ROUTE_LETTERS.get(parsed.routeTypeString);
  if (route === undefined) return null;
  // The hash leaves the path out, so every rebroadcast shares it. A trace carries its results in
  // the path, so the firmware mixes the path length in as a little-endian uint16.
  const prefix = [parsed.payloadTypeNibble];
  if (parsed.payloadTypeNibble === PAYLOAD_TYPE_TRACE) {
    const pathLength = raw.at(parsed.pathEndOffset - parsed.pathBytes.length - 1);
    if (pathLength === undefined) return null;
    prefix.push(pathLength, 0);
  }
  const hashInput = new Uint8Array(prefix.length + parsed.innerPayload.length);
  hashInput.set(prefix);
  hashInput.set(parsed.innerPayload, prefix.length);
  return {
    len: raw.length,
    packetType: parsed.payloadTypeNibble,
    route,
    payloadLen: parsed.innerPayload.length,
    ...(route === 'D' ? { path: pathHashes(parsed.pathBytes, parsed.pathHashSizeBytes) } : {}),
    hashInput,
  };
}
