import { fromBinary } from '@bufbuild/protobuf';
import {
  Mesh,
  MeshBeacon,
  Mqtt,
  Mqtt as MqttProto,
  PaxCount,
  Portnums,
  Telemetry,
} from '@meshtastic/protobufs';
import { createDecipheriv, createHash, randomBytes, randomInt } from 'crypto';
import { EventEmitter } from 'events';
import * as mqtt from 'mqtt';

import type { ChatMessage, MeshNode, MQTTSettings, MQTTStatus } from '../renderer/lib/types';
import {
  ENVIRONMENT_NODE_UPDATE_MARKER,
  environmentNodePatchFromReading,
  environmentReadingFromSnakeCase,
  sanitizeEnvironmentReading,
} from '../shared/environmentTelemetry';
import {
  type MeshBeaconMessageMeta,
  normalizeMeshBeaconMessageMeta,
} from '../shared/meshBeaconMessage';
import { splitChannelPskLine } from '../shared/meshtasticChannelPskLine';
import {
  expandMeshtasticPskAlias,
  isMeshtasticDefaultPublicPsk,
} from '../shared/meshtasticDefaultPublicPsk';
import {
  MQTT_DEFAULT_RECONNECT_ATTEMPTS,
  MQTT_MAX_RECONNECT_ATTEMPTS,
} from '../shared/meshtasticMqttReconnect';
import {
  isLikelyReadableChatText,
  resolveMeshtasticTextMessagePayload,
} from '../shared/meshtasticTextMessagePayload';
import type { MqttLinkStatsSnapshot } from '../shared/mqttLinkStats';
import { computeMqttReconnectDelayMs } from '../shared/mqttReconnectSchedule';
import { mqttUsesTls } from '../shared/mqttTls';
import { isTransientNetworkError } from '../shared/networkTransientErrors';
import {
  formatMeshtasticNodeId,
  meshtasticShortNameAfterClearingDefault,
} from '../shared/nodeNameUtils';
import { MESHTASTIC_TAPBACK_DATA_EMOJI_FLAG } from '../shared/reactionEmoji';
import { sanitizeLogMessage } from './log-service';
import {
  buildDecodedJsonMirror,
  buildEncryptedEnvelope,
  buildNodeInfoDataBytes,
  buildPositionDataBytes,
  buildTextDataBytes,
  buildWaypointDataBytes,
  cipherForKey,
  MESHTASTIC_DEFAULT_PSK,
  MESHTASTIC_MQTT_BROADCAST_ID,
  type MeshtasticWaypointInput,
  portNumEnumToProtoName,
} from './meshtastic-mqtt-envelope';
import { forceEndMqttClient } from './mqtt-client-teardown';
import { attachMqttLinkStats, createMqttLinkStats } from './mqtt-link-stats';
import {
  isMqttPacketTooLargeError,
  MQTT_MAX_PACKET_BYTES,
  mqttPacketTooLargeMessage,
  mqttPayloadByteLength,
  type PacketLimitedMqttClientOptions,
} from './mqtt-packet-limits';

const { ServiceEnvelopeSchema } = MqttProto;
const { UserSchema, PositionSchema, DataSchema, RoutingSchema, RouteDiscoverySchema } = Mesh;
const { PortNum } = Portnums;

// Extended schema constants for additional portnum decoding
const TelemetrySchema =
  (Telemetry as unknown as { TelemetrySchema?: unknown }).TelemetrySchema ?? null;
const PaxcountSchema = (PaxCount as unknown as { PaxcountSchema?: unknown }).PaxcountSchema ?? null;
const MapReportSchema = (Mqtt as unknown as { MapReportSchema?: unknown }).MapReportSchema ?? null;
const MeshBeaconSchema =
  (MeshBeacon as unknown as { MeshBeaconSchema?: Parameters<typeof fromBinary>[0] })
    .MeshBeaconSchema ?? null;

interface MqttDeviceMetrics {
  batteryLevel?: number;
  voltage?: number;
  channelUtilization?: number;
  airUtilTx?: number;
  uptimeSeconds?: number;
}

// Default PSK for meshtastic: firmware Channels.h `defaultpsk` (shorthand alias 0x01 expands to
// this — see expandMeshtasticPskAlias). NOT a zero-padded literal of the alias byte itself.
/** Portnums whose decrypted payload must decode with a known protobuf schema. */
const CANDIDATE_PORTNUM_SCHEMAS: Partial<Record<number, Parameters<typeof fromBinary>[0]>> = {
  [PortNum.TELEMETRY_APP]: TelemetrySchema as Parameters<typeof fromBinary>[0],
  [PortNum.PAXCOUNTER_APP]: PaxcountSchema as Parameters<typeof fromBinary>[0],
  [PortNum.TRACEROUTE_APP]: RouteDiscoverySchema,
  [PortNum.MAP_REPORT_APP]: MapReportSchema as Parameters<typeof fromBinary>[0],
  [PortNum.ROUTING_APP]: RoutingSchema,
  [PortNum.MESH_BEACON_APP]: MeshBeaconSchema!,
};

/** Portnums whose empty payload is still a valid (default) protobuf message. */
const CANDIDATE_EMPTY_OK_SCHEMAS: Partial<Record<number, Parameters<typeof fromBinary>[0]>> = {
  [PortNum.NODEINFO_APP]: UserSchema,
  [PortNum.POSITION_APP]: PositionSchema,
};

/** Payload-only checks for portnums without a strict protobuf schema. */
const CANDIDATE_PORTNUM_PREDICATES: Partial<Record<number, (payload: Uint8Array) => boolean>> = {
  [PortNum.DETECTION_SENSOR_APP]: (payload) => isLikelyReadableChatText(payload),
};

const DEFAULT_PSK = MESHTASTIC_DEFAULT_PSK;

/**
 * Parse a base64-encoded PSK for Meshtastic MQTT (AES-128-CTR or AES-256-CTR).
 * Accepts exactly 16 or 32 decoded bytes. A single decoded byte is a firmware PSK shorthand
 * alias (e.g. "AQ==" = 0x01, the default channel key) and is expanded via
 * expandMeshtasticPskAlias — NOT zero-padded, which would produce the wrong key/channel hash.
 * Other lengths are rejected (returns null).
 */
export function parsePsk(b64: string): Buffer | null {
  if (typeof b64 !== 'string' || !b64.trim()) return null;
  let raw: Buffer;
  try {
    raw = Buffer.from(b64, 'base64');
  } catch (e: unknown) {
    console.debug(
      '[main/mqtt-manager] catch:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );

    return null;
  }
  if (raw.length === 0) return null;
  if (raw.length === 16 || raw.length === 32) return raw;
  if (raw.length === 1) {
    const expanded = expandMeshtasticPskAlias(raw[0]);
    if (expanded) return Buffer.from(expanded);
  }
  if (raw.length < 16) {
    const out = Buffer.alloc(16, 0);
    raw.copy(out, 0, 0, raw.length);
    return out;
  }
  return null;
}

export { cipherForKey, portNumEnumToProtoName };

/** Parse `ChannelName=base64`, `ChannelName@index=base64`, or bare base64 for manual MQTT channel PSK lines. */
export function parseChannelPskLine(
  line: string,
): { name?: string; index?: number; psk: Buffer } | null {
  const split = splitChannelPskLine(line);
  if (!split) return null;
  if (split.kind === 'named') {
    const psk = parsePsk(split.b64);
    if (!psk) return null;
    return { name: split.name, index: split.index, psk };
  }
  const psk = parsePsk(split.b64);
  return psk ? { psk } : null;
}

const MESHTASTIC_MQTT_TOPIC_CHANNEL_MARKERS = ['/2/e/', '/2/json/'] as const;

/** Extract channel name from `.../2/e/{channelName}/...` or `.../2/json/{channelName}/...`. */
export function parseMeshtasticMqttTopicChannelName(topic: string): string | undefined {
  for (const marker of MESHTASTIC_MQTT_TOPIC_CHANNEL_MARKERS) {
    const idx = topic.indexOf(marker);
    if (idx === -1) continue;
    const rest = topic.slice(idx + marker.length);
    const slash = rest.indexOf('/');
    const channelName = slash === -1 ? rest : rest.slice(0, slash);
    if (channelName.length > 0) return channelName;
  }
  return undefined;
}

/** Extract MQTT encrypted topic channel name from `.../2/e/{channelName}/{gatewayId}`. */
export function parseMeshtasticMqttEncryptedTopicChannelName(topic: string): string | undefined {
  const marker = '/2/e/';
  const idx = topic.indexOf(marker);
  if (idx === -1) return undefined;
  const rest = topic.slice(idx + marker.length);
  const slash = rest.indexOf('/');
  const channelName = slash === -1 ? rest : rest.slice(0, slash);
  return channelName.length > 0 ? channelName : undefined;
}

/** Extract gateway id (`!xxxxxxxx`) from `.../2/e/{channelName}/{gatewayId}`. */
export function parseMeshtasticMqttEncryptedTopicGatewayId(topic: string): string | undefined {
  const marker = '/2/e/';
  const idx = topic.indexOf(marker);
  if (idx === -1) return undefined;
  const rest = topic.slice(idx + marker.length);
  const slash = rest.indexOf('/');
  if (slash === -1) return undefined;
  const gatewayId = rest.slice(slash + 1);
  return gatewayId.length > 0 ? gatewayId : undefined;
}

/** True when `keys` already contains `key` (constant-time Buffer compare). */
export function bufferListIncludesKey(keys: readonly Buffer[], key: Buffer): boolean {
  return keys.some((k) => k.equals(key));
}

export const BAD_ENVELOPE_SIGNATURE_MAX = 1000;

/**
 * Enforce {@link BAD_ENVELOPE_SIGNATURE_MAX}: drop expired entries, then evict soonest-expiry
 * entries until the map is within the cap (handles bursts of distinct bad envelopes).
 */
export function enforceBadEnvelopeSignatureCap(
  signatures: Map<string, number>,
  now: number,
  maxSize: number = BAD_ENVELOPE_SIGNATURE_MAX,
): void {
  if (signatures.size <= maxSize) return;
  for (const [sig, expiry] of signatures) {
    if (expiry <= now) signatures.delete(sig);
  }
  while (signatures.size > maxSize) {
    let evictKey: string | undefined;
    let evictExpiry = Infinity;
    for (const [sig, expiry] of signatures) {
      if (expiry < evictExpiry) {
        evictExpiry = expiry;
        evictKey = sig;
      }
    }
    if (evictKey === undefined) break;
    signatures.delete(evictKey);
  }
}

/**
 * Strip a leading run of 0x00 only (broker padding before JSON `{` or protobuf `0x0a`).
 * Do not strip trailing 0x00 here — a valid ServiceEnvelope can end with a literal 0x00
 * on the wire; trailing padding is removed only after a decode failure (see onMessage).
 */
interface ParsedJsonTextFields {
  text: string;
  emoji: number | undefined;
  replyId: number | undefined;
}

function parseJsonTextFields(json: Record<string, unknown>): ParsedJsonTextFields {
  const jsonPayload = json.payload as Record<string, unknown> | undefined;
  const payloadText = jsonPayload?.text ?? json.text ?? '';
  const text = typeof payloadText === 'string' ? payloadText : '';
  const emojiRaw = jsonPayload?.emoji ?? json.emoji;
  const emoji = typeof emojiRaw === 'number' && emojiRaw !== 0 ? emojiRaw : undefined;
  const replyIdRaw = jsonPayload?.replyId ?? json.replyId;
  const replyId = typeof replyIdRaw === 'number' && replyIdRaw !== 0 ? replyIdRaw : undefined;
  return { text, emoji, replyId };
}

interface JsonNodeInfoFields {
  longName: string;
  shortName: string;
  hwModel: number;
  role: number | undefined;
}

function resolveJsonNodeInfoFields(json: Record<string, unknown>): JsonNodeInfoFields {
  const user = json.user as Record<string, unknown> | undefined;
  const payload = json.payload as Record<string, unknown> | undefined;
  // Fall back to the root JSON object when node info fields are at the top level
  // (no "user" or "payload" wrapper) — some firmware versions omit the wrapper.
  const userData = user ?? payload ?? json;
  const longName = (userData.longName ?? userData.long_name ?? userData.longname ?? '') as string;
  const shortName = (userData.shortName ??
    userData.short_name ??
    userData.shortname ??
    '') as string;
  const hwModelNum = userData.hwModel ?? userData.hw_model ?? userData.hardware ?? 0;
  return {
    longName,
    shortName,
    hwModel: typeof hwModelNum === 'number' ? hwModelNum : 0,
    role: userData.role as number | undefined,
  };
}

interface JsonPositionCoords {
  lat: number | undefined;
  lon: number | undefined;
  altitude: number | undefined;
}

function resolveJsonPositionCoords(json: Record<string, unknown>): JsonPositionCoords {
  const data = (json.payload as Record<string, unknown> | undefined) ?? json;
  const latitudeI = (data.latitudeI ?? data.latitude_i) as number | undefined;
  const longitudeI = (data.longitudeI ?? data.longitude_i) as number | undefined;
  const altitude = data.altitude as number | undefined;
  const latRaw = (data.latitude ?? data.lat) as number | undefined;
  const lonRaw = (data.longitude ?? data.lon) as number | undefined;
  if (latitudeI !== undefined && longitudeI !== undefined) {
    return { lat: latitudeI / 1e7, lon: longitudeI / 1e7, altitude };
  }
  if (latRaw !== undefined && lonRaw !== undefined) {
    return { lat: latRaw, lon: lonRaw, altitude };
  }
  return { lat: undefined, lon: undefined, altitude };
}

function looksLikeBareJsonNodeInfo(json: Record<string, unknown>): boolean {
  return (
    json.longName !== undefined ||
    json.long_name !== undefined ||
    json.shortName !== undefined ||
    json.short_name !== undefined
  );
}

function trimLeadingNullRun(bytes: Uint8Array): Uint8Array {
  let start = 0;
  while (start < bytes.length && bytes[start] === 0) start++;
  if (start === 0) return bytes;
  return bytes.subarray(start);
}

/** View `input` as Uint8Array without copying (Node Buffer is Uint8Array-compatible). */
function asUint8Array(input: Buffer | Uint8Array): Uint8Array {
  return input instanceof Uint8Array ? input : new Uint8Array(input);
}

/**
 * Leading: strip broker prefix null run (safe).
 * Trailing: do not strip here — a valid ServiceEnvelope can end with a literal 0x00 on the wire;
 * trailing padding is peeled only after decode fails with {@link isIllegalTagFieldZero}.
 */
export function prepareMqttProtobufBytes(input: Buffer | Uint8Array): Uint8Array {
  return trimLeadingNullRun(asUint8Array(input));
}

/** True when protobuf reports illegal tag 0 (typ. trailing 0x00 padding after wire message). */
function isIllegalTagFieldZero(msg: string): boolean {
  return msg.includes('field no 0');
}

// Dedup window: 10 minutes
const DEDUP_TTL_MS = 10 * 60 * 1000;

// Active node cache: prune entries not seen in 24 hours
const NODE_CACHE_PRUNE_MS = 24 * 60 * 60 * 1000;
const NODE_CACHE_MAX_SIZE = 500;

export interface CachedNode {
  node_id: number;
  long_name: string;
  short_name: string;
  hw_model: string;
  last_heard: number;
  latitude?: number | null;
  longitude?: number | null;
  altitude?: number | null;
}

export interface MqttPublishOptions {
  text: string;
  from: number;
  channel: number;
  destination?: number;
  channelName?: string;
  /** Base64 PSK (16 or 32 bytes decoded); overrides channel map when set. */
  pskBase64?: string;
  emoji?: number;
  replyId?: number;
  /** Optional RF wire packet id to preserve when relaying an existing packet. */
  packetId?: number;
  /** When true, also publish firmware-style JSON on `/2/json/...` (cleartext); only for default public PSK channel. */
  publishJsonMirror: boolean;
}

export interface MqttChannelKeyEntry {
  name: string;
  pskBase64: string;
  index?: number;
}

/** Options for {@link MQTTManager.updateChannelKeys}. */
export interface MqttUpdateChannelKeysOptions {
  /**
   * RF radio session key (e.g. `rf:<myNodeNum>`). When it changes, prior radio
   * topic→index and radio PSKs are cleared before merging this push so a
   * replacement radio cannot inherit the previous radio's channel names.
   * Use `rf:none` after RF disconnect while MQTT stays up.
   */
  radioSessionId?: string;
}

function coordWarning(lat: number, lon: number): string | null {
  if (lat === 0 && lon === 0) return 'No GPS fix (0°, 0°)';
  if (lat < -90 || lat > 90) return `Latitude out of range: ${lat.toFixed(4)}°`;
  if (lon < -180 || lon > 180) return `Longitude out of range: ${lon.toFixed(4)}°`;
  if (lat === 90 && lon === 0) return 'GPS no fix (reports North Pole)';
  return null;
}

const BROADCAST_ID = MESHTASTIC_MQTT_BROADCAST_ID;

/**
 * Walk top-level protobuf wire fields of a ServiceEnvelope until the first illegal
 * field-number-0 tag (`0x00`), verifying every remaining byte is `0x00`.
 * Returns the exact unpadded prefix length in O(N) time without truncating valid
 * binary fields (such as a zero-filled 32-byte User.public_key) that end in `0x00`.
 */
function findProtobufTrailingNullBoundary(bytes: Uint8Array): number | null {
  let pos = 0;
  const len = bytes.length;
  while (pos < len) {
    if (bytes[pos] === 0) {
      if (pos === 0) return null;
      for (let i = pos + 1; i < len; i++) {
        if (bytes[i] !== 0) return null;
      }
      return pos;
    }
    let tag = 0;
    let shift = 0;
    let tagByte: number;
    let tagBytes = 0;
    do {
      if (pos >= len || tagBytes >= 5) return null;
      tagByte = bytes[pos++];
      if (tagBytes === 4 && (tagByte & 0xf0) !== 0) return null;
      tag |= (tagByte & 0x7f) << shift;
      shift += 7;
      tagBytes += 1;
    } while ((tagByte & 0x80) !== 0);
    const fieldNumber = tag >>> 3;
    const wireType = tag & 0x07;
    if (fieldNumber === 0) return null;

    if (wireType === 0) {
      let varintBytes = 0;
      let b: number;
      do {
        if (pos >= len || varintBytes >= 10) return null;
        b = bytes[pos++];
        varintBytes += 1;
      } while ((b & 0x80) !== 0);
    } else if (wireType === 1) {
      if (pos + 8 > len) return null;
      pos += 8;
    } else if (wireType === 2) {
      let fieldLen = 0;
      let lenShift = 0;
      let lenByte: number;
      let lenBytes = 0;
      do {
        if (pos >= len || lenBytes >= 5) return null;
        lenByte = bytes[pos++];
        if (lenBytes === 4 && (lenByte & 0xf0) !== 0) return null;
        fieldLen += (lenByte & 0x7f) * 2 ** lenShift;
        lenShift += 7;
        lenBytes += 1;
      } while ((lenByte & 0x80) !== 0);
      if (!Number.isSafeInteger(fieldLen) || fieldLen < 0 || pos + fieldLen > len) return null;
      pos += fieldLen;
    } else if (wireType === 5) {
      if (pos + 4 > len) return null;
      pos += 4;
    } else {
      return null;
    }
  }
  return null;
}

function parseOptionalToNodeId(raw: unknown): number | undefined {
  if (raw == null) return undefined;
  let parsed: number;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return undefined;
    parsed = raw >>> 0;
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    if (trimmed.startsWith('!')) {
      const hex = trimmed.slice(1);
      if (!/^[0-9a-f]{1,8}$/i.test(hex)) return undefined;
      parsed = parseInt(hex, 16) >>> 0;
    } else if (/^\d+$/.test(trimmed)) {
      const n = Number(trimmed);
      if (!Number.isSafeInteger(n)) return undefined;
      parsed = n >>> 0;
    } else {
      return undefined;
    }
  } else {
    return undefined;
  }
  return parsed !== 0 && parsed !== BROADCAST_ID ? parsed : undefined;
}

