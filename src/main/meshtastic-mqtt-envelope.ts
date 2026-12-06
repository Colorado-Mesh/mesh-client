import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import { Mesh, Mqtt as MqttProto, Portnums } from '@meshtastic/protobufs';
import { createCipheriv, randomInt } from 'crypto';

import { computeMeshtasticChannelHash } from '../shared/meshtasticChannelHash';
import { MESHTASTIC_DEFAULT_PUBLIC_PSK_BYTES } from '../shared/meshtasticDefaultPublicPsk';
import { truncateMeshtasticLongName } from '../shared/meshtasticLongNameLimits';
import { formatMeshtasticNodeId } from '../shared/nodeNameUtils';
import { MESHTASTIC_TAPBACK_DATA_EMOJI_FLAG } from '../shared/reactionEmoji';
import { sanitizeLogMessage } from './sanitize-log-message';

/**
 * Pure Meshtastic MQTT uplink builders shared by the primary `MQTTManager` and the publish-only
 * feed pool: encrypted `ServiceEnvelope` bytes + topic, and the firmware-style JSON mirror.
 * No broker state lives here (callers resolve the PSK and own the client).
 */

const { ServiceEnvelopeSchema } = MqttProto;
const { UserSchema, PositionSchema, DataSchema, MeshPacketSchema, WaypointSchema } = Mesh;
const { PortNum } = Portnums;

/** Firmware Channels.h `defaultpsk` (shorthand alias 0x01 expands to this). */
export const MESHTASTIC_DEFAULT_PSK = Buffer.from(MESHTASTIC_DEFAULT_PUBLIC_PSK_BYTES);

/** Static PortNum enum name lookup (built once; used for JSON mirror publishes). */
const PORT_NUM_TO_PROTO_NAME = new Map<number, string>(
  (Object.entries(PortNum).filter(([, v]) => typeof v === 'number') as [string, number][]).map(
    ([name, value]) => [value, name],
  ),
);

/** Map numeric PortNum to protobuf enum name string (e.g. TEXT_MESSAGE_APP). */
export function portNumEnumToProtoName(portnum: number): string {
  return PORT_NUM_TO_PROTO_NAME.get(portnum) ?? 'UNKNOWN_APP';
}

/** Meshtastic firmware: 16-byte PSK → AES-128-CTR, 32-byte → AES-256-CTR. */
export function cipherForKey(key: Buffer): 'aes-128-ctr' | 'aes-256-ctr' {
  if (key.length === 16) return 'aes-128-ctr';
  if (key.length === 32) return 'aes-256-ctr';
  throw new Error(`Invalid PSK length: ${key.length}`);
}

function withTrailingSlash(prefix: string): string {
  return prefix.endsWith('/') ? prefix : `${prefix}/`;
}

// ─── Data payload builders (shared by MQTTManager and the feed pool) ──────────────────────────

/** Broadcast destination for presence packets. */
export const MESHTASTIC_MQTT_BROADCAST_ID = 0xffffffff >>> 0;

export function buildTextDataBytes(args: {
  text: string;
  emoji?: number;
  replyId?: number;
}): Uint8Array {
  const { text, emoji, replyId } = args;
  const hasTapback = replyId != null && emoji != null && emoji !== 0;
  const payloadText = hasTapback && text.trim().length === 0 ? String.fromCodePoint(emoji) : text;
  return toBinary(
    DataSchema,
    create(DataSchema, {
      portnum: PortNum.TEXT_MESSAGE_APP,
      payload: new TextEncoder().encode(payloadText),
      ...(hasTapback ? { emoji: MESHTASTIC_TAPBACK_DATA_EMOJI_FLAG } : {}),
      ...(replyId ? { replyId } : {}),
    }),
  );
}

export function buildNodeInfoDataBytes(args: {
  from: number;
  longName: string;
  shortName: string;
  hwModel?: number;
}): Uint8Array {
  const user = create(UserSchema, {
    id: formatMeshtasticNodeId(args.from),
    longName: truncateMeshtasticLongName(args.longName),
    shortName: args.shortName,
    // eslint-disable-next-line @typescript-eslint/no-unsafe-enum-assignment -- proto3 enums are open; hardware models newer than our protobufs must pass through
    ...(args.hwModel !== undefined ? { hwModel: args.hwModel } : {}),
  });
  return toBinary(
    DataSchema,
    create(DataSchema, {
      portnum: PortNum.NODEINFO_APP,
      payload: toBinary(UserSchema, user),
    }),
  );
}

export function buildPositionDataBytes(args: {
  latitudeI: number;
  longitudeI: number;
  altitude?: number;
}): Uint8Array {
  const position = create(PositionSchema, {
    latitudeI: args.latitudeI,
    longitudeI: args.longitudeI,
    ...(args.altitude !== undefined ? { altitude: args.altitude } : {}),
  });
  return toBinary(
    DataSchema,
    create(DataSchema, {
      portnum: PortNum.POSITION_APP,
      payload: toBinary(PositionSchema, position),
    }),
  );
}

