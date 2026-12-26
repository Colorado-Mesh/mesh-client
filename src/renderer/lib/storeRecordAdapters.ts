import {
  isMeshtasticBroadcastNodeNum,
  MESHTASTIC_BROADCAST_NODE_NUM,
} from '@/shared/nodeNameUtils';
import { MESHTASTIC_TAPBACK_DATA_EMOJI_FLAG } from '@/shared/reactionEmoji';
import { parseReticulumCachedAttachmentsJson } from '@/shared/reticulumCachedAttachment';
import { parseReticulumDeliveryMethod } from '@/shared/reticulumDeliveryMethod';
import { canonicalizeReticulumDestinationHash } from '@/shared/reticulumDestinationHash';
import { isAllowedReticulumReceivedVia } from '@/shared/reticulumMessageTransport';

import type { MessageRecord, MessageTransport } from '../stores/messageStore';
import type { NodeRecord } from '../stores/nodeStore';
import { useReticulumIdentityStore } from '../stores/reticulumIdentityStore';
import { observeSavedChatReceivedAt } from './chatReceiveOrder';
import { capAndDedupeMeshNeighbors, capNeighborInfoReporters } from './meshNeighborLimits';
import type { NeighborInfoEvent, TraceRouteEvent, WaypointEvent } from './protocols/Protocol';
import {
  firstGraphemeCluster,
  isReactionPickerEmojiGlyph,
  normalizeReactionEmoji,
} from './reactions';
import { registerReticulumDestinationHash, reticulumHashToNodeId } from './reticulum/destHash';
import { computeReticulumMessageHash } from './reticulum/messageHash';
import type {
  ChatMessage,
  MeshNeighbor,
  MeshNode,
  MeshWaypoint,
  NeighborInfoRecord,
} from './types';

export interface ChatReactionRow {
  emoji: number;
  payload: string;
  sender_id: number;
  sender_name: string;
  id?: number;
}

/** Register the outbound peer hash so a thread with no inbound row can still be cleared. */
function registerOutboundReticulumToHash(toHash: string | null | undefined): void {
  if (!toHash) return;
  const canonical = canonicalizeReticulumDestinationHash(toHash);
  if (!canonical) return;
  const identity = useReticulumIdentityStore.getState().identity;
  const ownLxmf = identity?.lxmf_hash
    ? canonicalizeReticulumDestinationHash(identity.lxmf_hash)
    : null;
  const ownId = identity?.identity_hash
    ? canonicalizeReticulumDestinationHash(identity.identity_hash)
    : null;
  if (canonical === ownLxmf || canonical === ownId) return;
  registerReticulumDestinationHash(reticulumHashToNodeId(canonical), canonical);
}

/** Detect Reticulum LXMF tapback rows rehydrated from SQLite (emoji-only payload + parent hash). */
function isReticulumTapbackDbRow(row: { reply_to_hash?: string | null; payload: string }): boolean {
  if (!row.reply_to_hash) return false;
  const trimmed = row.payload.trim();
  if (!trimmed) return false;
  const glyph = firstGraphemeCluster(trimmed);
  if (!glyph || glyph !== trimmed) return false;
  return isReactionPickerEmojiGlyph(glyph);
}

/** Parent key for grouping tapbacks (Meshtastic packet id or Reticulum message hash). */
export function reactionParentKeyFromChatMessage(msg: ChatMessage): string | number | undefined {
  if (msg.emoji == null) return undefined;
  if (msg.reticulum_reply_to_hash) return msg.reticulum_reply_to_hash;
  if (msg.replyId != null) return msg.replyId;
  return undefined;
}

/** Lookup keys on a parent chat message for attached tapback rows. */
export function reactionLookupKeysForParentMessage(msg: ChatMessage): (string | number)[] {
  const keys = new Set<string | number>();
  if (msg.packetId != null) keys.add(msg.packetId);
  keys.add(msg.timestamp);
  if (msg.reticulum_message_hash) keys.add(msg.reticulum_message_hash);
  return [...keys];
}