/** TCP/TLS/WSS + MQTT CONNACK window — shorter than MeshCore so bad brokers fail fast in UI. */
const MESHTASTIC_MQTT_CONNECT_ACK_MS = 12_000;
/** Send WebSocket-level ping frames so LB/proxy idle timers see traffic before the first MQTT PINGREQ. */
const MESHTASTIC_MQTT_WSS_PING_MS = 25_000;
/**
 * Periodic reschedulePing(true) resets mqtt.js KeepaliveManager without waiting for PINGRESP/SUBACK
 * on proxied WSS paths (LetsMesh broker).
 */
const MESHTASTIC_MQTT_RESCHEDULE_MS = 30_000;
/** MQTT keepalive we request from the broker (seconds). The liveness watchdog keys off it. */
const MESHTASTIC_MQTT_KEEPALIVE_SEC = 60;
/**
 * Half-open detection: no inbound broker packet for 1.5x keepalive means the path is silently dead
 * (NAT / carrier drop with no FIN). Mirrors the MeshCore adapter's connection watchdog.
 */
const MESHTASTIC_MQTT_LIVENESS_MULTIPLIER = 1.5;
const MESHTASTIC_MQTT_LIVENESS_CHECK_MS = 15_000;
const NOISY_DEBUG_LOG_INTERVAL_MS = 60_000;
const BAD_ENVELOPE_SIGNATURE_TTL_MS = 10 * 60 * 1000;

interface SampledDebugLogState {
  lastLoggedAt: number;
  suppressedCount: number;
}

export class MQTTManager extends EventEmitter {
  private client: mqtt.MqttClient | null = null;
  private status: MQTTStatus = 'disconnected';
  /** RX/TX publish counters for the Connection panel (display-only). */
  private readonly linkStats = createMqttLinkStats();
  private seenPacketIds = new Map<number, number>(); // packetId → expiry timestamp
  private nodeCache = new Map<number, CachedNode>();
  private retryCount = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private currentSettings: MQTTSettings | null = null;
  private clientId = '';
  /** Channel name → PSK (manual connect lines + radio sync via updateChannelKeys). */
  private channelKeysByName = new Map<string, Buffer>();
  /** MQTT topic channel name → RF channel index for inbound message attribution. */
  private channelNameToIndex = new Map<string, number>();
  /**
   * Topic→index last applied from radio `updateChannelKeys` (merged across partial RF
   * channel streams). Kept separately so a mid-stream push of only slot 0 does not wipe
   * LongFast@1 / other slots from {@link channelNameToIndex}.
   */
  private radioTopicIndexByName = new Map<string, number>();
  /**
   * Last {@link MqttUpdateChannelKeysOptions.radioSessionId}; change clears radio maps
   * so a new RF identity does not inherit the previous radio's topic→index / PSKs.
   */
  private radioChannelSessionId: string | null = null;
  /** Names registered by radio sync for PSK material; merge-safe like topic→index. */
  private radioChannelKeyNames = new Set<string>();
  /** Connection panel channel PSK lines from last connect (re-applied after radio sync). */
  private manualChannelPskLines: string[] = [];
  /** Channel names from named manual lines; radio sync must not overwrite these. */
  private manualChannelKeyNames = new Set<string>();
  /** Unnamed manual PSKs (decrypt-only brute force). */
  private decryptOnlyPsks: Buffer[] = [];
  /** PSKs registered at publish time via explicit pskBase64 (echo decrypt). */
  private extraDecryptPsks: Buffer[] = [];
  /** Deduped keys for tryDecryptAllKeys (DEFAULT_PSK + map values + decrypt-only). */
  private allDecryptKeys: Buffer[] = [DEFAULT_PSK];
  private wssPingTimer: ReturnType<typeof setInterval> | null = null;
  private keepaliveRescheduleTimer: ReturnType<typeof setInterval> | null = null;
  private brokerLivenessTimer: ReturnType<typeof setInterval> | null = null;
  /** Last inbound broker packet (any packet, including PINGRESP) on the current client. */
  private lastBrokerPacketAt = 0;
  private sampledDebugLogs = new Map<string, SampledDebugLogState>();
  private badEnvelopeSignatures = new Map<string, number>(); // signature -> expiry timestamp
  /** Last wildcard topic subscribed (`{prefix}#`); cleared on disconnect. */
  private subscribedWildcardTopic: string | null = null;
  private static MAX_SAMPLED_LOGS = 1000;
  /** Wall time at start of last `_doConnect` (CONNACK timing in connect logs). */
  private meshtasticConnectT0 = 0;
  /** After `connack timeout`, reconnect with {@link MESHTASTIC_MQTT_RECONNECT_AFTER_CONNACK_TIMEOUT_MS}. */
  private preferFastMqttReconnect = false;
  /** Force-end client if CONNACK never arrives (mqtt.js connectTimeout alone can miss some WSS/TLS hangs). */
  private connectAckTimer: ReturnType<typeof setTimeout> | null = null;

