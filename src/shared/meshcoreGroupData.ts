/**
 * MeshCore GRP_DATA (channel datagram) codec.
 *
 * Same encryption envelope as GRP_TXT, with plaintext:
 *   data_type u16 LE | data_len u8 | data
 * The on-air inner payload is `channelHash(1) | MAC(2) | AES-128-ECB(zero-padded plaintext)`.
 */
import { ecb } from '@noble/ciphers/aes.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';

const AES_BLOCK = 16;
const MAC_SIZE = 2;
const HMAC_KEY_SIZE = 32;
const CHANNEL_SECRET_SIZE = 16;
const GROUP_DATA_HEADER_SIZE = 3;

/** Firmware radio-side limit: `MAX_GROUP_DATA_LENGTH = MAX_PACKET_PAYLOAD - CIPHER_BLOCK_SIZE - 3`. */
export const MESHCORE_GROUP_DATA_MAX_BYTES = 165;

export interface MeshcoreGroupDataDecoded {
  dataType: number;
  dataLength: number;
  data: Uint8Array;
}

export interface MeshcoreGroupDataApplication {
  kind: 'internal' | 'registered' | 'testing' | 'unknown';
  /** Registered application name when known (protocol-owned proper noun). */
  appName: string | null;
}

const REGISTERED_GROUP_DATA_APPS: readonly [number, number, string][] = [
  [0x0100, 0x0100, 'MeshCore Open'],
  [0x0110, 0x011f, 'Ripple'],
  [0x0120, 0x0120, 'MCO Advanced'],
  [0x0130, 0x013f, 'StreamSensor'],
  [0x0140, 0x0140, 'Nelos'],
  [0x0150, 0x0150, 'Road Events'],
  [0x0170, 0x0170, 'MeshTrax'],
  [0x0180, 0x0180, 'meshseq'],
  [0x0190, 0x0190, 'Meshage'],
];

/** Map a MeshCore GroupData `data_type` to its number-allocation namespace. */
export function meshcoreGroupDataApplication(dataType: number): MeshcoreGroupDataApplication {
  const type = dataType & 0xffff;
  if (type === 0x0000) return { kind: 'internal', appName: null };
  if (type <= 0x00ff) return { kind: 'internal', appName: null };
  if (type >= 0xff00) return { kind: 'testing', appName: null };
  for (const [lo, hi, appName] of REGISTERED_GROUP_DATA_APPS) {
    if (type >= lo && type <= hi) return { kind: 'registered', appName };
  }
  return { kind: 'unknown', appName: null };
}

function hmacKey(secret: Uint8Array): Uint8Array {
  const key = new Uint8Array(HMAC_KEY_SIZE);
  key.set(secret.subarray(0, Math.min(secret.length, HMAC_KEY_SIZE)));
  return key;
}

function macFor(secret: Uint8Array, ciphertext: Uint8Array): Uint8Array {
  return hmac(sha256, hmacKey(secret), ciphertext).subarray(0, MAC_SIZE);
}

/** One-byte channel hash carried in the first byte of GRP_DATA/GRP_TXT inner payloads. */
export function meshcoreGroupDataChannelHash(secret: Uint8Array): number {
  return sha256(secret).at(0) ?? 0;
}

/** Decode a GRP_DATA inner payload with a 16-byte channel secret; `null` on any mismatch. */
export function decodeMeshcoreGroupData(
  secret: Uint8Array,
  innerPayload: Uint8Array,
): MeshcoreGroupDataDecoded | null {
  if (secret.length !== CHANNEL_SECRET_SIZE) return null;
  const cipherLen = innerPayload.length - 1 - MAC_SIZE;
  if (cipherLen < AES_BLOCK || cipherLen % AES_BLOCK !== 0) return null;
  if (innerPayload[0] !== meshcoreGroupDataChannelHash(secret)) return null;

  const mac = innerPayload.subarray(1, 1 + MAC_SIZE);
  const ciphertext = innerPayload.subarray(1 + MAC_SIZE);
  const expectedMac = macFor(secret, ciphertext);
  if (mac[0] !== expectedMac[0] || mac[1] !== expectedMac[1]) return null;

  const plain = ecb(secret, { disablePadding: true }).decrypt(ciphertext);
  if (plain.length < GROUP_DATA_HEADER_SIZE) return null;
  const header = new DataView(plain.buffer, plain.byteOffset, GROUP_DATA_HEADER_SIZE);
  const dataType = header.getUint16(0, true);
  const dataLength = header.getUint8(2);
  if (dataLength > plain.length - GROUP_DATA_HEADER_SIZE) return null;
  const data = plain.slice(GROUP_DATA_HEADER_SIZE, GROUP_DATA_HEADER_SIZE + dataLength);
  return { dataType, dataLength, data };
}

/**
 * Try configured channel secrets against a raw RF GRP_DATA inner payload.
 * Returns the first compatible channel (hash collisions are resolved by MAC check).
 */
export function decodeMeshcoreGroupDataForChannels(
  innerPayload: Uint8Array,
  channelSecrets: ReadonlyMap<number, Uint8Array>,
): { channelIndex: number; decoded: MeshcoreGroupDataDecoded } | null {
  if (innerPayload.length < 1) return null;
  const channelHash = innerPayload[0];
  for (const [channelIndex, secret] of channelSecrets) {
    if (secret.length !== CHANNEL_SECRET_SIZE) continue;
    if (meshcoreGroupDataChannelHash(secret) !== channelHash) continue;
    const decoded = decodeMeshcoreGroupData(secret, innerPayload);
    if (decoded) return { channelIndex, decoded };
  }
  return null;
}

/** Encode a GRP_DATA inner payload (used by tests and fixtures; mirrors firmware). */
export function encodeMeshcoreGroupData(
  secret: Uint8Array,
  dataType: number,
  data: Uint8Array,
): Uint8Array {
  if (secret.length !== CHANNEL_SECRET_SIZE) {
    throw new Error('channel secret must be 16 bytes');
  }
  if (data.length > MESHCORE_GROUP_DATA_MAX_BYTES) {
    throw new Error(`group data exceeds ${MESHCORE_GROUP_DATA_MAX_BYTES} bytes`);
  }
  const rawLen = GROUP_DATA_HEADER_SIZE + data.length;
  const plain = new Uint8Array(Math.ceil(rawLen / AES_BLOCK) * AES_BLOCK);
  const header = new DataView(plain.buffer, plain.byteOffset, GROUP_DATA_HEADER_SIZE);
  header.setUint16(0, dataType & 0xffff, true);
  header.setUint8(2, data.length);
  plain.set(data, GROUP_DATA_HEADER_SIZE);
  const ciphertext = ecb(secret, { disablePadding: true }).encrypt(plain);
  const out = new Uint8Array(1 + MAC_SIZE + ciphertext.length);
  out[0] = meshcoreGroupDataChannelHash(secret);
  out.set(macFor(secret, ciphertext), 1);
  out.set(ciphertext, 1 + MAC_SIZE);
  return out;
}