export interface MeshtasticWaypointInput {
  id: number;
  latitudeI: number;
  longitudeI: number;
  name: string;
  description?: string;
  icon?: number;
  lockedTo?: number;
  expire?: number;
  geofenceRadius?: number;
  boundingBox?: {
    longitudeWestI: number;
    latitudeSouthI: number;
    longitudeEastI: number;
    latitudeNorthI: number;
  };
  notifyOnEnter?: boolean;
  notifyOnExit?: boolean;
  notifyFavoritesOnly?: boolean;
}

export function buildWaypointDataBytes(waypoint: MeshtasticWaypointInput): Uint8Array {
  const wp = create(WaypointSchema, {
    id: waypoint.id,
    latitudeI: waypoint.latitudeI,
    longitudeI: waypoint.longitudeI,
    name: waypoint.name,
    description: waypoint.description ?? '',
    icon: waypoint.icon ?? 0,
    lockedTo: waypoint.lockedTo ?? 0,
    expire: waypoint.expire ?? 0,
    geofenceRadius: waypoint.geofenceRadius ?? 0,
    // Nested MessageInit — avoid importing BoundingBoxSchema into the main bundle.
    ...(waypoint.boundingBox ? { boundingBox: waypoint.boundingBox } : {}),
    notifyOnEnter: waypoint.notifyOnEnter === true,
    notifyOnExit: waypoint.notifyOnExit === true,
    notifyFavoritesOnly: waypoint.notifyFavoritesOnly === true,
  });
  return toBinary(
    DataSchema,
    create(DataSchema, {
      portnum: PortNum.WAYPOINT_APP,
      payload: toBinary(WaypointSchema, wp),
    }),
  );
}

export interface EncryptedEnvelopeInput {
  from: number;
  to: number;
  channelName: string;
  psk: Buffer;
  dataBytes: Uint8Array;
  topicPrefix: string;
  /** Test seam / dedup pre-registration; random when omitted. */
  packetId?: number;
}

export interface EncryptedEnvelope {
  packetId: number;
  channelHash: number;
  gatewayId: string;
  topic: string;
  payload: Buffer;
  encryptedBytes: number;
  pskBytes: number;
}

/**
 * Encrypt `dataBytes` into a MeshPacket wrapped in a ServiceEnvelope.
 * Topic: `<prefix>2/e/<channel>/<gateway>`. The wire `channel` is the channel hash (not the local
 * slot index), and the nonce is packetId (LE u32 @0) + fromNode (LE u32 @8) per firmware.
 */
export function buildEncryptedEnvelope(input: EncryptedEnvelopeInput): EncryptedEnvelope {
  const packetId = input.packetId ?? randomInt(0, 0x100000000);
  const fromId = input.from >>> 0;
  const toId = input.to >>> 0;
  const nonce = Buffer.alloc(16, 0);
  nonce.writeUInt32LE(packetId >>> 0, 0);
  nonce.writeUInt32LE(fromId >>> 0, 8); // firmware: fromNode at byte offset 8 (after 64-bit packetId)
  const cipher = createCipheriv(cipherForKey(input.psk), input.psk, nonce);
  const encrypted = Buffer.concat([cipher.update(Buffer.from(input.dataBytes)), cipher.final()]);
  const channelHash = computeMeshtasticChannelHash(input.channelName, input.psk);

  const packet = create(MeshPacketSchema, {
    from: fromId,
    to: toId,
    id: packetId,
    channel: channelHash,
    hopLimit: 3,
    payloadVariant: { case: 'encrypted', value: encrypted },
  });
  const gatewayId = formatMeshtasticNodeId(fromId);
  const envelope = create(ServiceEnvelopeSchema, {
    packet,
    channelId: input.channelName,
    gatewayId,
  });
  return {
    packetId,
    channelHash,
    gatewayId,
    topic: `${withTrailingSlash(input.topicPrefix)}2/e/${input.channelName}/${gatewayId}`,
    payload: Buffer.from(toBinary(ServiceEnvelopeSchema, envelope)),
    encryptedBytes: encrypted.length,
    pskBytes: input.psk.length,
  };
}

type JsonMirrorPortnum = (typeof PortNum)[keyof typeof PortNum];

interface JsonMirrorRawData {
  portnum?: JsonMirrorPortnum;
  payload?: Uint8Array;
  emoji?: number;
  replyId?: number;
}

function parseDecodedJsonMirrorText(textStr: string): unknown {
  try {
    const parsed: unknown = JSON.parse(textStr);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) return parsed;
    return { text: textStr };
  } catch (e: unknown) {
    console.debug(
      '[main/meshtastic-mqtt-envelope] catch:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
    return { text: textStr };
  }
}