export function groupChatReactionsByParentKey(messages: ChatMessage[]): {
  regularMessages: ChatMessage[];
  reactionsByParentKey: Map<string | number, ChatReactionRow[]>;
} {
  const regular: ChatMessage[] = [];
  const reactions = new Map<string | number, ChatReactionRow[]>();

  const reactionDedupeKey = (senderId: number, emoji: number, payload: string): string =>
    `${senderId}|${emoji}|${payload.trim()}`;

  for (const msg of messages) {
    const parentKey = reactionParentKeyFromChatMessage(msg);
    if (parentKey != null) {
      const existing = reactions.get(parentKey) ?? [];
      const dedupeKey = reactionDedupeKey(msg.sender_id, msg.emoji!, msg.payload);
      if (!existing.some((r) => reactionDedupeKey(r.sender_id, r.emoji, r.payload) === dedupeKey)) {
        existing.push({
          emoji: msg.emoji!,
          payload: msg.payload,
          sender_id: msg.sender_id,
          sender_name: msg.sender_name,
          id: msg.id,
        });
        reactions.set(parentKey, existing);
      }
      continue;
    }
    regular.push(msg);
  }

  return { regularMessages: regular, reactionsByParentKey: reactions };
}

/**
 * `MessageRecord` objects are immutable once written to `messageStore` (writers always replace
 * the record object; `upsertMessage` mutates only a fresh spread). That makes a WeakMap keyed
 * by record safe and turns a per-message O(n) reallocation into O(changed rows).
 */
const chatMessageByRecord = new WeakMap<MessageRecord, ChatMessage>();

export function messageRecordToChatMessageCached(record: MessageRecord): ChatMessage {
  const cached = chatMessageByRecord.get(record);
  if (cached) return cached;
  const chat = messageRecordToChatMessage(record);
  chatMessageByRecord.set(record, chat);
  return chat;
}

export function messageRecordToChatMessage(record: MessageRecord): ChatMessage {
  const packetId = record.packetId ?? (/^\d+$/.test(record.id) ? Number(record.id) : undefined);
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Runtime guard protects external or callback-mutated state.
  const to = record.to != null && !isMeshtasticBroadcastNodeNum(record.to) ? record.to : undefined;
  const reactionScalar = record.tapback
    ? normalizeReactionEmoji(MESHTASTIC_TAPBACK_DATA_EMOJI_FLAG, record.payload)
    : undefined;
  const reticulumReplyHash = record.reticulumReplyToHash;
  const rxHops = record.rxHops ?? record.hopCount;
  // Bare hex (no Meshtastic `!`) — MessageRecord has no protocol; MeshCom/MeshCore must not show `!xxxxxxxx`.
  const trimmedSender = record.senderName?.trim();
  return {
    ...(packetId != null ? { id: packetId } : {}),
    ...(packetId == null ? { storeId: record.id } : {}),
    sender_id: record.from,
    sender_name: trimmedSender || (record.from > 0 ? record.from.toString(16) : ''),
    payload: record.payload,
    channel: record.channelIndex,
    timestamp: record.timestamp,
    localOrder: record.localOrder,
    receivedAt: record.receivedAt,
    packetId,
    status: record.status,
    mqttStatus:
      record.mqttStatus === 'sending' ||
      record.mqttStatus === 'acked' ||
      record.mqttStatus === 'failed'
        ? record.mqttStatus
        : undefined,
    receivedVia: record.receivedVia,
    isHistory: record.isHistory,
    error: record.error,
    to,
    ...(record.reticulumSenderHash ? { reticulum_sender_hash: record.reticulumSenderHash } : {}),
    ...(record.reticulumMessageHash ? { reticulum_message_hash: record.reticulumMessageHash } : {}),
    ...(reticulumReplyHash ? { reticulum_reply_to_hash: reticulumReplyHash } : {}),
    ...(reactionScalar != null ? { emoji: reactionScalar } : {}),
    replyId:
      reticulumReplyHash == null && record.replyTo != null ? Number(record.replyTo) : undefined,
    replyPreviewText: record.replyPreviewText,
    replyPreviewSender: record.replyPreviewSender,
    ...(rxHops != null ? { rxHops } : {}),
    ...(record.rxPathCallsigns?.length ? { rxPathCallsigns: [...record.rxPathCallsigns] } : {}),
    ...(record.rxPathHashSizeBytes === 1 ||
    record.rxPathHashSizeBytes === 2 ||
    record.rxPathHashSizeBytes === 3
      ? { rxPathHashSizeBytes: record.rxPathHashSizeBytes }
      : {}),
    ...(record.rxSnr != null ? { rxSnr: record.rxSnr } : {}),
    ...(record.rxRssi != null ? { rxRssi: record.rxRssi } : {}),
    ...(record.rxRadioTransport ? { rxRadioTransport: record.rxRadioTransport } : {}),
    ...(record.viaStoreForward ? { viaStoreForward: true } : {}),
    ...(record.ackProofStatus ? { ackProofStatus: record.ackProofStatus } : {}),
    ...(record.sfppPhase ? { sfppPhase: record.sfppPhase } : {}),
    ...(record.roomServerId != null ? { roomServerId: record.roomServerId } : {}),
    ...(record.channelKey ? { channelKey: record.channelKey } : {}),
    ...(record.radioNodeId != null ? { radioNodeId: record.radioNodeId } : {}),
    ...(record.meshBeacon ? { meshBeacon: { ...record.meshBeacon } } : {}),
    ...(record.localOutbound ? { localOutbound: true } : {}),
    ...(record.meshcoreDedupeKey ? { meshcoreDedupeKey: record.meshcoreDedupeKey } : {}),
    ...(record.meshcoreWireText ? { meshcoreWireText: record.meshcoreWireText } : {}),
    ...(record.reticulumDeliveryMethod
      ? { reticulumDeliveryMethod: record.reticulumDeliveryMethod }
      : {}),
    ...(record.reticulumAttachmentPath
      ? { reticulumAttachmentPath: record.reticulumAttachmentPath }
      : {}),
    ...(record.reticulumAttachments?.length
      ? { reticulumAttachments: record.reticulumAttachments }
      : {}),
    ...(record.reticulumAttachmentKind
      ? { reticulumAttachmentKind: record.reticulumAttachmentKind }
      : {}),
    ...(record.reticulumAudioMode != null ? { reticulumAudioMode: record.reticulumAudioMode } : {}),
    ...(record.reticulumAudioDurationSec != null
      ? { reticulumAudioDurationSec: record.reticulumAudioDurationSec }
      : {}),
  };
}