  connect(settings: MQTTSettings): void {
    if (/[+#]/.test(settings.topicPrefix)) {
      throw new Error(
        `MQTT topicPrefix must not contain wildcard characters '+' or '#': ${settings.topicPrefix}`,
      );
    }

    // Disconnect any existing connection first
    this.disconnect();

    this.linkStats.beginSession(mqttUsesTls(settings));
    this.currentSettings = settings;
    this.channelKeysByName.clear();
    this.channelNameToIndex.clear();
    this.clearRadioChannelAttribution();
    this.radioChannelSessionId = null;
    this.manualChannelPskLines = settings.channelPsks ?? [];
    this.manualChannelKeyNames.clear();
    this.decryptOnlyPsks = [];
    this.extraDecryptPsks = [];
    this.applyManualChannelPskLines(this.manualChannelPskLines);
    this.rebuildAllDecryptKeys();
    this.retryCount = 0;
    this._doConnect(settings);
  }

  /** Drop radio-sourced topic→index and PSKs (manual Connection-panel lines stay until re-applied). */
  private clearRadioChannelAttribution(): void {
    for (const name of this.radioChannelKeyNames) {
      this.channelKeysByName.delete(name);
    }
    for (const name of this.radioTopicIndexByName.keys()) {
      this.channelNameToIndex.delete(name);
    }
    this.radioChannelKeyNames.clear();
    this.radioTopicIndexByName.clear();
  }

  private evictRadioChannelName(name: string): void {
    this.radioTopicIndexByName.delete(name);
    this.channelNameToIndex.delete(name);
    if (this.radioChannelKeyNames.has(name)) {
      this.channelKeysByName.delete(name);
      this.radioChannelKeyNames.delete(name);
    }
  }

  /**
   * Merge channel PSKs / topic→index from the connected radio.
   * Topic→index and radio PSKs are merge-safe across incremental RF channel packets so a
   * partial push (e.g. only OnTrail@0) does not drop LongFast@1 or private-channel keys.
   * Pass {@link MqttUpdateChannelKeysOptions.radioSessionId} so a new RF identity clears
   * the prior radio's maps before merging.
   */
  updateChannelKeys(entries: MqttChannelKeyEntry[], options?: MqttUpdateChannelKeysOptions): void {
    const sessionId = options?.radioSessionId;
    if (sessionId !== undefined && sessionId !== this.radioChannelSessionId) {
      this.clearRadioChannelAttribution();
      this.radioChannelSessionId = sessionId;
    }

    const { radioTopicIndices, radioPskByName } = this.buildRadioChannelMaps(entries);

    const priorRadio = new Map(this.radioTopicIndexByName);
    const priorIndexes = new Set(priorRadio.values());
    const newIndexes = new Set(radioTopicIndices.values());

    this.applyRadioChannelSlots(radioTopicIndices);

    for (const [name, psk] of radioPskByName) {
      this.channelKeysByName.set(name, psk);
      this.radioChannelKeyNames.add(name);
    }

    // Evict radio names absent from this push only when every prior radio slot is covered
    // (full replace). Partial streams (OnTrail only) keep LongFast@1 / private PSKs.
    this.evictChannelsAbsentFromPush(priorRadio, priorIndexes, newIndexes, radioTopicIndices);

    this.applyManualChannelPskLines(this.manualChannelPskLines);
    // Manual lines may reset LongFast→0 (bare LongFast= or LongFast@0=). Re-apply the
    // merged radio topic map so local RF layout wins for inbound MQTT attribution.
    for (const [name, idx] of this.radioTopicIndexByName) {
      this.channelNameToIndex.set(name, idx);
    }
    this.rebuildAllDecryptKeys();
    const mapSummary = Array.from(this.channelNameToIndex.entries())
      .map(([name, idx]) => `${sanitizeLogMessage(name)}=${idx}`)
      .join(',');
    console.debug(
      `[Meshtastic MQTT] channelNameToIndex updated (${this.channelNameToIndex.size}): ${mapSummary || '(empty)'}`,
    ); // log-filter-ok Meshtastic MQTT logs → App log panel
  }

  private buildRadioChannelMaps(entries: MqttChannelKeyEntry[]): {
    radioTopicIndices: Map<string, number>;
    radioPskByName: Map<string, Buffer>;
  } {
    const radioTopicIndices = new Map<string, number>();
    const radioPskByName = new Map<string, Buffer>();
    for (const entry of entries) {
      const name = entry.name.trim();
      const psk = typeof entry.pskBase64 === 'string' ? parsePsk(entry.pskBase64) : null;
      if (!name || !psk) continue;
      if (entry.index !== undefined && Number.isInteger(entry.index)) {
        const idx = entry.index >>> 0;
        if (idx <= 7) radioTopicIndices.set(name, idx);
      }
      if (this.manualChannelKeyNames.has(name)) continue;
      const existing = this.channelKeysByName.get(name);
      if (
        existing &&
        isMeshtasticDefaultPublicPsk(psk) &&
        !isMeshtasticDefaultPublicPsk(existing)
      ) {
        continue;
      }
      radioPskByName.set(name, psk);
    }
    return { radioTopicIndices, radioPskByName };
  }

  private applyRadioChannelSlots(radioTopicIndices: Map<string, number>): void {
    for (const [name, idx] of radioTopicIndices) {
      // Slot takeover: another name must not keep this local RF slot for attribution.
      for (const [otherName, otherIdx] of [...this.channelNameToIndex.entries()]) {
        if (otherIdx === idx && otherName !== name) this.evictRadioChannelName(otherName);
      }
      for (const [otherName, otherIdx] of [...this.radioTopicIndexByName.entries()]) {
        if (otherIdx === idx && otherName !== name) this.evictRadioChannelName(otherName);
      }
      this.radioTopicIndexByName.set(name, idx);
      this.channelNameToIndex.set(name, idx);
    }
  }

  private evictChannelsAbsentFromPush(
    priorRadio: Map<string, number>,
    priorIndexes: Set<number>,
    newIndexes: Set<number>,
    radioTopicIndices: Map<string, number>,
  ): void {
    const coversPrior = priorIndexes.size > 0 && [...priorIndexes].every((i) => newIndexes.has(i));
    if (!coversPrior) return;
    for (const oldName of priorRadio.keys()) {
      if (!radioTopicIndices.has(oldName)) this.evictRadioChannelName(oldName);
    }
  }

  /** Idempotent: Connection panel manual lines win over prior radio entries for the same name. */
  private applyManualChannelPskLines(lines: string[]): void {
    for (const name of this.manualChannelKeyNames) {
      this.channelKeysByName.delete(name);
      this.channelNameToIndex.delete(name);
    }
    this.manualChannelKeyNames.clear();
    this.decryptOnlyPsks = [];

    for (const line of lines) {
      const parsed = parseChannelPskLine(line);
      if (!parsed) continue;
      if (parsed.name) {
        this.channelKeysByName.set(parsed.name, parsed.psk);
        this.manualChannelKeyNames.add(parsed.name);
        if (parsed.index !== undefined) {
          const idx = parsed.index >>> 0;
          if (idx <= 7) this.channelNameToIndex.set(parsed.name, idx);
        } else if (parsed.name === 'LongFast') {
          this.channelNameToIndex.set(parsed.name, 0);
        }
      } else {
        this.decryptOnlyPsks.push(parsed.psk);
      }
    }
  }

  /** Register a publish-time PSK so broker echo decrypt uses the same key as encrypt. */
  private ensureDecryptKey(psk: Buffer): void {
    if (bufferListIncludesKey(this.allDecryptKeys, psk)) return;
    this.extraDecryptPsks.push(psk);
    this.rebuildAllDecryptKeys();
  }

  private rebuildAllDecryptKeys(): void {
    const seen = new Set<string>();
    const keys: Buffer[] = [];
    const add = (k: Buffer) => {
      const sig = k.toString('base64');
      if (seen.has(sig)) return;
      seen.add(sig);
      keys.push(k);
    };
    add(DEFAULT_PSK);
    // Publish-time PSKs before radio/manual channel map so broker echo decrypts with the
    // same key used to encrypt when pskBase64 was passed only on publish IPC.
    for (const k of this.extraDecryptPsks) add(k);
    for (const k of this.channelKeysByName.values()) add(k);
    for (const k of this.decryptOnlyPsks) add(k);
    this.allDecryptKeys = keys;
  }

  /**
   * PSK for publish-only feed fan-out: the explicit publish PSK, else the radio/manual channel map,
   * else the default key. Works while the primary broker is disconnected (maps persist until the
   * next primary `connect`).
   */
  resolveUplinkPsk(channelName: string, pskBase64?: string): Buffer {
    const explicit = pskBase64 ? parsePsk(pskBase64) : null;
    return this.resolvePskForChannel(channelName, explicit ?? undefined);
  }

  private resolvePskForChannel(channelName: string, explicit?: Buffer): Buffer {
    if (explicit) return explicit;
    return this.channelKeysByName.get(channelName) ?? DEFAULT_PSK;
  }

  private resolveChannelIndexFromTopic(topic: string): number | undefined {
    const channelName = parseMeshtasticMqttTopicChannelName(topic);
    if (!channelName) return undefined;
    const mapped = this.channelNameToIndex.get(channelName);
    if (mapped !== undefined) return mapped;
    if (channelName === 'LongFast') return 0;
    this.logSampledDebug(
      `mqtt-unknown-channel-name:${channelName}`,
      `[Meshtastic MQTT] Unknown topic channel name "${sanitizeLogMessage(channelName)}"; attributing to channel 0`,
    );
    return 0;
  }

  /** MeshPacket.channel is 0–7 on the wire; clamp for ingest when protobuf omits or sends garbage. */
  private clampMeshtasticRfChannel(channel: number | undefined): number {
    if (channel == null || !Number.isFinite(channel)) return 0;
    const idx = channel >>> 0;
    return idx <= 7 ? idx : 7;
  }

  /** Prefer topic channel name (maps to receiver's local slot); fall back to MeshPacket.channel. */
  private resolveMqttInboundTextChannelIndex(rfChannel: number, topic?: string): number {
    if (topic !== undefined) {
      const topicIndex = this.resolveChannelIndexFromTopic(topic);
      if (topicIndex !== undefined) {
        const packetIndex = this.clampMeshtasticRfChannel(rfChannel);
        if (topicIndex !== packetIndex) {
          this.logSampledDebug(
            `mqtt-channel-topic-mismatch:${topicIndex}:${packetIndex}`,
            `[Meshtastic MQTT] TEXT topic channel (${topicIndex}) differs from packet channel (${packetIndex}); using topic channel | topic=${sanitizeLogMessage(topic)}`,
          );
        }
        return topicIndex;
      }
      return this.clampMeshtasticRfChannel(rfChannel);
    }
    return this.clampMeshtasticRfChannel(rfChannel);
  }

  private wildcardSubscribeTopicForPrefix(topicPrefix: string): string {
    const prefix = topicPrefix.endsWith('/') ? topicPrefix : `${topicPrefix}/`;
    return `${prefix}#`;
  }

  private subscribeWildcardTopic(topic: string): void {
    const targetClient = this.client;
    if (!targetClient?.connected) return;
    if (this.subscribedWildcardTopic === topic) return;
    const previous = this.subscribedWildcardTopic;
    this.subscribedWildcardTopic = topic;
    const doSubscribe = () => {
      if (this.client !== targetClient || !targetClient.connected) return;
      if (this.subscribedWildcardTopic !== topic) return;
      targetClient.subscribe(topic, (err) => {
        if (err) {
          if (this.client === targetClient && this.subscribedWildcardTopic === topic) {
            this.subscribedWildcardTopic = null;
          }
          const isCascade =
            err.message.toLowerCase().includes('connection closed') ||
            err.message.toLowerCase().includes('connection reset');
          if (isCascade) {
            console.warn(
              'mcL0243 [Meshtastic MQTT] Subscribe interrupted (will retry on reconnect):',
              sanitizeLogMessage(err.message),
            );
          } else {
            console.error(
              'mcL0244 [Meshtastic MQTT] Subscribe failed:',
              sanitizeLogMessage(err.message),
            ); // log-filter-ok Meshtastic MQTT logs → App log panel
            this.setError(`Subscribe failed: ${err.message}`);
          }
        } else {
          this.retryCount = 0;
          console.debug('[Meshtastic MQTT] Subscribed to', sanitizeLogMessage(topic)); // log-filter-ok Meshtastic MQTT logs → App log panel
        }
      });
    };
    if (previous && previous !== topic) {
      targetClient.unsubscribe(previous, (err) => {
        if (err) {
          console.warn(
            'mcL0245 [Meshtastic MQTT] Unsubscribe failed before resubscribe:',
            sanitizeLogMessage(err.message),
          );
        }
        doSubscribe();
      });
      return;
    }
    doSubscribe();
  }

  /** Live-session overlay: resubscribe when radio mqtt.root is more specific than Connection panel prefix. */
  updateTopicPrefix(topicPrefix: string): void {
    if (!this.currentSettings) return;
    if (/[+#]/.test(topicPrefix)) {
      throw new Error(
        `MQTT topicPrefix must not contain wildcard characters '+' or '#': ${topicPrefix}`,
      );
    }
    const trimmed = topicPrefix.trim();
    if (!trimmed) return;
    const nextTopic = this.wildcardSubscribeTopicForPrefix(trimmed);
    if (
      this.wildcardSubscribeTopicForPrefix(this.currentSettings.topicPrefix) === nextTopic &&
      this.subscribedWildcardTopic === nextTopic
    ) {
      return;
    }
    this.currentSettings = { ...this.currentSettings, topicPrefix: trimmed };
    this.subscribeWildcardTopic(nextTopic);
  }

  private clearConnectAckTimer(): void {
    if (this.connectAckTimer) {
      clearTimeout(this.connectAckTimer);
      this.connectAckTimer = null;
    }
  }

  private _doConnect(settings: MQTTSettings): void {
    this.clearConnectAckTimer();
    // Every _doConnect opens a fresh `clean: true` MQTT session; clear prior subscription cache
    // so CONNACK always re-issues client.subscribe() after reconnect or sleep/wake.
    this.subscribedWildcardTopic = null;
    this.setStatus('connecting');
    if (this.client) {
      forceEndMqttClient(this.client);
      this.client = null;
    }
    const clientId =
      settings.clientId?.trim() || `meshtastic-electron-${randomBytes(3).toString('hex')}`;
    this.clientId = clientId;
    this.meshtasticConnectT0 = Date.now();
    const hostTrim = settings.server.trim();

    const wsEnabled = settings.useWebSocket === true;
    const usesTls = mqttUsesTls(settings);
    const rejectUnauthorized = usesTls ? !settings.tlsInsecure : false;
    const wsPath = settings.wsPath ?? '/mqtt';
    const wsScheme = usesTls ? 'wss' : 'ws';

    const logUrl = wsEnabled
      ? `${wsScheme}://${hostTrim}:${settings.port}${wsPath}`
      : usesTls
        ? `mqtts://${hostTrim}:${settings.port}`
        : `mqtt://${hostTrim}:${settings.port}`;
    console.debug('[Meshtastic MQTT] connect start', sanitizeLogMessage(logUrl), 'ws:', wsEnabled); // log-filter-ok Meshtastic MQTT logs → App log panel

    let connectOpts: PacketLimitedMqttClientOptions;
    if (wsEnabled) {
      connectOpts = {
        maximumPacketSize: MQTT_MAX_PACKET_BYTES,
        protocol: wsScheme,
        host: hostTrim,
        port: settings.port,
        path: wsPath,
        clientId,
        username: settings.username || undefined,
        password: settings.password || undefined,
        clean: true,
        keepalive: MESHTASTIC_MQTT_KEEPALIVE_SEC,
        connectTimeout: MESHTASTIC_MQTT_CONNECT_ACK_MS,
        reconnectPeriod: 0,
        protocolVersion: 4, // force MQTT 3.1.1; avoids v5 negotiation issues
        rejectUnauthorized,
        // Prefer IPv4 when DNS returns AAAA first but the path is broken (same as MeshcoreMqttAdapter).
        wsOptions: { family: 4, maxPayload: MQTT_MAX_PACKET_BYTES },
      };
      this.client = mqtt.connect(connectOpts);
    } else {
      connectOpts = {
        maximumPacketSize: MQTT_MAX_PACKET_BYTES,
        host: hostTrim,
        port: settings.port,
        protocol: usesTls ? 'mqtts' : 'mqtt',
        protocolVersion: 4, // force MQTT 3.1.1; avoids v5 negotiation issues
        clientId,
        username: settings.username || undefined,
        password: settings.password || undefined,
        clean: true,
        keepalive: MESHTASTIC_MQTT_KEEPALIVE_SEC,
        connectTimeout: MESHTASTIC_MQTT_CONNECT_ACK_MS,
        reconnectPeriod: 0,
        rejectUnauthorized,
      };
      this.client = mqtt.connect(connectOpts);
    }

    // mqtt.js can emit close/error/offline after end(true), so a replaced client's handlers
    // may still fire once `this.client` points at its successor. Every handler below is
    // gated on client identity: without it a stale `close` clears the new client's connack
    // timer, inflates its retry count, and schedules a reconnect that tears down a healthy
    // connection. Listeners are not removed at teardown because forceEndMqttClient relies
    // on an error sink surviving end(true).
    const client = this.client;
    const isCurrentClient = () => this.client === client;
    attachMqttLinkStats(client, this.linkStats, isCurrentClient);

    client.on('error', (err: Error & { code?: string | number }) => {
      if (!isCurrentClient()) return;
      if (isMqttPacketTooLargeError(err)) {
        this.rejectOversizedMqttPacket();
        return;
      }
      // Transient network errors will trigger 'close' → our backoff handler; don't
      // flip status to "error" for them — that would hide the "connecting" state.
      const isTransient = isTransientNetworkError(err);
      if (err.message === 'connack timeout') {
        this.preferFastMqttReconnect = true;
      }
      if (isTransient) {
        const isMsgTransient =
          err.message === 'Keepalive timeout' || err.message === 'connack timeout';
        if (isMsgTransient) {
          console.warn(
            'mcL0246 [Meshtastic MQTT] Connection timeout (will reconnect):',
            sanitizeLogMessage(err.message),
          );
        } else {
          console.warn(
            'mcL0247 [Meshtastic MQTT] Network error (will reconnect):',
            sanitizeLogMessage(err.message),
          ); // log-filter-ok Meshtastic MQTT logs → App log panel
        }
      } else {
        console.error(
          'mcL0248 [Meshtastic MQTT] Fatal connection error:',
          sanitizeLogMessage(err.message),
        ); // log-filter-ok Meshtastic MQTT logs → App log panel
        this.setError(err.message);
      }
    });

    this.connectAckTimer = setTimeout(() => {
      this.connectAckTimer = null;
      if (!isCurrentClient()) return;
      if (this.status !== 'connecting' || !this.client) return;
      const msg = `Meshtastic MQTT: timed out before MQTT session (no CONNACK within ${MESHTASTIC_MQTT_CONNECT_ACK_MS / 1000}s). Check host, port, WebSocket path /mqtt, TLS, and network (firewall, VPN, DNS).`;
      console.error('mcL0249 [Meshtastic MQTT]', sanitizeLogMessage(msg)); // log-filter-ok Meshtastic MQTT logs → App log panel
      this.emit('error', msg);
      this.preferFastMqttReconnect = true;
      if (this.client) {
        forceEndMqttClient(this.client);
      }
    }, MESHTASTIC_MQTT_CONNECT_ACK_MS);

    client.on('connect', () => {
      if (!isCurrentClient()) return;
      this.clearConnectAckTimer();
      console.debug(
        '[Meshtastic MQTT] CONNACK received',
        `${Date.now() - this.meshtasticConnectT0}ms`,
      ); // log-filter-ok Meshtastic MQTT logs → App log panel
      this.setStatus('connected');
      // WebSocket mode reschedules mqtt.js keepalive (below), so no PINGREQ/PINGRESP flows and a
      // quiet topic would look dead. Liveness there is left to the WSS ping frames and the socket.
      if (!settings.useWebSocket) this.startBrokerLivenessWatchdog();
      this.emit('clientId', this.clientId);

      // Guard: only subscribe if still connected
      if (!this.client?.connected) return;

      const activePrefix = this.currentSettings?.topicPrefix ?? settings.topicPrefix;
      const topic = this.wildcardSubscribeTopicForPrefix(activePrefix);
      this.subscribeWildcardTopic(topic);

      if (settings.useWebSocket) {
        this.clearWssPing();
        this.wssPingTimer = setInterval(() => {
          const s = this.client?.stream as { ping?: () => void } | undefined;
          try {
            s?.ping?.();
          } catch (e: unknown) {
            console.debug(
              '[main/mqtt-manager] catch:',
              sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
            );
          }
        }, MESHTASTIC_MQTT_WSS_PING_MS);
        this.startKeepaliveReschedule();
      }
    });

    client.on('message', (topic: string, payload: Buffer | string, packet) => {
      if (!isCurrentClient()) return;
      this.onMessage(topic, payload, packet);
    });

    // Every inbound packet (PUBLISH, PINGRESP, SUBACK, ...) counts as broker liveness.
    client.on('packetreceive', () => {
      if (!isCurrentClient()) return;
      this.lastBrokerPacketAt = Date.now();
    });

    client.on('close', () => {
      if (!isCurrentClient()) return;
      this.subscribedWildcardTopic = null;
      this.clearConnectAckTimer();
      this.clearWssPing();
      this.clearKeepaliveReschedule();
      this.clearBrokerLivenessWatchdog();
      if (this.reconnectTimer) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }
      const skipReconnect =
        this.status === 'disconnected' || this.status === 'error' || !this.currentSettings;
      const maxRetries = Math.max(
        1,
        Math.min(
          this.currentSettings?.maxRetries ?? MQTT_DEFAULT_RECONNECT_ATTEMPTS,
          MQTT_MAX_RECONNECT_ATTEMPTS,
        ),
      );
      if (skipReconnect) return;

      if (this.retryCount >= maxRetries) {
        this.setError(
          `Connection lost after ${maxRetries} reconnect attempt${maxRetries === 1 ? '' : 's'}`,
        );
        return;
      }

      this.retryCount++;
      const useFast = this.preferFastMqttReconnect;
      this.preferFastMqttReconnect = false;
      const delay = computeMqttReconnectDelayMs({
        protocol: 'meshtastic',
        attempt: this.retryCount,
        meshtasticConnackFastReconnect: useFast,
      });
      console.warn(
        `mcL0250 [Meshtastic MQTT] Reconnecting in ${delay}ms (attempt ${this.retryCount}/${maxRetries})`,
      ); // log-filter-ok Meshtastic MQTT logs → App log panel
      this.setStatus('disconnected');

      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = null;
        if (this.currentSettings) {
          this._doConnect(this.currentSettings);
        }
      }, delay);
    });