function buildTextJsonMirrorPayload(
  body: Record<string, unknown>,
  portnum: JsonMirrorPortnum,
  rawData: JsonMirrorRawData,
): void {
  body.type = portnum === PortNum.ALERT_APP ? 'alert' : 'text';
  const textBytes = rawData.payload ?? new Uint8Array();
  const textStr = new TextDecoder().decode(textBytes);
  body.payload = parseDecodedJsonMirrorText(textStr);
  if (rawData.emoji != null && rawData.emoji !== 0) body.emoji = rawData.emoji;
  if (rawData.replyId != null && rawData.replyId !== 0) body.replyId = rawData.replyId;
}

function buildNodeInfoJsonMirrorPayload(body: Record<string, unknown>, payload: Uint8Array): void {
  body.type = 'nodeinfo';
  const user = fromBinary(UserSchema, payload);
  body.payload = {
    id: user.id ?? '',
    longname: user.longName ?? '',
    shortname: user.shortName ?? '',
    hardware: user.hwModel ?? 0,
    role: user.role ?? 0,
  };
}

function buildPositionJsonMirrorPayload(body: Record<string, unknown>, payload: Uint8Array): void {
  body.type = 'position';
  const pos = fromBinary(PositionSchema, payload);
  const p: Record<string, unknown> = {
    latitude_i: pos.latitudeI ?? 0,
    longitude_i: pos.longitudeI ?? 0,
  };
  if (pos.altitude != null) p.altitude = pos.altitude;
  if (pos.time != null) p.time = pos.time;
  body.payload = p;
}

function buildWaypointJsonMirrorPayload(body: Record<string, unknown>, payload: Uint8Array): void {
  body.type = 'waypoint';
  const wp = fromBinary(WaypointSchema, payload);
  body.payload = {
    id: wp.id ?? 0,
    name: wp.name ?? '',
    description: wp.description ?? '',
    expire: wp.expire ?? 0,
    locked_to: wp.lockedTo ?? 0,
    latitude_i: wp.latitudeI ?? 0,
    longitude_i: wp.longitudeI ?? 0,
  };
}

function buildDecodedJsonMirrorPayload(
  body: Record<string, unknown>,
  portnum: JsonMirrorPortnum,
  rawData: JsonMirrorRawData,
): boolean {
  if (portnum === PortNum.TEXT_MESSAGE_APP || portnum === PortNum.ALERT_APP) {
    buildTextJsonMirrorPayload(body, portnum, rawData);
    return true;
  }
  const payload = rawData.payload;
  if (!payload?.length) return false;
  if (portnum === PortNum.NODEINFO_APP) {
    buildNodeInfoJsonMirrorPayload(body, payload);
    return true;
  }
  if (portnum === PortNum.POSITION_APP) {
    buildPositionJsonMirrorPayload(body, payload);
    return true;
  }
  if (portnum === PortNum.WAYPOINT_APP) {
    buildWaypointJsonMirrorPayload(body, payload);
    return true;
  }
  return false;
}

export interface JsonMirrorInput {
  fromId: number;
  toId: number;
  channelHash: number;
  channelName: string;
  gatewayId: string;
  packetId: number;
  dataBytes: Uint8Array;
  topicPrefix: string;
  /** Epoch seconds for `timestamp`; defaults to now. */
  timestampSec?: number;
}

export interface JsonMirrorMessage {
  topic: string;
  payload: string;
}

/**
 * Firmware-style cleartext JSON on `<prefix>2/json/<channel>/<gateway>` (gated by the caller's
 * `publishJsonMirror`). Returns null when the payload is undecodable or its portnum has no JSON
 * form. Throws when a supported payload fails to encode; callers warn and skip the mirror only —
 * the encrypted uplink is already sent.
 */
export function buildDecodedJsonMirror(input: JsonMirrorInput): JsonMirrorMessage | null {
  let rawData;
  try {
    rawData = fromBinary(DataSchema, input.dataBytes);
  } catch (e: unknown) {
    console.debug(
      '[main/meshtastic-mqtt-envelope] catch:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
    return null;
  }
  const portnum = rawData.portnum ?? PortNum.UNKNOWN_APP;
  const body: Record<string, unknown> = {
    id: input.packetId >>> 0,
    timestamp: input.timestampSec ?? Math.floor(Date.now() / 1000),
    to: input.toId >>> 0,
    from: input.fromId >>> 0,
    channel: input.channelHash >>> 0,
    sender: input.gatewayId,
    portnum: portNumEnumToProtoName(portnum),
  };
  if (!buildDecodedJsonMirrorPayload(body, portnum, rawData)) return null;
  return {
    topic: `${withTrailingSlash(input.topicPrefix)}2/json/${input.channelName}/${input.gatewayId}`,
    payload: JSON.stringify(body),
  };
}