export function messageRecordsToChatMessages(records: MessageRecord[]): ChatMessage[] {
  return records.map(messageRecordToChatMessageCached);
}

export function nodeRecordToMeshNode(record: NodeRecord): MeshNode {
  return {
    node_id: record.nodeId,
    long_name: record.longName ?? '',
    short_name: record.shortName ?? '',
    hw_model: record.hwModel ?? '',
    snr: record.snr ?? 0,
    rssi: record.rssi ?? 0,
    battery: record.batteryLevel ?? 0,
    last_heard: record.lastHeardAt ?? 0,
    latitude: record.latitude ?? null,
    longitude: record.longitude ?? null,
    altitude: record.altitude,
    role: record.role,
    hops_away: record.hopsAway,
    via_mqtt: record.viaMqtt,
    hops: record.hops,
    path: record.path,
    heard_via_mqtt_only: record.heardViaMqttOnly,
    heard_via_mqtt: record.heardViaMqtt,
    source: record.source,
    on_radio: record.onRadio,
    favorited: record.favorited ?? false,
    voltage: record.voltage,
    channel_utilization: record.channelUtilization,
    air_util_tx: record.airUtilTx,
    env_temperature: record.temperature,
    env_mcu_temperature: record.mcuTemperature,
    env_humidity: record.relativeHumidity,
    env_pressure: record.barometricPressure,
    env_iaq: record.iaq,
    env_gas_resistance: record.gasResistance,
    env_lux: record.lux,
    env_uv_index: record.uvIndex,
    env_wind_speed: record.windSpeed,
    env_wind_direction: record.windDirection,
    env_wind_gust: record.windGust,
    env_wind_lull: record.windLull,
    env_weight: record.weight,
    env_rainfall_1h: record.rainfall1h,
    env_rainfall_24h: record.rainfall24h,
    env_lightning_strike_count_1h: record.lightningStrikeCount1h,
    env_lightning_distance_km: record.lightningDistanceKm,
    env_pm10: record.pm10Standard,
    env_pm25: record.pm25Standard,
    env_pm40: record.pm40Standard,
    env_pm100: record.pm100Standard,
    env_pm_temperature: record.pmTemperature,
    env_pm_humidity: record.pmHumidity,
    env_voc_idx: record.pmVocIdx,
    env_nox_idx: record.pmNoxIdx,
    env_co2: record.co2,
    lastPositionWarning: record.lastPositionWarning,
    num_packets_rx_bad: record.numPacketsRxBad,
    num_rx_dupe: record.numRxDupe,
    num_packets_rx: record.numPacketsRx,
    num_packets_tx: record.numPacketsTx,
    noise_floor: record.noiseFloor,
    noise_floor_observed_at: record.noiseFloorObservedAt,
    meshcore_local_stats: record.meshcoreLocalStats,
    key_manually_verified: record.keyManuallyVerified,
    has_xeddsa_signed: record.hasXeddsaSigned,
    firmware_version: record.firmwareVersion,
    ...(record.publicKeyHex ? { public_key_hex: record.publicKeyHex } : {}),
    ...(record.reticulumDestinationHash
      ? { reticulum_destination_hash: record.reticulumDestinationHash }
      : {}),
    ...(record.neighbors?.length ? { neighbors: capAndDedupeMeshNeighbors(record.neighbors) } : {}),
  };
}