    client.on('offline', () => {
      if (!isCurrentClient()) return;
      this.subscribedWildcardTopic = null;
      if (this.status === 'disconnected' || this.status === 'error') return;
      if (this.client) {
        this.setStatus('connecting');
      }
    });
  }

  private clearWssPing(): void {
    if (this.wssPingTimer) {
      clearInterval(this.wssPingTimer);
      this.wssPingTimer = null;
    }
  }

  private clearKeepaliveReschedule(): void {
    if (this.keepaliveRescheduleTimer) {
      clearInterval(this.keepaliveRescheduleTimer);
      this.keepaliveRescheduleTimer = null;
    }
  }

  private clearBrokerLivenessWatchdog(): void {
    if (this.brokerLivenessTimer) {
      clearInterval(this.brokerLivenessTimer);
      this.brokerLivenessTimer = null;
    }
  }

  /**
   * Force a reconnect when the broker goes silent for 1.5x keepalive while connected. Ending the
   * client routes through the normal `close` handler, so the existing retry budget applies. A user
   * disconnect sets status to `disconnected` first, so the watchdog never revives it.
   */
  private startBrokerLivenessWatchdog(): void {
    this.clearBrokerLivenessWatchdog();
    this.lastBrokerPacketAt = Date.now();
    const timeoutMs = MESHTASTIC_MQTT_KEEPALIVE_SEC * MESHTASTIC_MQTT_LIVENESS_MULTIPLIER * 1000;
    this.brokerLivenessTimer = setInterval(() => {
      if (this.status !== 'connected' || !this.client) return;
      const silentMs = Date.now() - this.lastBrokerPacketAt;
      if (silentMs <= timeoutMs) return;
      console.warn(
        `mcL1574 [Meshtastic MQTT] liveness watchdog: no broker packets for ${Math.round(silentMs / 1000)}s, forcing reconnect`,
      );
      this.client.end(true);
    }, MESHTASTIC_MQTT_LIVENESS_CHECK_MS);
  }

  private startKeepaliveReschedule(): void {
    this.clearKeepaliveReschedule();
    this.keepaliveRescheduleTimer = setInterval(() => {
      if (!this.client?.connected) return;
      try {
        this.client.reschedulePing(true);
      } catch (e) {
        console.debug(
          '[Meshtastic MQTT] reschedulePing failed',
          sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
        );
      }
    }, MESHTASTIC_MQTT_RESCHEDULE_MS);
  }

  /**
   * Publish an encrypted Data payload as a MeshPacket in a ServiceEnvelope.
   * Used by publish(), publishNodeInfo(), publishPosition(), publishWaypoint().
   */
  private publishEncryptedData(
    from: number,
    to: number,
    channel: number,
    channelName: string,
    dataBytes: Uint8Array,
    publishJsonMirror: boolean,
    explicitPsk?: Buffer,
    explicitPacketId?: number,
  ): number {
    if (!this.client?.connected || !this.currentSettings) {
      throw new Error('MQTT not connected');
    }
    if (explicitPsk) this.ensureDecryptKey(explicitPsk);

    const explicitNormalized =
      explicitPacketId != null && Number.isFinite(explicitPacketId) ? explicitPacketId >>> 0 : 0;
    const packetId = explicitNormalized !== 0 ? explicitNormalized : randomInt(0, 0x100000000);
    this.seenPacketIds.set(packetId, Date.now() + DEDUP_TTL_MS);

    const channelId = channel >>> 0;
    const psk = this.resolvePskForChannel(channelName, explicitPsk);
    const built = buildEncryptedEnvelope({
      from,
      to,
      channelName,
      psk,
      dataBytes,
      topicPrefix: this.currentSettings.topicPrefix,
      packetId,
    });
    this.logSampledDebug(
      `mqtt-publish:${channelName}`,
      `[Meshtastic MQTT] Publish channel="${sanitizeLogMessage(channelName)}" localSlot=${channelId} hash=${built.channelHash} pskBytes=${built.pskBytes} dataBytes=${dataBytes.length} jsonMirror=${publishJsonMirror} encryptedBytes=${built.encryptedBytes} topic="${sanitizeLogMessage(built.topic)}"`,
    );
    this.client.publish(built.topic, built.payload);

    if (publishJsonMirror) {
      try {
        this.publishDecodedJsonMirror(
          from >>> 0,
          to >>> 0,
          built.channelHash,
          channelName,
          built.gatewayId,
          packetId,
          dataBytes,
        );
      } catch (e) {
        console.warn(
          'mcL0251 [Meshtastic MQTT] JSON mirror failed:',
          sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
        );
      }
    }

    return packetId;
  }

  /**
   * Firmware-style JSON on `/2/json/...` for MQTT monitors (cleartext — gated by publishJsonMirror).
   * Failure point: malformed decoded protobuf — skip mirror only; encrypted uplink already sent.
   */
  private publishDecodedJsonMirror(
    fromId: number,
    toId: number,
    channelHash: number,
    channelName: string,
    gatewayId: string,
    packetId: number,
    dataBytes: Uint8Array,
  ): void {
    if (!this.client?.connected || !this.currentSettings) return;
    try {
      const mirror = buildDecodedJsonMirror({
        fromId,
        toId,
        channelHash,
        channelName,
        gatewayId,
        packetId,
        dataBytes,
        topicPrefix: this.currentSettings.topicPrefix,
      });
      if (!mirror) return;
      this.client.publish(mirror.topic, mirror.payload, { qos: 0 });
    } catch (e) {
      console.warn(
        'mcL0252 [Meshtastic MQTT] JSON mirror encode failed:',
        sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );
    }
  }

  publish(options: MqttPublishOptions): number {
    const {
      text,
      from,
      channel,
      destination = BROADCAST_ID,
      channelName = 'LongFast',
      pskBase64,
      emoji,
      replyId,
      packetId,
      publishJsonMirror,
    } = options;
    const explicitPsk = pskBase64 ? parsePsk(pskBase64) : undefined;
    if (pskBase64 && !explicitPsk) {
      console.warn(
        'mcL0253 [Meshtastic MQTT] Invalid publish PSK; falling back to channel map or default key',
      );
    }

    const fromId = from >>> 0;
    const destId = destination >>> 0;
    const channelId = channel >>> 0;

    const dataBytes = buildTextDataBytes({ text, emoji, replyId });
    return this.publishEncryptedData(
      fromId,
      destId,
      channelId,
      channelName,
      dataBytes,
      publishJsonMirror,
      explicitPsk ?? undefined,
      packetId,
    );
  }

  /**
   * Publish a NodeInfo (User) packet to the mesh so other nodes see this client.
   * Broadcasts to all nodes (to = 0xFFFFFFFF). Call periodically when MQTT-only to announce presence.
   */
  publishNodeInfo(
    from: number,
    longName: string,
    shortName: string,
    channelName: string,
    hwModel: number | undefined,
    publishJsonMirror: boolean,
    pskBase64?: string,
  ): number {
    const explicitPsk = pskBase64 ? parsePsk(pskBase64) : undefined;
    const dataBytes = buildNodeInfoDataBytes({ from, longName, shortName, hwModel });
    return this.publishEncryptedData(
      from,
      BROADCAST_ID,
      0,
      channelName,
      dataBytes,
      publishJsonMirror,
      explicitPsk ?? undefined,
    );
  }

  /**
   * Raw MQTT publish for firmware proxy-to-client (MqttClientProxyMessage from device).
   */
  publishProxyRaw(args: {
    topic: string;
    data?: Uint8Array;
    text?: string;
    retained?: boolean;
  }): void {
    if (!this.client?.connected) {
      throw new Error('MQTT not connected');
    }
    const topic = args.topic.trim();
    if (!topic) {
      throw new Error('MQTT proxy publish: topic required');
    }
    let payload: Buffer;
    if (args.data != null) {
      payload = Buffer.from(args.data);
    } else if (args.text != null) {
      payload = Buffer.from(args.text, 'utf8');
    } else {
      throw new Error('MQTT proxy publish: data or text required');
    }
    this.client.publish(topic, payload, { qos: 0, retain: args.retained ?? false });
  }

  /**
   * Publish a Position packet to the mesh (optional, for map presence).
   * Broadcasts to all nodes. latitudeI/longitudeI are in 1e7 units.
   */
  publishPosition(
    from: number,
    channel: number,
    channelName: string,
    latitudeI: number,
    longitudeI: number,
    altitude: number | undefined,
    publishJsonMirror: boolean,
    pskBase64?: string,
  ): number {
    const explicitPsk = pskBase64 ? parsePsk(pskBase64) : undefined;
    const dataBytes = buildPositionDataBytes({ latitudeI, longitudeI, altitude });
    return this.publishEncryptedData(
      from,
      BROADCAST_ID,
      channel,
      channelName,
      dataBytes,
      publishJsonMirror,
      explicitPsk ?? undefined,
    );
  }

  /**
   * Publish a Waypoint packet (WAYPOINT_APP). Typically broadcast.
   */
  publishWaypoint(
    from: number,
    to: number,
    channel: number,
    channelName: string,
    waypoint: MeshtasticWaypointInput,
    publishJsonMirror: boolean,
    pskBase64?: string,
  ): number {
    const explicitPsk = pskBase64 ? parsePsk(pskBase64) : undefined;
    const dataBytes = buildWaypointDataBytes(waypoint);
    return this.publishEncryptedData(
      from >>> 0,
      to >>> 0,
      channel >>> 0,
      channelName,
      dataBytes,
      publishJsonMirror,
      explicitPsk ?? undefined,
    );
  }

  disconnect(): void {
    this.preferFastMqttReconnect = false;
    this.clearConnectAckTimer();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.clearWssPing();
    this.clearKeepaliveReschedule();
    this.clearBrokerLivenessWatchdog();
    this.subscribedWildcardTopic = null;
    this.currentSettings = null;
    this.retryCount = 0;
    if (this.client) {
      forceEndMqttClient(this.client);
      this.client = null;
    }
    this.setStatus('disconnected');
  }

  getStatus(): MQTTStatus {
    return this.status;
  }

  getLinkStats(): MqttLinkStatsSnapshot {
    return this.linkStats.snapshot();
  }

  /** Sanitized topic channel name → local slot (0–7) for debug triage — no PSKs. */
  getChannelNameToIndex(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const [name, idx] of this.channelNameToIndex) {
      out[name] = idx;
    }
    return out;
  }

  getClientId(): string {
    return this.clientId;
  }

  /** After macOS sleep/wake: reset retry budget and reconnect when settings are still active. */
  handlePowerResume(): void {
    if (!this.currentSettings) return;
    console.debug('[Meshtastic MQTT] power resume — scheduling reconnect'); // log-filter-ok Meshtastic MQTT logs → App log panel
    this.preferFastMqttReconnect = true;
    this.retryCount = 0;
    this.clearConnectAckTimer();
    this.clearWssPing();
    this.clearKeepaliveReschedule();
    this.clearBrokerLivenessWatchdog();
    this.subscribedWildcardTopic = null;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.status === 'error') {
      this.status = 'disconnected';
    }
    if (this.client) {
      forceEndMqttClient(this.client);
      this.client = null;
    }
    if (this.status === 'connected' || this.status === 'connecting') {
      this.setStatus('disconnected');
    }
    this._doConnect(this.currentSettings);
  }

  /** Pause reconnect timers while the system is suspended. */
  handlePowerSuspend(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.clearWssPing();
    this.clearKeepaliveReschedule();
    this.clearBrokerLivenessWatchdog();
  }

  private setStatus(s: MQTTStatus): void {
    this.status = s;
    if (s !== 'connected') this.linkStats.noteDisconnected();
    this.emit('status', s);
  }

  private setError(message: string): void {
    this.status = 'error';
    this.linkStats.noteDisconnected();
    this.emit('status', 'error');
    this.emit('error', message);
  }

  private rejectOversizedMqttPacket(): void {
    const message = mqttPacketTooLargeMessage();
    console.error('mcL0254 [Meshtastic MQTT]', message); // log-filter-ok fixed local diagnostic, no broker data
    // Clear settings before ending the transport so neither close nor power-resume paths
    // reconnect automatically to a broker that violated the packet limit.
    this.disconnect();
    this.setError(message);
  }

  private isDuplicate(packetId: number): boolean {
    const now = Date.now();
    // Cleanup expired entries occasionally — collect first, then delete to avoid iterator mutation
    if (this.seenPacketIds.size > 10_000) {
      const expired: number[] = [];
      for (const [id, expiry] of this.seenPacketIds) {
        if (expiry < now) expired.push(id);
      }
      for (const id of expired) this.seenPacketIds.delete(id);
    }
    // Hard cap: evict the oldest half of entries rather than wiping all, so dedup history is
    // partially preserved and a flood of unique IDs can't open a replay window.
    if (this.seenPacketIds.size > 50_000) {
      console.warn(
        'mcL0255 [Meshtastic MQTT] seenPacketIds exceeded 50k entries after cleanup — evicting oldest half',
      ); // log-filter-ok Meshtastic MQTT logs → App log panel
      const sorted = [...this.seenPacketIds.entries()].sort((a, b) => a[1] - b[1]);
      const evictCount = sorted.length >> 1;
      for (let i = 0; i < evictCount; i++) this.seenPacketIds.delete(sorted[i][0]);
    }
    if (this.seenPacketIds.has(packetId)) {
      const expiry = this.seenPacketIds.get(packetId)!;
      if (expiry > now) return true;
    }
    this.seenPacketIds.set(packetId, now + DEDUP_TTL_MS);
    return false;
  }

  private pruneNodeCache(): void {
    const now = Date.now();
    const cutoff = now - NODE_CACHE_PRUNE_MS;
    if (this.nodeCache.size <= NODE_CACHE_MAX_SIZE) return;
    for (const [id, node] of this.nodeCache) {
      if (node.last_heard < cutoff) this.nodeCache.delete(id);
    }
    // Hard cap: evict the oldest last_heard entries until within NODE_CACHE_MAX_SIZE.
    while (this.nodeCache.size > NODE_CACHE_MAX_SIZE) {
      let oldestId: number | undefined;
      let oldestHeard = Infinity;
      for (const [id, node] of this.nodeCache) {
        if (oldestId === undefined || node.last_heard < oldestHeard) {
          oldestHeard = node.last_heard;
          oldestId = id;
        }
      }
      if (oldestId === undefined) break;
      this.nodeCache.delete(oldestId);
    }
  }

  private signatureFromPayload(topic: string, bytes: Uint8Array): string {
    const head = Array.from(bytes.subarray(0, Math.min(24, bytes.length)))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    const tail = Array.from(bytes.subarray(Math.max(0, bytes.length - 8)))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    return createHash('sha256')
      .update(`${topic}|${bytes.length}|${head}|${tail}`, 'utf8')
      .digest('hex');
  }

  private shouldSkipKnownBadEnvelope(topic: string, bytes: Uint8Array): boolean {
    const now = Date.now();
    const key = this.signatureFromPayload(topic, bytes);
    const expiry = this.badEnvelopeSignatures.get(key);
    if (expiry && expiry > now) return true;
    if (expiry && expiry <= now) this.badEnvelopeSignatures.delete(key);
    return false;
  }

  /** Sampled debug key so unrelated decode failures do not share one suppression bucket. */
  private serviceEnvelopeDecodeFailureLogKey(topic: string, bytes: Uint8Array): string {
    const sig = this.signatureFromPayload(topic, bytes);
    const digest8 = sig.slice(0, 8);
    return `service-envelope-decode-failed|${bytes.length}|${digest8}`;
  }

  private rememberBadEnvelope(topic: string, bytes: Uint8Array): void {
    const now = Date.now();
    const key = this.signatureFromPayload(topic, bytes);
    this.badEnvelopeSignatures.set(key, now + BAD_ENVELOPE_SIGNATURE_TTL_MS);
    enforceBadEnvelopeSignatureCap(this.badEnvelopeSignatures, now);
  }

  private upsertNodeCache(update: Partial<CachedNode> & { node_id: number }): void {
    const { node_id, last_heard = Date.now() } = update;
    const existing = this.nodeCache.get(node_id);
    const merged: CachedNode = {
      node_id,
      long_name: update.long_name ?? existing?.long_name ?? '',
      short_name: update.short_name ?? existing?.short_name ?? '',
      hw_model: update.hw_model ?? existing?.hw_model ?? '',
      last_heard,
      latitude: update.latitude !== undefined ? update.latitude : existing?.latitude,
      longitude: update.longitude !== undefined ? update.longitude : existing?.longitude,
      altitude: update.altitude !== undefined ? update.altitude : existing?.altitude,
    };
    this.nodeCache.set(node_id, merged);
    this.pruneNodeCache();
  }

  getCachedNodes(): CachedNode[] {
    return Array.from(this.nodeCache.values());
  }

  private onMessage(topic: string, payload: Buffer | string, packet?: { retain?: boolean }): void {
    if (mqttPayloadByteLength(payload) > MQTT_MAX_PACKET_BYTES) {
      this.rejectOversizedMqttPacket();
      return;
    }
    const raw = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
    if (raw.length > 0) {
      this.emit('brokerRaw', { topic, payload: raw, retained: packet?.retain ?? false });
    }
    const bytes = prepareMqttProtobufBytes(raw);
    if (bytes.length === 0) return;

    if (bytes[0] === 0x7b) {
      try {
        const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
        this.handleJsonMessage(parsed, topic);
      } catch (e: unknown) {
        console.debug(
          '[main/mqtt-manager] catch:',
          sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
        );

        this.logSampledDebug(
          'mqtt-json-parse-failed',
          `[Meshtastic MQTT] JSON parse failed, topic=${sanitizeLogMessage(topic)} bytes=${bytes.length}`,
        );
      }
      return;
    }

    if (bytes[0] !== 0x0a) {
      console.debug(
        `[Meshtastic MQTT] Unknown message format, firstByte=0x${bytes[0].toString(16)} topic=${sanitizeLogMessage(topic)} bytes=${bytes.length}`,
      ); // log-filter-ok Meshtastic MQTT logs → App log panel
      return;
    }

    if (this.shouldSkipKnownBadEnvelope(topic, bytes)) {
      return;
    }

    this.decodeServiceEnvelopeWithTrailingNullRetry(bytes, topic);
  }

  /**
   * Decode ServiceEnvelope; on illegal tag 0 (trailing 0x00 padding), peel trailing nulls and retry.
   * Failure point: corrupt or truncated protobuf on topic. Fallback: sampled log + bad-envelope cache.
   */
  private decodeServiceEnvelopeWithTrailingNullRetry(bytes: Uint8Array, topic: string): void {
    try {
      this.decodeAndHandleServiceEnvelope(bytes, topic);
      return;
    } catch (err) {
      // catch-no-log-ok delegated to reportBadServiceEnvelope and the retry loop debug log.
      const msg = err instanceof Error ? err.message : String(err);
      const hasTrailingNull = bytes.length > 0 && bytes[bytes.length - 1] === 0;
      if (!isIllegalTagFieldZero(msg) || !hasTrailingNull) {
        this.reportBadServiceEnvelope(topic, bytes, err);
        return;
      }
      const retry = this.retryEnvelopeWithoutTrailingNulls(bytes, topic);
      if (retry.ok) return;
      this.reportBadServiceEnvelope(topic, bytes, retry.error ?? err);
    }
  }

  private retryEnvelopeWithoutTrailingNulls(
    bytes: Uint8Array,
    topic: string,
  ): { ok: boolean; error: unknown } {
    // O(N) top-level protobuf wire walk locates the exact boundary before trailing 0x00 padding,
    // preserving legitimate binary fields ending in zero bytes (e.g. a 32-byte all-zero
    // User.public_key) while performing at most one retry decode even on large null-padded inputs.
    const boundary = findProtobufTrailingNullBoundary(bytes);
    if (boundary === null) {
      return { ok: false, error: null };
    }
    try {
      this.decodeAndHandleServiceEnvelope(bytes.subarray(0, boundary), topic);
      return { ok: true, error: null };
    } catch (retryErr) {
      const retryMsg = retryErr instanceof Error ? retryErr.message : String(retryErr);
      console.debug(
        '[main/mqtt-manager] trailing-null retry failed:',
        sanitizeLogMessage(retryMsg),
      );
      return { ok: false, error: retryErr };
    }
  }

  private reportBadServiceEnvelope(topic: string, bytes: Uint8Array, err: unknown): void {
    const finalMsg = err instanceof Error ? err.message : String(err);
    this.rememberBadEnvelope(topic, bytes);
    this.logSampledDebug(
      this.serviceEnvelopeDecodeFailureLogKey(topic, bytes),
      `[Meshtastic MQTT] ServiceEnvelope decode failed: ${sanitizeLogMessage(finalMsg)} | Topic: ${sanitizeLogMessage(topic)}`,
    );
  }

  private decodeAndHandleServiceEnvelope(bytes: Uint8Array, topic: string): void {
    const envelope = fromBinary(ServiceEnvelopeSchema, bytes);
    const packet = envelope.packet;
    if (!packet?.from) {
      console.debug(
        `[Meshtastic MQTT] ServiceEnvelope has no packet.from, topic=${sanitizeLogMessage(topic)}`,
      ); // log-filter-ok Meshtastic MQTT logs → App log panel
      return;
    }

    const nodeId = packet.from;
    const toNode = parseOptionalToNodeId(packet.to);
    const packetId = packet.id;

    if (packetId && this.isDuplicate(packetId)) return;

    const hopStart = packet.hopStart ?? 0;
    const hopLimit = packet.hopLimit ?? 0;
    const hopsAway = hopStart > 0 && hopLimit <= hopStart ? hopStart - hopLimit : undefined;

    const payloadCase = packet.payloadVariant?.case;
    const rfChannel = this.clampMeshtasticRfChannel(packet.channel);

    if (payloadCase === 'decoded') {
      const decoded = packet.payloadVariant.value as {
        portnum?: (typeof PortNum)[keyof typeof PortNum];
        payload?: Uint8Array;
      };
      this.handleDecoded(nodeId, packetId, decoded, hopsAway, rfChannel, topic, toNode);
    } else if (payloadCase === 'encrypted') {
      const encrypted = packet.payloadVariant.value;
      const decodedData = this.tryDecryptAllKeys(encrypted, packetId, nodeId);
      if (decodedData) {
        this.handleDecoded(nodeId, packetId, decodedData, hopsAway, rfChannel, topic, toNode);
      }
    }
  }

  private handleJsonMessage(parsed: unknown, topic: string): void {
    if (!parsed || typeof parsed !== 'object') return;

    const json = parsed as Record<string, unknown>;

    // Bare nodeinfo-like objects (some gateways): handle before Meshtastic-shape guard.
    if (looksLikeBareJsonNodeInfo(json)) {
      this.handleJsonNodeInfo(json, topic);
      return;
    }

    const typeRaw = json.type;
    const type = typeof typeRaw === 'string' ? typeRaw.trim() : '';
    const typeLower = type.toLowerCase();

    const portnumRaw = json.portnum;
    const hasMeshtasticShape = typeLower.length > 0 || typeof portnumRaw === 'number';
    if (!hasMeshtasticShape) return;

    switch (typeLower) {
      case 'nodeinfo':
      case 'user':
        this.handleJsonNodeInfo(json, topic);
        return;
      case 'position':
        this.handleJsonPosition(json, topic);
        return;
      case 'telemetry':
        this.handleJsonTelemetry(json, topic);
        return;
      case 'neighborinfo':
        this.handleJsonNeighborInfo(json, topic);
        return;
      case 'text':
      case 'alert':
        this.handleJsonText(json, topic);
        return;
      case 'traceroute':
        return;
      default:
        break;
    }
    if (portnumRaw === PortNum.NODEINFO_APP) {
      this.handleJsonNodeInfo(json, topic);
      return;
    }
    if (
      typeLower === 'meshbeacon' ||
      typeLower === 'mesh_beacon' ||
      portnumRaw === PortNum.MESH_BEACON_APP
    ) {
      this.handleJsonMeshBeacon(json, topic);
      return;
    }

    const safePortnum = sanitizeLogMessage(String(portnumRaw));
    this.logSampledDebug(
      `json-unhandled:${typeLower || 'empty'}:${safePortnum}`,
      `[Meshtastic MQTT] JSON message unhandled: type="${sanitizeLogMessage(type || '<empty>')}" portnum=${safePortnum} topic=${sanitizeLogMessage(topic)}`,
    );
  }

  /**
   * Parse a node ID from the "from" field of a JSON MQTT message.
   * Meshtastic firmware may send `from` as a decimal integer, a hex string
   * prefixed with "!" (e.g. "!abcd1234"), or a decimal string.
   * Returns null when the field is missing or unparseable.
   */
  private parseFromNodeId(fromRaw: unknown, handler: string): number | null {
    // `handler` may embed the MQTT topic (attacker-controlled on shared brokers) — sanitize
    // once here rather than at every call site.
    const safeHandler = sanitizeLogMessage(handler);
    if (fromRaw == null) {
      console.debug(`[Meshtastic MQTT] JSON ${safeHandler} missing "from" field`); // log-filter-ok Meshtastic MQTT logs → App log panel
      return null;
    }
    if (typeof fromRaw === 'number') {
      return fromRaw >>> 0;
    }
    if (typeof fromRaw !== 'string') {
      console.debug(
        `[Meshtastic MQTT] JSON ${safeHandler} unexpected from type: ${typeof fromRaw}`,
      ); // log-filter-ok Meshtastic MQTT logs → App log panel
      return null;
    }
    const fromStr = fromRaw;
    if (fromStr.startsWith('!')) {
      const nodeId = parseInt(fromStr.slice(1), 16);
      if (isNaN(nodeId)) {
        console.debug(
          `[Meshtastic MQTT] JSON ${safeHandler} invalid from hex: ${sanitizeLogMessage(fromStr)}`,
        ); // log-filter-ok Meshtastic MQTT logs → App log panel
        return null;
      }
      return nodeId >>> 0;
    }
    const nodeId = parseInt(fromStr, 10);
    if (isNaN(nodeId)) {
      console.debug(
        `[Meshtastic MQTT] JSON ${safeHandler} invalid from: ${sanitizeLogMessage(fromStr)}`,
      ); // log-filter-ok Meshtastic MQTT logs → App log panel
      return null;
    }
    return nodeId >>> 0;
  }

  private handleJsonNodeInfo(json: Record<string, unknown>, topic: string): void {
    const nodeId = this.parseFromNodeId(json.from, `nodeinfo topic=${topic}`);
    if (nodeId === null) return;

    const { longName, shortName, hwModel, role } = resolveJsonNodeInfoFields(json);
    const now = Date.now();
    const processedShortName = meshtasticShortNameAfterClearingDefault(longName, shortName, nodeId);

    const nodeUpdate: Partial<MeshNode> & { node_id: number; from_mqtt: boolean } = {
      node_id: nodeId,
      long_name: longName,
      short_name: processedShortName,
      hw_model: String(hwModel),
      ...(role !== undefined && { role }),
      last_heard: now,
      from_mqtt: true,
    };

    this.upsertNodeCache({
      node_id: nodeId,
      long_name: nodeUpdate.long_name,
      short_name: nodeUpdate.short_name,
      hw_model: nodeUpdate.hw_model,
      last_heard: now,
    });

    this.emit('nodeUpdate', nodeUpdate);
  }

  private handleJsonText(json: Record<string, unknown>, topic: string): void {
    const nodeId = this.parseFromNodeId(json.from, `text topic=${topic}`);
    if (nodeId === null) return;

    const { text, emoji, replyId } = parseJsonTextFields(json);
    if (!text && !emoji) return;
    if (text && !isLikelyReadableChatText(new TextEncoder().encode(text))) return;

    const packetId = typeof json.id === 'number' ? json.id >>> 0 : 0;
    if (packetId !== 0 && this.isDuplicate(packetId)) return;

    const msg = this.buildJsonTextMessage(nodeId, json, topic, { text, emoji, replyId, packetId });
    this.emit('message', msg);
    this.upsertNodeCache({ node_id: nodeId, last_heard: Date.now() });
    this.emitMinimalNodeUpdate(nodeId, undefined, PortNum.TEXT_MESSAGE_APP);
  }

  private buildJsonTextMessage(
    nodeId: number,
    json: Record<string, unknown>,
    topic: string,
    fields: ParsedJsonTextFields & { packetId: number },
  ): Omit<ChatMessage, 'id'> & { from_mqtt: boolean } {
    const { text, emoji, replyId, packetId } = fields;
    const toNode = parseOptionalToNodeId(json.to);
    return {
      sender_id: nodeId,
      sender_name: formatMeshtasticNodeId(nodeId),
      payload: text,
      channel: this.resolveMqttInboundTextChannelIndex(
        typeof json.channel === 'number' ? json.channel : 0,
        topic,
      ),
      timestamp:
        typeof json.timestamp === 'number' && Number.isFinite(json.timestamp)
          ? json.timestamp * 1000
          : Date.now(),
      packetId,
      from_mqtt: true,
      emoji,
      replyId,
      ...(toNode !== undefined ? { to: toNode } : {}),
    };
  }

  private handleJsonPosition(json: Record<string, unknown>, topic: string): void {
    const nodeId = this.parseFromNodeId(json.from, `position topic=${topic}`);
    if (nodeId === null) return;

    const { lat, lon, altitude } = resolveJsonPositionCoords(json);

    if (lat === undefined || lon === undefined) {
      this.upsertNodeCache({ node_id: nodeId, last_heard: Date.now() });
      this.emitMinimalNodeUpdate(nodeId, undefined, PortNum.POSITION_APP);
      return;
    }

    const warning = coordWarning(lat, lon);
    const now = Date.now();

    if (warning) {
      this.upsertNodeCache({ node_id: nodeId, last_heard: now });
      this.emit('nodeUpdate', {
        node_id: nodeId,
        positionWarning: warning,
        last_heard: now,
        from_mqtt: true,
      });
    } else {
      this.upsertNodeCache({
        node_id: nodeId,
        last_heard: now,
        latitude: lat,
        longitude: lon,
        altitude,
      });
      this.emit('nodeUpdate', {
        node_id: nodeId,
        latitude: lat,
        longitude: lon,
        altitude,
        last_heard: now,
        from_mqtt: true,
        positionWarning: null,
      });
    }
  }

  private handleJsonTelemetry(json: Record<string, unknown>, topic: string): void {
    const nodeId = this.parseFromNodeId(json.from, `telemetry topic=${topic}`);
    if (nodeId === null) return;

    const payload = json.payload as Record<string, unknown> | undefined;
    if (!payload) {
      console.debug(
        `[Meshtastic MQTT] JSON telemetry missing payload, nodeId=0x${nodeId.toString(16)}`,
      ); // log-filter-ok
      return;
    }

    const battery_level = payload.battery_level as number | undefined;
    const voltage = payload.voltage as number | undefined;
    const air_util_tx = payload.air_util_tx as number | undefined;
    const channel_utilization = payload.channel_utilization as number | undefined;
    const uptime_seconds = payload.uptime_seconds as number | undefined;
    const environment = environmentReadingFromSnakeCase(payload);

    const now = Date.now();

    this.emit('nodeUpdate', {
      node_id: nodeId,
      battery: battery_level,
      voltage,
      air_util_tx,
      channel_utilization,
      uptime_seconds,
      ...(environment
        ? {
            ...environmentNodePatchFromReading(environment),
            [ENVIRONMENT_NODE_UPDATE_MARKER]: now,
          }
        : {}),
      last_heard: now,
      from_mqtt: true,
    });
  }

  private handleJsonNeighborInfo(json: Record<string, unknown>, topic: string): void {
    const nodeId = this.parseFromNodeId(json.from, `neighborinfo topic=${topic}`);
    if (nodeId === null) return;

    const payload = json.payload as Record<string, unknown> | undefined;
    if (!payload) {
      console.debug(
        `[Meshtastic MQTT] JSON neighborinfo missing payload, nodeId=0x${nodeId.toString(16)}`,
      ); // log-filter-ok
      return;
    }

    const neighbors = payload.neighbors as { node_id: number; snr: number }[] | undefined;
    if (!neighbors) {
      console.debug(
        `[Meshtastic MQTT] JSON neighborinfo missing neighbors array, nodeId=0x${nodeId.toString(16)}`,
      ); // log-filter-ok
      return;
    }

    const now = Date.now();

    // Convert to MeshNeighbor format (camelCase)
    const meshNeighbors = neighbors.map((n) => ({
      nodeId: n.node_id,
      snr: n.snr,
      lastRxTime: now,
    }));

    this.emit('nodeUpdate', {
      node_id: nodeId,
      neighbors: meshNeighbors,
      last_heard: now,
      from_mqtt: true,
    });
  }

  private handleDecoded(
    nodeId: number,
    packetId: number,
    data: {
      portnum?: (typeof PortNum)[keyof typeof PortNum];
      payload?: Uint8Array;
      emoji?: number;
      replyId?: number;
    },
    hopsAway: number | undefined,
    rfChannel: number,
    topic?: string,
    toNode?: number,
  ): void {
    const portnum = data.portnum ?? PortNum.UNKNOWN_APP;
    const payload = data.payload;

    switch (portnum) {
      case PortNum.NODEINFO_APP:
        if (payload) {
          this.handleMqttNodeInfo(nodeId, payload, hopsAway);
          return;
        }
        break;
      case PortNum.POSITION_APP:
        if (payload) {
          this.handleMqttPosition(nodeId, payload, hopsAway);
          return;
        }
        break;
      case PortNum.TEXT_MESSAGE_APP:
      case PortNum.ALERT_APP:
        if (payload?.length || data.emoji) {
          this.handleMqttText(nodeId, packetId, data, hopsAway, rfChannel, topic, portnum, toNode);
          return;
        }
        break;
      case PortNum.TELEMETRY_APP:
        if (payload) {
          this.handleMqttTelemetry(nodeId, payload);
          return;
        }
        break;
      case PortNum.PAXCOUNTER_APP:
      case PortNum.DETECTION_SENSOR_APP:
      case PortNum.MAP_REPORT_APP:
        if (payload) {
          this.handleMqttSensorPayload(nodeId, payload, portnum);
          return;
        }
        break;
      case PortNum.ROUTING_APP:
      case PortNum.TRACEROUTE_APP:
        if (payload) {
          this.handleMqttRoutePayload(nodeId, payload, hopsAway, portnum);
          return;
        }
        break;
      case PortNum.MESH_BEACON_APP:
        if (payload) {
          this.handleMqttMeshBeacon(nodeId, packetId, payload, hopsAway, rfChannel, topic, toNode);
          return;
        }
        break;
      default:
        break;
    }
    // Unknown portnum (or missing payload) — at least track the node as seen.
    this.markMqttNodeSeen(nodeId, hopsAway, portnum);
  }

  private markMqttNodeSeen(nodeId: number, hopsAway: number | undefined, portnum: number): void {
    this.upsertNodeCache({ node_id: nodeId, last_heard: Date.now() });
    this.emitMinimalNodeUpdate(nodeId, hopsAway, portnum);
  }

  private handleMqttNodeInfo(
    nodeId: number,
    payload: Uint8Array,
    hopsAway: number | undefined,
  ): void {
    try {
      const user = fromBinary(UserSchema, payload);
      const now = Date.now();
      const long_name = user.longName || '';
      const short_name = meshtasticShortNameAfterClearingDefault(
        long_name,
        user.shortName || '',
        nodeId,
      );
      const nodeUpdate: Partial<MeshNode> & { node_id: number; from_mqtt: boolean } = {
        node_id: nodeId,
        long_name,
        short_name,
        hw_model: String(user.hwModel ?? ''),
        role: user.role,
        last_heard: now,
        from_mqtt: true,
        ...(hopsAway !== undefined && { hops_away: hopsAway }),
      };
      this.upsertNodeCache({
        node_id: nodeId,
        long_name: nodeUpdate.long_name,
        short_name: nodeUpdate.short_name,
        hw_model: nodeUpdate.hw_model,
        last_heard: now,
      });
      this.emit('nodeUpdate', nodeUpdate);
    } catch (e) {
      console.warn(
        'mcL0256 [Meshtastic MQTT] NodeInfo parse failed for node',
        nodeId,
        sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );
      this.upsertNodeCache({ node_id: nodeId, last_heard: Date.now() });
      this.emitMinimalNodeUpdate(nodeId, hopsAway, PortNum.NODEINFO_APP);
    }
  }

  private handleMqttPosition(
    nodeId: number,
    payload: Uint8Array,
    hopsAway: number | undefined,
  ): void {
    try {
      const pos = fromBinary(PositionSchema, payload);
      const lat = (pos.latitudeI ?? 0) / 1e7;
      const lon = (pos.longitudeI ?? 0) / 1e7;
      const warning = coordWarning(lat, lon);

      if (warning) {
        this.upsertNodeCache({ node_id: nodeId, last_heard: Date.now() });
        this.emit('nodeUpdate', {
          node_id: nodeId,
          positionWarning: warning,
          last_heard: Date.now(),
          from_mqtt: true,
          portnum: PortNum.POSITION_APP,
          ...(hopsAway !== undefined && { hops_away: hopsAway }),
        });
      } else if (pos.latitudeI || pos.longitudeI) {
        const now = Date.now();
        this.upsertNodeCache({
          node_id: nodeId,
          last_heard: now,
          latitude: lat,
          longitude: lon,
          altitude: pos.altitude ?? undefined,
        });
        const nodeUpdate: Partial<MeshNode> & {
          node_id: number;
          from_mqtt: boolean;
          positionWarning: null;
          portnum?: number;
        } = {
          node_id: nodeId,
          latitude: lat,
          longitude: lon,
          altitude: pos.altitude ?? undefined,
          last_heard: now,
          from_mqtt: true,
          positionWarning: null,
          portnum: PortNum.POSITION_APP,
          ...(hopsAway !== undefined && { hops_away: hopsAway }),
        };
        this.emit('nodeUpdate', nodeUpdate);
      } else {
        this.markMqttNodeSeen(nodeId, hopsAway, PortNum.POSITION_APP);
      }
    } catch (e) {
      console.warn(
        'mcL0257 [Meshtastic MQTT] Position parse failed for node',
        nodeId,
        sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );
      this.markMqttNodeSeen(nodeId, hopsAway, PortNum.POSITION_APP);
    }
  }

  private handleMqttText(
    nodeId: number,
    packetId: number,
    data: {
      portnum?: (typeof PortNum)[keyof typeof PortNum];
      payload?: Uint8Array;
      emoji?: number;
      replyId?: number;
    },
    hopsAway: number | undefined,
    rfChannel: number,
    topic: string | undefined,
    portnum: (typeof PortNum)[keyof typeof PortNum],
    toNode?: number,
  ): void {
    try {
      const payloadBytes = data.payload ?? new Uint8Array();
      const resolved = resolveMeshtasticTextMessagePayload(payloadBytes);
      if (!resolved) {
        console.debug(
          `[Meshtastic MQTT] Dropped non-readable ${portnum === PortNum.ALERT_APP ? 'ALERT_APP' : 'TEXT_MESSAGE'} from node ${nodeId} len=${payloadBytes.length}`,
        ); // log-filter-ok Meshtastic MQTT logs → App log panel
        this.markMqttNodeSeen(nodeId, hopsAway, portnum);
        return;
      }
      const emoji = data.emoji || undefined;
      const replyId = data.replyId || undefined;
      const msg: Omit<ChatMessage, 'id'> & { from_mqtt: boolean } = {
        sender_id: nodeId,
        sender_name: formatMeshtasticNodeId(nodeId),
        payload: resolved.text,
        channel: this.resolveMqttInboundTextChannelIndex(rfChannel, topic),
        timestamp: Date.now(),
        packetId,
        from_mqtt: true,
        emoji,
        replyId,
        ...(toNode !== undefined ? { to: toNode } : {}),
        ...(resolved.viaStoreForward ? { viaStoreForward: true } : {}),
      };
      this.emit('message', msg);
      this.markMqttNodeSeen(nodeId, hopsAway, portnum);
    } catch (e) {
      console.warn(
        'mcL0258 [Meshtastic MQTT] TextMessage parse failed for node',
        nodeId,
        sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );
      this.markMqttNodeSeen(nodeId, hopsAway, portnum);
    }
  }

  private buildMqttMeshBeaconMessage(
    nodeId: number,
    packetId: number,
    payload: string,
    meta: MeshBeaconMessageMeta,
    channel: number,
    toNode: number | undefined,
    timestamp: number,
  ): Omit<ChatMessage, 'id'> & { from_mqtt: boolean } {
    return {
      sender_id: nodeId,
      sender_name: formatMeshtasticNodeId(nodeId),
      payload,
      channel,
      timestamp,
      packetId,
      from_mqtt: true,
      meshBeacon: meta,
      ...(toNode !== undefined ? { to: toNode } : {}),
    };
  }

  private handleMqttMeshBeacon(
    nodeId: number,
    packetId: number,
    payload: Uint8Array,
    hopsAway: number | undefined,
    rfChannel: number,
    topic: string | undefined,
    toNode?: number,
  ): void {
    try {
      const decoded = fromBinary(MeshBeaconSchema!, payload) as {
        message?: string;
        offerChannel?: { name?: string };
        offerRegion?: number;
        offerPreset?: number;
        offerFrequencySlot?: number;
      };
      const message = typeof decoded.message === 'string' ? decoded.message : '';
      const meta = normalizeMeshBeaconMessageMeta({
        source: 'port37',
        offerChannelName: decoded.offerChannel?.name,
        offerRegion: decoded.offerRegion,
        offerPreset: decoded.offerPreset,
        offerFrequencySlot: decoded.offerFrequencySlot,
      });
      if (
        !meta ||
        (message === '' &&
          !meta.offerChannelName &&
          meta.offerRegion == null &&
          meta.offerPreset == null &&
          meta.offerFrequencySlot == null)
      ) {
        this.markMqttNodeSeen(nodeId, hopsAway, PortNum.MESH_BEACON_APP);
        return;
      }
      const msg = this.buildMqttMeshBeaconMessage(
        nodeId,
        packetId,
        message,
        meta,
        this.resolveMqttInboundTextChannelIndex(rfChannel, topic),
        toNode,
        Date.now(),
      );
      this.emit('message', msg);
      this.markMqttNodeSeen(nodeId, hopsAway, PortNum.MESH_BEACON_APP);
    } catch (e: unknown) {
      console.debug(
        '[main/mqtt-manager] catch:',
        sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );
      this.markMqttNodeSeen(nodeId, hopsAway, PortNum.MESH_BEACON_APP);
    }
  }

  private handleJsonMeshBeacon(json: Record<string, unknown>, topic: string): void {
    const nodeId = this.parseFromNodeId(json.from, `meshbeacon topic=${topic}`);
    if (nodeId === null) return;
    const packetId = typeof json.id === 'number' ? json.id >>> 0 : 0;
    if (packetId !== 0 && this.isDuplicate(packetId)) return;
    const rfChannel = this.clampMeshtasticRfChannel(
      typeof json.channel === 'number' ? json.channel : 0,
    );
    const toNode = parseOptionalToNodeId(json.to);
    const payloadRaw = json.payload;
    if (typeof payloadRaw === 'string' && payloadRaw.trim() !== '') {
      const bytes = Buffer.from(payloadRaw, 'base64');
      if (bytes.length > 0) {
        this.handleMqttMeshBeacon(
          nodeId,
          packetId,
          new Uint8Array(bytes),
          undefined,
          rfChannel,
          topic,
          toNode,
        );
        return;
      }
    }
    if (payloadRaw && typeof payloadRaw === 'object' && !Array.isArray(payloadRaw)) {
      const p = payloadRaw as Record<string, unknown>;
      const offer = (p.offer_channel ?? p.offerChannel) as Record<string, unknown> | undefined;
      const offerName = offer && typeof offer.name === 'string' ? offer.name : undefined;
      const meta = normalizeMeshBeaconMessageMeta({
        source: 'port37',
        offerChannelName: offerName,
        offerRegion: p.offer_region ?? p.offerRegion,
        offerPreset: p.offer_preset ?? p.offerPreset,
        offerFrequencySlot: p.offer_frequency_slot ?? p.offerFrequencySlot,
      });
      const message = typeof p.message === 'string' ? p.message : '';
      if (
        meta &&
        (message !== '' ||
          meta.offerChannelName ||
          meta.offerRegion != null ||
          meta.offerPreset != null ||
          meta.offerFrequencySlot != null)
      ) {
        const msg = this.buildMqttMeshBeaconMessage(
          nodeId,
          packetId,
          message,
          meta,
          this.resolveMqttInboundTextChannelIndex(rfChannel, topic),
          toNode,
          Date.now(),
        );
        this.emit('message', msg);
      }
    }
    this.markMqttNodeSeen(nodeId, undefined, PortNum.MESH_BEACON_APP);
  }

  private handleMqttTelemetry(nodeId: number, payload: Uint8Array): void {
    try {
      const telemetry = fromBinary(
        TelemetrySchema as Parameters<typeof fromBinary>[0],
        payload,
      ) as {
        variant?: {
          case?: string;
          value?: unknown;
          deviceMetrics?: MqttDeviceMetrics;
        };
      };
      // protobuf-es v2 decodes the oneof as { case, value }; keep the flat shape for older fixtures.
      const variantCase = telemetry.variant?.case;
      const device =
        variantCase === 'deviceMetrics'
          ? (telemetry.variant?.value as MqttDeviceMetrics | undefined)
          : telemetry.variant?.deviceMetrics;
      const environment =
        variantCase === 'environmentMetrics' || variantCase === 'airQualityMetrics'
          ? sanitizeEnvironmentReading(telemetry.variant?.value)
          : null;
      if (environment) {
        const now = Date.now();
        this.emit('nodeUpdate', {
          node_id: nodeId,
          ...environmentNodePatchFromReading(environment),
          [ENVIRONMENT_NODE_UPDATE_MARKER]: now,
          last_heard: now,
          from_mqtt: true,
        });
      } else if (device) {
        this.emit('nodeUpdate', {
          node_id: nodeId,
          battery: device.batteryLevel,
          voltage: device.voltage,
          channel_utilization: device.channelUtilization,
          air_util_tx: device.airUtilTx,
          uptime_seconds: device.uptimeSeconds,
          last_heard: Date.now(),
          from_mqtt: true,
        });
      }
    } catch (e) {
      console.warn(
        'mcL0259 [Meshtastic MQTT] Telemetry parse failed',
        sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );
    }
  }

  private handleMqttSensorPayload(
    nodeId: number,
    payload: Uint8Array,
    portnum: (typeof PortNum)[keyof typeof PortNum],
  ): void {
    if (portnum === PortNum.PAXCOUNTER_APP) {
      this.handleMqttPaxCount(nodeId, payload);
      return;
    }
    if (portnum === PortNum.DETECTION_SENSOR_APP) {
      this.handleMqttDetectionSensor(nodeId, payload);
      return;
    }
    this.handleMqttMapReport(nodeId, payload);
  }

  private handleMqttRoutePayload(
    nodeId: number,
    payload: Uint8Array,
    hopsAway: number | undefined,
    portnum: (typeof PortNum)[keyof typeof PortNum],
  ): void {
    if (portnum === PortNum.ROUTING_APP) {
      this.handleMqttRouting(nodeId, payload, hopsAway, portnum);
      return;
    }
    this.handleMqttTraceRoute(nodeId, payload, hopsAway, portnum);
  }

  private handleMqttPaxCount(nodeId: number, payload: Uint8Array): void {
    try {
      const pax = fromBinary(PaxcountSchema as Parameters<typeof fromBinary>[0], payload) as {
        wifi?: number;
        ble?: number;
      };
      const wifiCount = typeof pax.wifi === 'number' ? pax.wifi : 0;
      const bleCount = typeof pax.ble === 'number' ? pax.ble : 0;
      this.emit('nodeUpdate', {
        node_id: nodeId,
        pax_count: wifiCount + bleCount,
        last_heard: Date.now(),
        from_mqtt: true,
      });
    } catch (e) {
      console.warn(
        'mcL0260 [Meshtastic MQTT] PaxCount parse failed',
        sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );
    }
  }

  private handleMqttDetectionSensor(nodeId: number, payload: Uint8Array): void {
    const text = new TextDecoder().decode(payload);
    this.emit('nodeUpdate', {
      node_id: nodeId,
      detection_text: text,
      last_heard: Date.now(),
      from_mqtt: true,
    });
  }

  private handleMqttMapReport(nodeId: number, payload: Uint8Array): void {
    try {
      const report = fromBinary(MapReportSchema as Parameters<typeof fromBinary>[0], payload) as {
        longName?: string;
        shortName?: string;
        hwModel?: unknown;
        role?: unknown;
        latitudeI?: number;
        longitudeI?: number;
      };
      this.emit('nodeUpdate', {
        node_id: nodeId,
        long_name: report.longName ?? undefined,
        short_name: report.shortName ?? undefined,
        // eslint-disable-next-line @typescript-eslint/no-base-to-string
        hw_model: report.hwModel != null ? String(report.hwModel) : undefined,
        role: report.role,
        latitude: report.latitudeI ? report.latitudeI / 1e7 : undefined,
        longitude: report.longitudeI ? report.longitudeI / 1e7 : undefined,
        last_heard: Date.now(),
        from_mqtt: true,
      });
    } catch (e) {
      console.warn(
        'mcL0261 [Meshtastic MQTT] MapReport parse failed',
        sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );
    }
  }

  private handleMqttRouting(
    nodeId: number,
    payload: Uint8Array,
    hopsAway: number | undefined,
    portnum: number,
  ): void {
    try {
      const routing = fromBinary(RoutingSchema as Parameters<typeof fromBinary>[0], payload) as {
        errorReason?: number;
      };
      if (routing.errorReason && routing.errorReason !== 0) {
        console.debug(
          `[Meshtastic MQTT] ROUTING error: nodeId=0x${nodeId.toString(16)} reason=${routing.errorReason}`,
        );
      }
      this.emitMinimalNodeUpdate(nodeId, hopsAway, portnum);
    } catch (e: unknown) {
      console.debug(
        '[main/mqtt-manager] catch:',
        sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );
      this.emitMinimalNodeUpdate(nodeId, hopsAway, portnum);
    }
  }

  private handleMqttTraceRoute(
    nodeId: number,
    payload: Uint8Array,
    hopsAway: number | undefined,
    portnum: number,
  ): void {
    try {
      const rd = fromBinary(RouteDiscoverySchema, payload) as {
        route?: readonly number[];
        routeBack?: readonly number[];
      };
      this.upsertNodeCache({ node_id: nodeId, last_heard: Date.now() });
      this.emit('traceRouteReply', {
        meshFrom: nodeId,
        route: rd.route != null ? [...rd.route] : [],
        routeBack: rd.routeBack != null ? [...rd.routeBack] : [],
      });
      this.emitMinimalNodeUpdate(nodeId, hopsAway, portnum);
    } catch (e) {
      console.warn(
        'mcL0262 [Meshtastic MQTT] TRACEROUTE RouteDiscovery parse failed',
        sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );
      this.upsertNodeCache({ node_id: nodeId, last_heard: Date.now() });
      this.emitMinimalNodeUpdate(nodeId, hopsAway, portnum);
    }
  }

  private emitMinimalNodeUpdate(nodeId: number, hopsAway?: number, portnum?: number): void {
    const cached = this.nodeCache.get(nodeId);
    this.emit('nodeUpdate', {
      node_id: nodeId,
      last_heard: Date.now(),
      from_mqtt: true,
      ...(cached?.long_name && { long_name: cached.long_name }),
      ...(cached?.short_name && { short_name: cached.short_name }),
      ...(cached?.hw_model && { hw_model: cached.hw_model }),
      ...(hopsAway !== undefined && { hops_away: hopsAway }),
      ...(portnum !== undefined && { portnum }),
    });
  }

  /**
   * Attempt AES-CTR decryption with a specific key (128- or 256-bit per key length).
   * Returns raw bytes on success, null if the crypto operation itself fails (e.g. bad key length).
   * Note: AES-CTR always "succeeds" cryptographically — a wrong key just produces garbage bytes.
   * Use tryDecryptAllKeys to validate by attempting protobuf decode across all known keys.
   */
  private tryDecryptWithKey(
    encrypted: Uint8Array,
    packetId: number,
    from: number,
    key: Buffer,
  ): Buffer | null {
    try {
      const nonce = Buffer.alloc(16, 0);
      nonce.writeUInt32LE(packetId >>> 0, 0);
      nonce.writeUInt32LE(from >>> 0, 8); // firmware: fromNode at byte offset 8 (after 64-bit packetId)
      const decipher = createDecipheriv(cipherForKey(key), key, nonce);
      return Buffer.concat([decipher.update(Buffer.from(encrypted)), decipher.final()]);
    } catch (e: unknown) {
      console.debug(
        '[main/mqtt-manager] catch:',
        sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );

      return null;
    }
  }

  /**
   * Wrong AES-CTR keys often yield bytes that still parse as DataSchema (especially UNKNOWN_APP).
   * Reject those candidates so tryDecryptAllKeys keeps searching for a key whose nested payload
   * matches the port (same bar as handleDecoded before emitting chat/node updates).
   */
  private decodesCandidatePayload(
    schema: Parameters<typeof fromBinary>[0],
    payload: Uint8Array,
  ): boolean {
    try {
      fromBinary(schema, payload);
      return true;
    } catch (e: unknown) {
      console.debug(
        '[main/mqtt-manager] catch:',
        sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );
      return false;
    }
  }

  private acceptsDecryptedDataCandidate(data: {
    portnum?: (typeof PortNum)[keyof typeof PortNum];
    payload?: Uint8Array;
    emoji?: number;
  }): boolean {
    const portnum = data.portnum ?? PortNum.UNKNOWN_APP;
    const payload = data.payload;

    if (portnum === PortNum.UNKNOWN_APP) return false;

    if (portnum === PortNum.TEXT_MESSAGE_APP || portnum === PortNum.ALERT_APP) {
      if (data.emoji === MESHTASTIC_TAPBACK_DATA_EMOJI_FLAG) return true;
      if (!payload?.length && !data.emoji) return false;
      return resolveMeshtasticTextMessagePayload(payload ?? new Uint8Array()) !== null;
    }
    const emptyOkSchema = CANDIDATE_EMPTY_OK_SCHEMAS[portnum];
    if (emptyOkSchema) {
      return this.decodesCandidatePayload(emptyOkSchema, payload ?? new Uint8Array());
    }
    const predicate = CANDIDATE_PORTNUM_PREDICATES[portnum];
    if (predicate) return Boolean(payload?.length && predicate(payload));

    const schema = CANDIDATE_PORTNUM_SCHEMAS[portnum];
    if (!schema) return Boolean(payload?.length);
    if (!payload?.length) return false;
    return this.decodesCandidatePayload(schema, payload);
  }

  /**
   * Try decrypting with all known PSKs (default, named channels, manual extras).
   * Validates each decryption attempt by parsing the result as a DataSchema protobuf.
   * Returns the decoded Data message if any key succeeds, null if all fail.
   */
  private tryDecryptAllKeys(
    encrypted: Uint8Array,
    packetId: number,
    from: number,
  ): {
    portnum?: (typeof PortNum)[keyof typeof PortNum];
    payload?: Uint8Array;
    emoji?: number;
    replyId?: number;
  } | null {
    const allKeys = this.allDecryptKeys;
    for (const key of allKeys) {
      const raw = this.tryDecryptWithKey(encrypted, packetId, from, key);
      if (!raw) continue;
      try {
        const data = fromBinary(DataSchema, raw);
        if (this.acceptsDecryptedDataCandidate(data)) {
          return data;
        }
      } catch (e: unknown) {
        console.debug(
          '[main/mqtt-manager] catch:',
          sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
        );
      }
    }
    console.debug('[main/mqtt-manager] no decrypt key matched packet');
    return null;
  }

  private logSampledDebug(
    key: string,
    message: string,
    intervalMs = NOISY_DEBUG_LOG_INTERVAL_MS,
  ): void {
    const now = Date.now();
    // Hash caller-supplied (often broker-derived) keys so retained Map keys are fixed-size.
    const boundedKey = createHash('sha256').update(key, 'utf8').digest('hex');
    const state = this.sampledDebugLogs.get(boundedKey);
    if (!state) {
      this.pruneSampledLogs();
      this.sampledDebugLogs.set(boundedKey, { lastLoggedAt: now, suppressedCount: 0 });
      console.debug(message); // log-filter-ok Meshtastic MQTT logs → App log panel
      return;
    }

    if (now - state.lastLoggedAt >= intervalMs) {
      const suffix =
        state.suppressedCount > 0
          ? ` (suppressed ${state.suppressedCount} similar message${state.suppressedCount === 1 ? '' : 's'})`
          : '';
      console.debug(`${message}${suffix}`); // log-filter-ok Meshtastic MQTT logs → App log panel
      state.lastLoggedAt = now;
      state.suppressedCount = 0;
      return;
    }

    state.suppressedCount += 1;
  }

  private pruneSampledLogs(): void {
    while (this.sampledDebugLogs.size > MQTTManager.MAX_SAMPLED_LOGS) {
      let oldestKey: string | undefined;
      let oldestTime = Infinity;
      for (const [k, v] of this.sampledDebugLogs) {
        if (v.lastLoggedAt < oldestTime) {
          oldestTime = v.lastLoggedAt;
          oldestKey = k;
        }
      }
      if (oldestKey) this.sampledDebugLogs.delete(oldestKey);
      else break;
    }
  }
}
