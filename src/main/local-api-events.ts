/**
 * Validation and normalization for live events pushed from the renderer to the Local API
 * WebSocket stream. Main must not broadcast arbitrary renderer JSON: every field is bounded and
 * reduced to the documented event DTO before it is stamped and sent to subscribers.
 */
import {
  LOCAL_API_EVENT_TYPES,
  type LocalApiConnectionEventData,
  type LocalApiEventType,
  type LocalApiFocusEventData,
  type LocalApiIdentityDescriptor,
  type LocalApiMessageDeletedEventData,
  type LocalApiMessageEventData,
  type LocalApiNodeDeletedEventData,
  type LocalApiNodeEventData,
  type LocalApiRendererEvent,
} from '../shared/hobbyistGapsContracts';
import { isMeshProtocol, type MeshProtocol } from '../shared/meshProtocol';
import { parseLocalApiIdentities } from './local-api-reads';

const MAX_ID = 256;
const MAX_TEXT = 32_768;
const MAX_PREVIEW = 4096;
const MAX_LABEL = 512;
const MAX_META = 8192;

function isObject(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

function boundedString(value: unknown, max: number, required = false): string | null {
  if (typeof value !== 'string') return required ? null : null;
  if (value.length > max) return null;
  if (required && value.length === 0) return null;
  return value;
}

function optionalString(value: unknown, max: number): string | null | undefined {
  if (value == null) return null;
  if (typeof value !== 'string' || value.length > max) return undefined;
  return value;
}

function finiteNumber(value: unknown): number | null | undefined {
  if (value == null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return value;
}

function integer(value: unknown): number | null | undefined {
  if (value == null) return null;
  if (typeof value !== 'number' || !Number.isInteger(value)) return undefined;
  return value;
}

function booleanOr(value: unknown, fallback: boolean): boolean | undefined {
  if (value === undefined) return fallback;
  return typeof value === 'boolean' ? value : undefined;
}

function isValidEventName(value: unknown): value is LocalApiEventType {
  return typeof value === 'string' && (LOCAL_API_EVENT_TYPES as readonly string[]).includes(value);
}

function sanitizeMessageData(raw: unknown): LocalApiMessageEventData | null {
  if (!isObject(raw)) return null;
  const messageId = boundedString(raw.messageId, MAX_ID, true);
  const replacesMessageId =
    raw.replacesMessageId == null ? null : optionalString(raw.replacesMessageId, MAX_ID);
  const payload = boundedString(raw.payload, MAX_TEXT, true);
  const senderId = finiteNumber(raw.senderId);
  const to = finiteNumber(raw.to);
  const channelIndex = integer(raw.channelIndex);
  const timestamp = finiteNumber(raw.timestamp);
  const receivedAt = finiteNumber(raw.receivedAt);
  const packetId = integer(raw.packetId);
  const senderName = optionalString(raw.senderName, MAX_LABEL);
  const status = optionalString(raw.status, MAX_LABEL);
  const mqttStatus = optionalString(raw.mqttStatus, MAX_LABEL);
  const receivedVia = optionalString(raw.receivedVia, MAX_LABEL);
  const rxHops = integer(raw.rxHops);
  const rxSnr = finiteNumber(raw.rxSnr);
  const rxRssi = finiteNumber(raw.rxRssi);
  const replyTo = optionalString(raw.replyTo, MAX_ID);
  const replyPreviewText = optionalString(raw.replyPreviewText, MAX_PREVIEW);
  const replyPreviewSender = optionalString(raw.replyPreviewSender, MAX_LABEL);
  const roomServerId = integer(raw.roomServerId);
  const error = optionalString(raw.error, MAX_LABEL);
  const meshBeacon = optionalString(raw.meshBeacon, MAX_META);
  const localOutbound = booleanOr(raw.localOutbound, false);
  const viaStoreForward = booleanOr(raw.viaStoreForward, false);
  if (
    messageId == null ||
    replacesMessageId === undefined ||
    payload == null ||
    senderId == null ||
    to === undefined ||
    channelIndex == null ||
    timestamp == null ||
    receivedAt === undefined ||
    packetId === undefined ||
    senderName === undefined ||
    status === undefined ||
    mqttStatus === undefined ||
    receivedVia === undefined ||
    rxHops === undefined ||
    rxSnr === undefined ||
    rxRssi === undefined ||
    replyTo === undefined ||
    replyPreviewText === undefined ||
    replyPreviewSender === undefined ||
    roomServerId === undefined ||
    error === undefined ||
    meshBeacon === undefined ||
    localOutbound === undefined ||
    viaStoreForward === undefined
  ) {
    return null;
  }
  return {
    messageId,
    replacesMessageId,
    senderId: senderId >>> 0,
    senderName,
    to: to == null ? null : to >>> 0,
    payload,
    channelIndex,
    timestamp,
    receivedAt,
    packetId,
    status,
    mqttStatus,
    receivedVia,
    rxHops,
    rxSnr,
    rxRssi,
    replyTo,
    replyPreviewText,
    replyPreviewSender,
    roomServerId,
    localOutbound,
    viaStoreForward,
    error,
    meshBeacon,
  };
}

function sanitizeMessageDeletedData(raw: unknown): LocalApiMessageDeletedEventData | null {
  if (!isObject(raw)) return null;
  const messageId = boundedString(raw.messageId, MAX_ID, true);
  return messageId == null ? null : { messageId };
}

function sanitizeNodeData(raw: unknown): LocalApiNodeEventData | null {
  if (!isObject(raw)) return null;
  const nodeId = finiteNumber(raw.nodeId);
  const longName = optionalString(raw.longName, MAX_LABEL);
  const shortName = optionalString(raw.shortName, MAX_LABEL);
  const hwModel = optionalString(raw.hwModel, MAX_LABEL);
  const role = integer(raw.role);
  const lastHeardAt = finiteNumber(raw.lastHeardAt);
  const latitude = finiteNumber(raw.latitude);
  const longitude = finiteNumber(raw.longitude);
  const altitude = finiteNumber(raw.altitude);
  const batteryLevel = finiteNumber(raw.batteryLevel);
  const voltage = finiteNumber(raw.voltage);
  const snr = finiteNumber(raw.snr);
  const rssi = finiteNumber(raw.rssi);
  const hopsAway = integer(raw.hopsAway);
  const viaMqttRaw = raw.viaMqtt;
  const viaMqtt =
    viaMqttRaw == null
      ? null
      : typeof viaMqttRaw === 'boolean'
        ? viaMqttRaw
        : viaMqttRaw === 0
          ? false
          : viaMqttRaw === 1
            ? true
            : undefined;
  const source =
    raw.source == null
      ? null
      : raw.source === 'rf' || raw.source === 'mqtt'
        ? raw.source
        : undefined;
  const favorited = booleanOr(raw.favorited, false);
  const onRadio = raw.onRadio == null ? null : booleanOr(raw.onRadio, false);
  const reticulumDestinationHash = optionalString(raw.reticulumDestinationHash, MAX_ID);
  if (
    nodeId == null ||
    longName === undefined ||
    shortName === undefined ||
    hwModel === undefined ||
    role === undefined ||
    lastHeardAt === undefined ||
    latitude === undefined ||
    longitude === undefined ||
    altitude === undefined ||
    batteryLevel === undefined ||
    voltage === undefined ||
    snr === undefined ||
    rssi === undefined ||
    hopsAway === undefined ||
    viaMqtt === undefined ||
    source === undefined ||
    favorited === undefined ||
    onRadio === undefined ||
    reticulumDestinationHash === undefined
  ) {
    return null;
  }
  return {
    nodeId: nodeId >>> 0,
    longName,
    shortName,
    hwModel,
    role,
    lastHeardAt,
    latitude,
    longitude,
    altitude,
    batteryLevel,
    voltage,
    snr,
    rssi,
    hopsAway,
    viaMqtt,
    source,
    favorited,
    onRadio,
    reticulumDestinationHash,
  };
}

function sanitizeNodeDeletedData(raw: unknown): LocalApiNodeDeletedEventData | null {
  if (!isObject(raw)) return null;
  const nodeId = finiteNumber(raw.nodeId);
  return nodeId == null ? null : { nodeId: nodeId >>> 0 };
}

function sanitizeConnectionData(raw: unknown): LocalApiConnectionEventData | null {
  if (!isObject(raw)) return null;
  const status = boundedString(raw.status, MAX_LABEL, true);
  const mqttStatus = boundedString(raw.mqttStatus, MAX_LABEL, true);
  const connectionType = optionalString(raw.connectionType, MAX_LABEL);
  const connectionLoss = booleanOr(raw.connectionLoss, false);
  const reconnectAttempt = integer(raw.reconnectAttempt);
  if (
    status == null ||
    mqttStatus == null ||
    connectionType === undefined ||
    connectionLoss === undefined ||
    reconnectAttempt === undefined ||
    reconnectAttempt == null ||
    reconnectAttempt < 0
  ) {
    return null;
  }
  return { status, mqttStatus, connectionType, connectionLoss, reconnectAttempt };
}

function sanitizeFocusData(
  raw: unknown,
): { identityId: string | null; protocol: MeshProtocol | null } | null {
  if (!isObject(raw)) return null;
  if (raw.identityId == null && raw.protocol == null) return { identityId: null, protocol: null };
  if (typeof raw.identityId !== 'string' || typeof raw.protocol !== 'string') return null;
  const identityId = raw.identityId.trim();
  if (!identityId || identityId.length > 128 || !isMeshProtocol(raw.protocol)) return null;
  return { identityId, protocol: raw.protocol };
}

function sanitizeIdentities(raw: unknown): LocalApiIdentityDescriptor[] | null {
  if (!isObject(raw)) return null;
  return parseLocalApiIdentities(raw.identities);
}

/** Validate and normalize one renderer event; returns null when malformed. */
export function sanitizeLocalApiRendererEvent(raw: unknown): LocalApiRendererEvent | null {
  if (!isObject(raw) || !isValidEventName(raw.event)) return null;
  const event = raw.event;
  if (event === 'identities.changed') {
    const identities = sanitizeIdentities(raw.data);
    if (!identities) return null;
    return {
      event,
      identityId: null,
      protocol: null,
      data: { identities },
    };
  }
  if (event === 'focus.changed') {
    const focus = sanitizeFocusData(raw.data);
    if (!focus) return null;
    return {
      event,
      identityId: focus.identityId,
      protocol: focus.protocol,
      data: {
        identityId: focus.identityId,
        protocol: focus.protocol,
      } satisfies LocalApiFocusEventData,
    };
  }
  if (typeof raw.identityId !== 'string') return null;
  const identityId = raw.identityId.trim();
  if (!identityId || identityId.length > 128) return null;
  if (typeof raw.protocol !== 'string' || !isMeshProtocol(raw.protocol)) return null;
  const protocol = raw.protocol;
  switch (event) {
    case 'message.added':
    case 'message.updated': {
      const data = sanitizeMessageData(raw.data);
      return data ? { event, identityId, protocol, data } : null;
    }
    case 'message.deleted': {
      const data = sanitizeMessageDeletedData(raw.data);
      return data ? { event, identityId, protocol, data } : null;
    }
    case 'node.updated': {
      const data = sanitizeNodeData(raw.data);
      return data ? { event, identityId, protocol, data } : null;
    }
    case 'node.deleted': {
      const data = sanitizeNodeDeletedData(raw.data);
      return data ? { event, identityId, protocol, data } : null;
    }
    case 'connection.updated': {
      const data = sanitizeConnectionData(raw.data);
      return data ? { event, identityId, protocol, data } : null;
    }
  }
}

/** Validate a renderer batch and report how many entries were rejected (for sequence gaps). */
export function sanitizeLocalApiRendererEventsBatch(raw: unknown): {
  events: LocalApiRendererEvent[];
  dropped: number;
} {
  if (!Array.isArray(raw)) return { events: [], dropped: 0 };
  const events: LocalApiRendererEvent[] = [];
  let dropped = 0;
  for (const entry of raw) {
    const clean = sanitizeLocalApiRendererEvent(entry);
    if (clean) events.push(clean);
    else dropped += 1;
  }
  return { events, dropped };
}