/**
 * `NodeRecord` objects and identity buckets (`Record<number, NodeRecord>`) are immutable once
 * written to `nodeStore` (every upsert spreads a fresh record and a fresh identity bucket).
 * WeakMaps turn repeated multi-protocol exports from O(n) into O(1) for unchanged buckets and
 * O(changed rows) when a single node updates, while a bounded multi-slot snapshot ring preserves
 * shallow-equal structural sharing across all 4 protocols without cross-protocol eviction.
 */
let meshNodeByRecord = new WeakMap<NodeRecord, MeshNode>();
let meshNodeMapByBucket = new WeakMap<Record<number, NodeRecord>, Map<number, MeshNode>>();

const MAX_NODE_MAP_EXPORT_SLOTS = 4;
interface NodeMapExportSlot {
  map: Map<number, MeshNode>;
  snapshot: Map<number, NodeRecord>;
}
let nodeMapExportSlots: NodeMapExportSlot[] = [];

/** Scalar fields that participate in structural sharing for the App node map. */
const NODE_RECORD_COMPARE_KEYS = [
  'nodeId',
  'longName',
  'shortName',
  'hwModel',
  'snr',
  'rssi',
  'batteryLevel',
  'lastHeardAt',
  'latitude',
  'longitude',
  'altitude',
  'role',
  'hopsAway',
  'viaMqtt',
  'hops',
  'path',
  'heardViaMqttOnly',
  'heardViaMqtt',
  'source',
  'onRadio',
  'favorited',
  'voltage',
  'channelUtilization',
  'airUtilTx',
  'temperature',
  'relativeHumidity',
  'barometricPressure',
  'iaq',
  'gasResistance',
  'lux',
  'uvIndex',
  'windSpeed',
  'windDirection',
  'windGust',
  'windLull',
  'weight',
  'rainfall1h',
  'rainfall24h',
  'lastPositionWarning',
  'numPacketsRxBad',
  'numRxDupe',
  'numPacketsRx',
  'numPacketsTx',
  'noiseFloor',
  'noiseFloorObservedAt',
  'meshcoreLocalStats',
  'publicKeyHex',
  'reticulumDestinationHash',
  'lightningStrikeCount1h',
  'lightningDistanceKm',
  'pm10Standard',
  'pm25Standard',
  'pm40Standard',
  'pm100Standard',
  'pmTemperature',
  'pmHumidity',
  'pmVocIdx',
  'pmNoxIdx',
  'mcuTemperature',
  'co2',
  'keyManuallyVerified',
  'hasXeddsaSigned',
  'firmwareVersion',
  'neighbors',
] as const satisfies readonly (keyof NodeRecord)[];

function nodeRecordsShallowEqual(a: NodeRecord, b: NodeRecord): boolean {
  if (a === b) return true;
  return NODE_RECORD_COMPARE_KEYS.every((key) => a[key] === b[key]);
}

export function nodeRecordToMeshNodeCached(record: NodeRecord): MeshNode {
  const cached = meshNodeByRecord.get(record);
  if (cached) return cached;
  const node = nodeRecordToMeshNode(record);
  meshNodeByRecord.set(record, node);
  return node;
}

/** Reset export cache (tests only). */
export function resetNodeRecordsToMeshNodeMapCacheForTests(): void {
  meshNodeByRecord = new WeakMap<NodeRecord, MeshNode>();
  meshNodeMapByBucket = new WeakMap<Record<number, NodeRecord>, Map<number, MeshNode>>();
  nodeMapExportSlots = [];
}

function findMatchingNodeMapSlot(records: readonly NodeRecord[]): number {
  for (let i = 0; i < nodeMapExportSlots.length; i++) {
    const slot = nodeMapExportSlots[i];
    if (slot.map.size !== records.length) continue;
    if (records.length === 0 || slot.snapshot.has(records[0].nodeId)) {
      return i;
    }
  }
  if (records.length === 0) return -1;
  // Growing or shrinking buckets should replace their protocol's existing slot instead of
  // pinning up to MAX_NODE_MAP_EXPORT_SLOTS historical copies of the same table.
  const sampleIds = [
    records[0].nodeId,
    records[Math.floor(records.length / 2)].nodeId,
    records[records.length - 1].nodeId,
  ];
  const uniqueSamples = [...new Set(sampleIds)];
  const minOverlap = uniqueSamples.length >= 2 ? 2 : 1;
  for (let i = 0; i < nodeMapExportSlots.length; i++) {
    const slot = nodeMapExportSlots[i];
    if (slot.map.size === 0) continue;
    const maxDelta = Math.max(64, Math.ceil(Math.max(slot.map.size, records.length) * 0.25));
    if (Math.abs(slot.map.size - records.length) > maxDelta) continue;
    let hits = 0;
    for (const id of uniqueSamples) {
      if (slot.snapshot.has(id)) hits += 1;
    }
    if (hits >= minOverlap) return i;
  }
  return -1;
}

function rememberNodeMapSlot(slotIndex: number, slot: NodeMapExportSlot): void {
  if (slotIndex >= 0) {
    nodeMapExportSlots.splice(slotIndex, 1);
  } else if (nodeMapExportSlots.length >= MAX_NODE_MAP_EXPORT_SLOTS) {
    nodeMapExportSlots.pop();
  }
  nodeMapExportSlots.unshift(slot);
}

export function nodeRecordsToMeshNodeMap(records: NodeRecord[]): Map<number, MeshNode> {
  const slotIndex = findMatchingNodeMapSlot(records);
  if (slotIndex >= 0) {
    const slot = nodeMapExportSlots[slotIndex];
    const prevMap = slot.map;
    const prevSnapshot = slot.snapshot;
    let reuseEntireMap = prevMap.size === records.length;
    const next = new Map<number, MeshNode>();
    for (const record of records) {
      const prevRecord = prevSnapshot.get(record.nodeId);
      const prevNode = prevMap.get(record.nodeId);
      if (prevRecord && prevNode && nodeRecordsShallowEqual(prevRecord, record)) {
        next.set(record.nodeId, prevNode);
      } else {
        reuseEntireMap = false;
        next.set(record.nodeId, nodeRecordToMeshNodeCached(record));
      }
    }
    if (reuseEntireMap && next.size === prevMap.size) {
      if (slotIndex > 0) {
        rememberNodeMapSlot(slotIndex, slot);
      }
      return prevMap;
    }
    rememberNodeMapSlot(slotIndex, {
      map: next,
      snapshot: new Map(records.map((r) => [r.nodeId, r])),
    });
    return next;
  }
  const map = new Map<number, MeshNode>();
  for (const record of records) {
    map.set(record.nodeId, nodeRecordToMeshNodeCached(record));
  }
  rememberNodeMapSlot(-1, {
    map,
    snapshot: new Map(records.map((r) => [r.nodeId, r])),
  });
  return map;
}

/**
 * O(1) cached export for an immutable `nodeStore` identity bucket (`s.nodes[identityId]`).
 * Avoids `Object.values(byId)` and per-node scans whenever the bucket reference is unchanged.
 */
export function nodeRecordBucketToMeshNodeMap(
  byId: Record<number, NodeRecord> | undefined,
): Map<number, MeshNode> {
  if (!byId) return new Map<number, MeshNode>();
  const cached = meshNodeMapByBucket.get(byId);
  if (cached) return cached;
  const next = nodeRecordsToMeshNodeMap(Object.values(byId));
  meshNodeMapByBucket.set(byId, next);
  return next;
}

export function meshNodeToNodeRecord(node: MeshNode): NodeRecord {
  const role =
    typeof node.role === 'number'
      ? node.role
      : typeof node.role === 'string'
        ? Number(node.role)
        : undefined;
  return {
    nodeId: node.node_id,
    longName: node.long_name || undefined,
    shortName: node.short_name || undefined,
    hwModel: node.hw_model || undefined,
    snr: node.snr,
    rssi: node.rssi,
    batteryLevel: node.battery,
    lastHeardAt: node.last_heard,
    latitude: node.latitude ?? undefined,
    longitude: node.longitude ?? undefined,
    altitude: node.altitude,
    role: role != null && Number.isFinite(role) ? role : undefined,
    hopsAway: node.hops_away,
    viaMqtt: node.via_mqtt,
    hops: node.hops,
    path: node.path,
    heardViaMqttOnly: node.heard_via_mqtt_only,
    heardViaMqtt: node.heard_via_mqtt,
    source: node.source,
    onRadio: node.on_radio,
    favorited: node.favorited,
    voltage: node.voltage,
    channelUtilization: node.channel_utilization,
    airUtilTx: node.air_util_tx,
    temperature: node.env_temperature,
    mcuTemperature: node.env_mcu_temperature,
    relativeHumidity: node.env_humidity,
    barometricPressure: node.env_pressure,
    iaq: node.env_iaq,
    gasResistance: node.env_gas_resistance,
    lux: node.env_lux,
    uvIndex: node.env_uv_index,
    windSpeed: node.env_wind_speed,
    windDirection: node.env_wind_direction,
    windGust: node.env_wind_gust,
    windLull: node.env_wind_lull,
    weight: node.env_weight,
    rainfall1h: node.env_rainfall_1h,
    rainfall24h: node.env_rainfall_24h,
    lightningStrikeCount1h: node.env_lightning_strike_count_1h,
    lightningDistanceKm: node.env_lightning_distance_km,
    pm10Standard: node.env_pm10,
    pm25Standard: node.env_pm25,
    pm40Standard: node.env_pm40,
    pm100Standard: node.env_pm100,
    pmTemperature: node.env_pm_temperature,
    pmHumidity: node.env_pm_humidity,
    pmVocIdx: node.env_voc_idx,
    pmNoxIdx: node.env_nox_idx,
    co2: node.env_co2,
    lastPositionWarning: node.lastPositionWarning,
    numPacketsRxBad: node.num_packets_rx_bad,
    numRxDupe: node.num_rx_dupe,
    numPacketsRx: node.num_packets_rx,
    numPacketsTx: node.num_packets_tx,
    noiseFloor: node.noise_floor,
    noiseFloorObservedAt: node.noise_floor_observed_at,
    meshcoreLocalStats: node.meshcore_local_stats,
    publicKeyHex: node.public_key_hex,
    keyManuallyVerified: node.key_manually_verified,
    hasXeddsaSigned: node.has_xeddsa_signed,
    reticulumDestinationHash: node.reticulum_destination_hash,
    firmwareVersion: node.firmware_version,
    ...(node.neighbors?.length ? { neighbors: capAndDedupeMeshNeighbors(node.neighbors) } : {}),
  };
}

export function waypointEventsToMeshWaypointMap(
  byId: Record<number, WaypointEvent>,
): Map<number, MeshWaypoint> {
  const map = new Map<number, MeshWaypoint>();
  for (const event of Object.values(byId)) {
    map.set(event.id, {
      id: event.id,
      latitude: event.latitude,
      longitude: event.longitude,
      name: event.name,
      description: event.description,
      icon: event.icon,
      lockedTo: event.lockedTo,
      expire: event.expire,
      geofenceRadius: event.geofenceRadius,
      boundingBox: event.boundingBox,
      notifyOnEnter: event.notifyOnEnter,
      notifyOnExit: event.notifyOnExit,
      notifyFavoritesOnly: event.notifyFavoritesOnly,
      from: event.from,
      timestamp: event.timestamp,
    });
  }
  return map;
}

export function neighborInfoEventsToRecordMap(
  byNode: Record<number, NeighborInfoEvent>,
): Map<number, NeighborInfoRecord> {
  const map = new Map<number, NeighborInfoRecord>();
  for (const event of Object.values(capNeighborInfoReporters(byNode))) {
    map.set(event.nodeId, {
      nodeId: event.nodeId,
      neighbors: capAndDedupeMeshNeighbors(
        event.neighbors.map((n): MeshNeighbor => ({
          nodeId: n.nodeId,
          snr: n.snr,
          lastRxTime: n.lastRxTime,
        })),
      ),
      timestamp: event.timestamp,
    });
  }
  return map;
}

export function traceRouteEventsToResultsMap(
  events: TraceRouteEvent[],
): Map<number, { route: number[]; from: number; timestamp: number }> {
  const map = new Map<number, { route: number[]; from: number; timestamp: number }>();
  for (const event of events) {
    map.set(event.from, { from: event.from, route: event.route, timestamp: event.timestamp });
  }
  return map;
}

export function chatMessageToMessageRecord(msg: ChatMessage): MessageRecord {
  const beaconPacketId =
    msg.meshBeacon != null && msg.packetId != null && msg.packetId > 0 ? msg.packetId : undefined;
  const id =
    msg.storeId ??
    msg.reticulum_message_hash ??
    (msg.meshBeacon != null
      ? beaconPacketId != null
        ? `mesh-beacon-${msg.sender_id}-${beaconPacketId}`
        : `mesh-beacon-${msg.sender_id}-${msg.timestamp}`
      : msg.packetId != null
        ? String(msg.packetId)
        : `${msg.sender_id}-${msg.timestamp}-${msg.channel}`);
  const to =
    msg.to != null && !isMeshtasticBroadcastNodeNum(msg.to)
      ? msg.to
      : MESHTASTIC_BROADCAST_NODE_NUM;
  return {
    id,
    ...(beaconPacketId != null ? { packetId: beaconPacketId } : {}),
    from: msg.sender_id,
    senderName: msg.sender_name,
    to,
    payload: msg.payload,
    channelIndex: msg.channel,
    timestamp: msg.timestamp,
    localOrder: msg.localOrder,
    receivedAt: msg.receivedAt,
    // `queued` is outbox-only (not a MessageRecord status). `blocked` is a first-class
    // chat status (missing key / orphan DM) and must survive round-trip.
    status: msg.status === 'queued' ? undefined : msg.status,
    mqttStatus: msg.mqttStatus,
    receivedVia: msg.receivedVia,
    isHistory: msg.isHistory,
    error: msg.error,
    tapback: msg.emoji != null ? true : undefined,
    replyTo: msg.reticulum_reply_to_hash ?? (msg.replyId != null ? String(msg.replyId) : undefined),
    replyPreviewText: msg.replyPreviewText,
    replyPreviewSender: msg.replyPreviewSender,
    ...(msg.rxHops != null ? { rxHops: msg.rxHops } : {}),
    ...(msg.rxPathCallsigns?.length ? { rxPathCallsigns: [...msg.rxPathCallsigns] } : {}),
    ...(msg.rxPathHashSizeBytes === 1 ||
    msg.rxPathHashSizeBytes === 2 ||
    msg.rxPathHashSizeBytes === 3
      ? { rxPathHashSizeBytes: msg.rxPathHashSizeBytes }
      : {}),
    ...(msg.rxSnr != null ? { rxSnr: msg.rxSnr } : {}),
    ...(msg.rxRssi != null ? { rxRssi: msg.rxRssi } : {}),
    ...(msg.rxRadioTransport ? { rxRadioTransport: msg.rxRadioTransport } : {}),
    ...(msg.viaStoreForward ? { viaStoreForward: true } : {}),
    ...(msg.ackProofStatus ? { ackProofStatus: msg.ackProofStatus } : {}),
    ...(msg.sfppPhase ? { sfppPhase: msg.sfppPhase } : {}),
    ...(msg.reticulum_message_hash ? { reticulumMessageHash: msg.reticulum_message_hash } : {}),
    ...(msg.reticulum_sender_hash ? { reticulumSenderHash: msg.reticulum_sender_hash } : {}),
    ...(msg.reticulum_reply_to_hash ? { reticulumReplyToHash: msg.reticulum_reply_to_hash } : {}),
    ...(msg.roomServerId != null ? { roomServerId: msg.roomServerId } : {}),
    ...(msg.channelKey ? { channelKey: msg.channelKey } : {}),
    ...(msg.radioNodeId != null ? { radioNodeId: msg.radioNodeId } : {}),
    ...(msg.meshBeacon ? { meshBeacon: { ...msg.meshBeacon } } : {}),
    ...(msg.localOutbound ? { localOutbound: true } : {}),
    ...(msg.meshcoreDedupeKey ? { meshcoreDedupeKey: msg.meshcoreDedupeKey } : {}),
    ...(msg.meshcoreWireText ? { meshcoreWireText: msg.meshcoreWireText } : {}),
    ...(msg.reticulumDeliveryMethod
      ? { reticulumDeliveryMethod: msg.reticulumDeliveryMethod }
      : {}),
    ...(msg.reticulumAttachmentPath
      ? { reticulumAttachmentPath: msg.reticulumAttachmentPath }
      : {}),
    ...(msg.reticulumAttachments?.length ? { reticulumAttachments: msg.reticulumAttachments } : {}),
    ...(msg.reticulumAttachmentKind
      ? { reticulumAttachmentKind: msg.reticulumAttachmentKind }
      : {}),
    ...(msg.reticulumAudioMode != null ? { reticulumAudioMode: msg.reticulumAudioMode } : {}),
    ...(msg.reticulumAudioDurationSec != null
      ? { reticulumAudioDurationSec: msg.reticulumAudioDurationSec }
      : {}),
  };
}

export function reticulumDbRowToMessageRecord(row: {
  sender_id: string;
  sender_name?: string | null;
  payload: string;
  timestamp: number;
  to_hash?: string | null;
  reply_to_hash?: string | null;
  message_hash?: string | null;
  received_via?: string | null;
  delivery_status?: string | null;
  delivery_method?: string | null;
  attachment_path?: string | null;
  attachments_json?: string | null;
  audio_mode?: number | null;
  audio_duration_sec?: number | null;
  /** First local receipt in ms; null on rows saved before it was kept (`chatReceiveOrder.ts`). */
  received_at?: number | null;
}): MessageRecord {
  const from = reticulumHashToNodeId(row.sender_id);
  registerReticulumDestinationHash(from, row.sender_id);
  registerOutboundReticulumToHash(row.to_hash);
  observeSavedChatReceivedAt(row.received_at);
  const messageHash =
    row.message_hash ?? computeReticulumMessageHash(row.sender_id, row.timestamp, row.payload);
  const isTapback = isReticulumTapbackDbRow(row);
  const receivedVia: MessageTransport | undefined =
    typeof row.received_via === 'string' && isAllowedReticulumReceivedVia(row.received_via)
      ? (row.received_via as MessageTransport)
      : undefined;
  const deliveryMethod = parseReticulumDeliveryMethod(row.delivery_method);
  const status: MessageRecord['status'] =
    row.delivery_status === 'failed'
      ? 'failed'
      : row.delivery_status === 'sending' ||
          row.delivery_status === 'pending' ||
          row.delivery_status === 'queued'
        ? 'sending'
        : 'acked';
  return {
    id: messageHash,
    from,
    senderName: row.sender_name ?? row.sender_id.slice(0, 12),
    to: row.to_hash ? reticulumHashToNodeId(row.to_hash) : 0,
    payload: row.payload,
    channelIndex: 0,
    timestamp: row.timestamp,
    ...(row.received_at != null ? { receivedAt: row.received_at } : {}),
    status,
    reticulumMessageHash: messageHash,
    reticulumSenderHash: row.sender_id,
    ...(isTapback
      ? { tapback: true, reticulumReplyToHash: row.reply_to_hash! }
      : row.reply_to_hash
        ? { reticulumReplyToHash: row.reply_to_hash }
        : {}),
    ...(receivedVia ? { receivedVia } : {}),
    ...(deliveryMethod ? { reticulumDeliveryMethod: deliveryMethod } : {}),
    ...(row.attachment_path ? { reticulumAttachmentPath: row.attachment_path } : {}),
    ...(() => {
      const attachments = parseReticulumCachedAttachmentsJson(row.attachments_json);
      if (attachments.length > 0) return { reticulumAttachments: attachments };
      if (row.attachment_path) {
        return {
          reticulumAttachments: [
            {
              path: row.attachment_path,
              fileName: row.attachment_path.split(/[/\\]/).pop() || 'attachment',
              mimeType: 'application/octet-stream',
            },
          ],
        };
      }
      return {};
    })(),
    ...(row.attachment_path &&
    (row.audio_mode != null ||
      row.attachment_path.toLowerCase().endsWith('.ogg') ||
      /^\[voice:/i.test(row.payload))
      ? { reticulumAttachmentKind: 'audio' as const }
      : {}),
    ...(row.audio_mode != null ? { reticulumAudioMode: row.audio_mode } : {}),
    ...(row.audio_duration_sec != null
      ? { reticulumAudioDurationSec: row.audio_duration_sec }
      : {}),
  };
}
