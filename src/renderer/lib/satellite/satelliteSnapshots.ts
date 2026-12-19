import type { GpsSource, OurPosition } from '@/renderer/lib/gpsSource';
import type { ChatMessage, ConnectionType, MeshNode } from '@/renderer/lib/types';
import type { RrcChatMessage } from '@/shared/rrc-types';
import type { SatelliteChatProtocol, SatelliteMapProtocol } from '@/shared/satellitePanel';

const SATELLITE_NODE_LIMIT = 800;
export const SATELLITE_CHAT_MESSAGE_LIMIT = 500;
const SATELLITE_PACKET_LIMIT = 300;
const SATELLITE_TEXT_LIMIT = 2_000;
const SATELLITE_RRC_MESSAGE_LIMIT = 500;
const SATELLITE_RRC_HUB_LIMIT = 120;
const SATELLITE_RRC_ROOM_LIMIT = 80;
const SATELLITE_RRC_LISTED_LIMIT = 120;
const SATELLITE_RRC_MEMBER_LIMIT = 100;
const SATELLITE_MARKER_LIMIT = 500;
const SATELLITE_NOMAD_CONTENT_LIMIT = 256 * 1024;
const SATELLITE_NOMAD_NODE_LIMIT = 200;

const GPS_SOURCES: readonly GpsSource[] = ['device', 'browser', 'ip', 'static', 'advert'];
const CONNECTION_TYPES: readonly ConnectionType[] = [
  'ble',
  'serial',
  'http',
  'tcp',
  'udp',
  'netconsole',
];

export interface SatelliteNode {
  node_id: number;
  long_name: string;
  short_name: string;
  hw_model: string;
  snr: number;
  battery: number;
  last_heard: number;
  latitude: number | null;
  longitude: number | null;
  rssi?: number;
  role?: number;
  hops_away?: number;
  favorited?: boolean;
}

export interface SatellitePosition {
  lat: number;
  lon: number;
  source: GpsSource;
}

export interface SatellitePacket {
  ts: number;
  fromNodeId: number | null;
}

export interface SatelliteMapSnapshot {
  kind: 'mapOverview' | 'mapRadar';
  protocol: SatelliteMapProtocol;
  identityId: string | null;
  myNodeNum: number;
  ourPosition: SatellitePosition | null;
  nodes: SatelliteNode[];
  packets: SatellitePacket[];
}

export interface SatelliteChatSnapshot {
  kind: 'chat';
  protocol: SatelliteChatProtocol;
  identityId: string | null;
  myNodeNum: number;
  ownNodeIds: number[];
  messages: ChatMessage[];
  channels: { index: number; name: string }[];
  nodes: SatelliteNode[];
  isConnected: boolean;
  isMqttOnly: boolean;
  connectionType: ConnectionType | null;
  dmOnlyChat: boolean;
  /** Pop-out Chat keeps restored chips read-only until the live dump arrives. */
  channelSendBlockedUntilDump: boolean;
}

/** Login role copied into a pop-out. Passwords stay in the main window. */
export type SatelliteRoomSessionRole = 'readonly' | 'readwrite' | 'admin';

export interface SatelliteRoomSession {
  nodeId: number;
  role: SatelliteRoomSessionRole;
}

export interface SatelliteRoomsSnapshot {
  kind: 'rooms';
  identityId: string | null;
  myNodeNum: number;
  isConnected: boolean;
  connectionType: ConnectionType | null;
  /** Currently open room in the main window — pop-out restores this conversation. */
  selectedRoomId: number | null;
  /** Rooms with a live login in the main window. The pop-out has no radio session of its own. */
  sessions: SatelliteRoomSession[];
  nodes: SatelliteNode[];
  messages: ChatMessage[];
}

export interface SatelliteRrcMessage {
  id: string;
  room: string;
  kind: RrcChatMessage['kind'];
  body: string;
  nickname: string | null;
  timestamp: number;
  sender_hash: string | null;
  react_to?: string | null;
  react_op?: number | null;
}

export interface SatelliteRrcHub {
  destination_hash: string;
  display_name: string | null;
  favorited: boolean;
  source: string | null;
  hops: number | null;
  announce_stamped?: boolean | null;
}

export interface SatelliteRrcMember {
  identity_hash: string;
  nickname: string | null;
}

export interface SatelliteRrcRoom {
  name: string;
  topic: string | null;
  member_count: number;
  members: SatelliteRrcMember[];
}

export interface SatelliteRrcListedRoom {
  name: string;
  topic: string | null;
}

export interface SatelliteRrcSessionRow {
  hub: string;
  status: string;
  hubName: string | null;
  activeRoom: string | null;
}

export interface SatelliteRrcSnapshot {
  kind: 'rrc';
  identityId: string | null;
  hubDestHash: string | null;
  hubName: string | null;
  room: string | null;
  status: string;
  nickname: string | null;
  muted: boolean;
  localIdentityHash: string | null;
  sidecarRunning: boolean;
  capabilities: { direct_notice?: boolean; action?: boolean; resource_envelope?: boolean };
  limits: {
    max_nick_bytes?: number | null;
    max_room_name_bytes?: number | null;
    max_msg_body_bytes?: number | null;
  };
  hubs: SatelliteRrcHub[];
  rooms: SatelliteRrcRoom[];
  listedRooms: SatelliteRrcListedRoom[];
  sessions: SatelliteRrcSessionRow[];
  unreadByRoom: Record<string, number>;
  unreadByHub: Record<string, number>;
  messages: SatelliteRrcMessage[];
}

export interface SatelliteNomadNode {
  hash: string;
  name: string;
  favorited: boolean;
  hops: number | null;
}

export interface SatelliteNomadSnapshot {
  kind: 'nomad';
  identityId: string | null;
  hash: string | null;
  path: string;
  content: string | null;
  contentType: string | null;
  fitWidth: boolean;
  displayName: string | null;
  hops: number | null;
  urlBar: string;
  canGoBack: boolean;
  canGoForward: boolean;
  favorited: boolean;
  identifying: boolean;
  sidecarRunning: boolean;
  /** Favourites first, then other announces, so a cap still keeps starred pages. */
  nodes: SatelliteNomadNode[];
}

export interface SatelliteReticulumMarker {
  discoveryHash: string;
  name: string;
  interfaceType: string;
  latitude: number;
  longitude: number;
  reachable: boolean;
  peerHash: string | null;
}

export interface SatelliteReticulumMapSnapshot {
  kind: 'reticulumMap';
  identityId: string | null;
  stackConfigured: boolean;
  markers: SatelliteReticulumMarker[];
}

function hubsForSatelliteSnapshot(
  hubs: readonly SatelliteRrcHub[],
  selectedHash: string | null,
): SatelliteRrcHub[] {
  const limited = hubs.slice(0, SATELLITE_RRC_HUB_LIMIT);
  const selected = selectedHash?.trim().toLowerCase() ?? '';
  if (!selected) return limited;
  if (limited.some((hub) => hub.destination_hash.trim().toLowerCase() === selected)) {
    return limited;
  }
  const found = hubs.find((hub) => hub.destination_hash.trim().toLowerCase() === selected);
  if (!found) return limited;
  if (limited.length < SATELLITE_RRC_HUB_LIMIT) return [...limited, found];
  return [...limited.slice(0, SATELLITE_RRC_HUB_LIMIT - 1), found];
}

function clip(value: string, max: number): string {
  return value.length > max ? value.slice(0, max) : value;
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function slimMeshNode(node: MeshNode): SatelliteNode {
  return {
    node_id: node.node_id,
    long_name: clip(node.long_name, 128),
    short_name: clip(node.short_name, 16),
    hw_model: clip(node.hw_model, 64),
    snr: finite(node.snr) ? node.snr : 0,
    battery: finite(node.battery) ? node.battery : 0,
    last_heard: finite(node.last_heard) ? node.last_heard : 0,
    latitude: finite(node.latitude) ? node.latitude : null,
    longitude: finite(node.longitude) ? node.longitude : null,
    rssi: finite(node.rssi) ? node.rssi : undefined,
    role: finite(node.role) ? node.role : undefined,
    hops_away: finite(node.hops_away) ? node.hops_away : undefined,
    favorited: node.favorited === true,
  };
}

function satelliteNodeToMeshNode(node: SatelliteNode): MeshNode {
  return {
    node_id: node.node_id,
    long_name: node.long_name,
    short_name: node.short_name,
    hw_model: node.hw_model,
    snr: node.snr,
    battery: node.battery,
    last_heard: node.last_heard,
    latitude: node.latitude,
    longitude: node.longitude,
    rssi: node.rssi,
    role: node.role,
    hops_away: node.hops_away,
    favorited: node.favorited,
  };
}

export function satelliteNodesToMap(nodes: readonly SatelliteNode[]): Map<number, MeshNode> {
  const map = new Map<number, MeshNode>();
  for (const node of nodes) map.set(node.node_id, satelliteNodeToMeshNode(node));
  return map;
}

function hasMapPosition(node: MeshNode): boolean {
  return (
    finite(node.latitude) &&
    finite(node.longitude) &&
    !(node.latitude === 0 && node.longitude === 0)
  );
}

function slimPosition(position: OurPosition | null | undefined): SatellitePosition | null {
  if (!position || !finite(position.lat) || !finite(position.lon)) return null;
  if (!GPS_SOURCES.includes(position.source)) return null;
  return { lat: position.lat, lon: position.lon, source: position.source };
}

function takeLast<T>(items: readonly T[], limit: number): T[] {
  if (items.length <= limit) return [...items];
  return items.slice(items.length - limit);
}

function slimPackets(
  packets: readonly { ts: number; fromNodeId?: number | null }[] | undefined,
): SatellitePacket[] {
  if (!packets) return [];
  const out: SatellitePacket[] = [];
  for (const packet of takeLast(packets, SATELLITE_PACKET_LIMIT)) {
    if (!finite(packet.ts)) continue;
    const from = packet.fromNodeId;
    out.push({
      ts: packet.ts,
      fromNodeId: typeof from === 'number' && Number.isInteger(from) ? from : null,
    });
  }
  return out;
}

function slimChatMessage(message: ChatMessage): ChatMessage {
  return {
    id: message.id,
    storeId: message.storeId,
    sender_id: message.sender_id,
    sender_name: clip(message.sender_name, 128),
    payload: clip(message.payload, SATELLITE_TEXT_LIMIT),
    channel: message.channel,
    timestamp: message.timestamp,
    receivedAt: message.receivedAt,
    status: message.status,
    mqttStatus: message.mqttStatus,
    packetId: message.packetId,
    emoji: message.emoji,
    replyId: message.replyId,
    to: message.to,
    receivedVia: message.receivedVia,
    replyPreviewText: message.replyPreviewText
      ? clip(message.replyPreviewText, 80)
      : message.replyPreviewText,
    replyPreviewSender: message.replyPreviewSender
      ? clip(message.replyPreviewSender, 128)
      : message.replyPreviewSender,
    roomServerId: message.roomServerId,
    channelKey: message.channelKey,
    reticulum_sender_hash: message.reticulum_sender_hash,
    reticulum_destination_hash: message.reticulum_destination_hash,
    reticulum_message_hash: message.reticulum_message_hash,
    reticulum_reply_to_hash: message.reticulum_reply_to_hash,
    error: message.error ? clip(message.error, 240) : message.error,
  };
}

function connectionType(value: ConnectionType | null | undefined): ConnectionType | null {
  return value && CONNECTION_TYPES.includes(value) ? value : null;
}

function readChatReceivedVia(value: unknown): ChatMessage['receivedVia'] | undefined {
  if (typeof value !== 'string' || value.length === 0) return undefined;
  if (
    value === 'rf' ||
    value === 'ble' ||
    value === 'mqtt' ||
    value === 'both' ||
    value === 'tcp' ||
    value === 'network' ||
    value === 'paper'
  ) {
    return value;
  }
  if (/^(rf|ble|tcp|network)\+/.test(value)) {
    return value as ChatMessage['receivedVia'];
  }
  return undefined;
}

function readChatMessages(value: unknown): ChatMessage[] {
  if (!Array.isArray(value)) return [];
  const messages: ChatMessage[] = [];
  for (const entry of value) {
    if (
      !isRecord(entry) ||
      !finite(entry.sender_id) ||
      typeof entry.sender_name !== 'string' ||
      typeof entry.payload !== 'string' ||
      !finite(entry.channel) ||
      !finite(entry.timestamp)
    ) {
      continue;
    }
    messages.push({
      id: finite(entry.id) ? entry.id : undefined,
      storeId: typeof entry.storeId === 'string' ? entry.storeId : undefined,
      sender_id: entry.sender_id,
      sender_name: entry.sender_name,
      payload: entry.payload,
      channel: entry.channel,
      timestamp: entry.timestamp,
      receivedAt: finite(entry.receivedAt) ? entry.receivedAt : undefined,
      status:
        entry.status === 'sending' ||
        entry.status === 'acked' ||
        entry.status === 'failed' ||
        entry.status === 'queued' ||
        entry.status === 'blocked'
          ? entry.status
          : undefined,
      mqttStatus:
        entry.mqttStatus === 'sending' ||
        entry.mqttStatus === 'acked' ||
        entry.mqttStatus === 'failed'
          ? entry.mqttStatus
          : undefined,
      packetId: finite(entry.packetId) ? entry.packetId : undefined,
      emoji: finite(entry.emoji) ? entry.emoji : undefined,
      replyId: finite(entry.replyId) ? entry.replyId : undefined,
      to: finite(entry.to) ? entry.to : undefined,
      receivedVia: readChatReceivedVia(entry.receivedVia),
      replyPreviewText:
        typeof entry.replyPreviewText === 'string' ? entry.replyPreviewText : undefined,
      replyPreviewSender:
        typeof entry.replyPreviewSender === 'string' ? entry.replyPreviewSender : undefined,
      roomServerId: finite(entry.roomServerId) ? entry.roomServerId : undefined,
      channelKey: typeof entry.channelKey === 'string' ? entry.channelKey : undefined,
      reticulum_sender_hash:
        typeof entry.reticulum_sender_hash === 'string' ? entry.reticulum_sender_hash : undefined,
      reticulum_destination_hash:
        typeof entry.reticulum_destination_hash === 'string'
          ? entry.reticulum_destination_hash
          : undefined,
      reticulum_message_hash:
        typeof entry.reticulum_message_hash === 'string' ? entry.reticulum_message_hash : undefined,
      reticulum_reply_to_hash:
        typeof entry.reticulum_reply_to_hash === 'string'
          ? entry.reticulum_reply_to_hash
          : undefined,
      error: typeof entry.error === 'string' ? entry.error : undefined,
    });
  }
  return messages.slice(-SATELLITE_CHAT_MESSAGE_LIMIT);
}

export function buildMapSnapshot(input: {
  kind: 'mapOverview' | 'mapRadar';
  protocol: SatelliteMapProtocol;
  identityId?: string | null;
  myNodeNum: number;
  ourPosition?: OurPosition | null;
  nodes: ReadonlyMap<number, MeshNode>;
  packets?: readonly { ts: number; fromNodeId?: number | null }[];
}): SatelliteMapSnapshot {
  const positioned: SatelliteNode[] = [];
  for (const node of input.nodes.values()) {
    if (!hasMapPosition(node)) continue;
    positioned.push(slimMeshNode(node));
    if (positioned.length >= SATELLITE_NODE_LIMIT) break;
  }
  return {
    kind: input.kind,
    protocol: input.protocol,
    identityId: input.identityId ?? null,
    myNodeNum: input.myNodeNum,
    ourPosition: slimPosition(input.ourPosition),
    nodes: positioned,
    packets: input.kind === 'mapRadar' ? slimPackets(input.packets) : [],
  };
}

export function buildChatSnapshot(input: {
  protocol: SatelliteChatProtocol;
  identityId?: string | null;
  myNodeNum: number;
  ownNodeIds?: readonly number[];
  messages: readonly ChatMessage[];
  channels: readonly { index: number; name: string }[];
  nodes: ReadonlyMap<number, MeshNode>;
  isConnected: boolean;
  isMqttOnly?: boolean;
  connectionType?: ConnectionType | null;
  dmOnlyChat?: boolean;
  channelSendBlockedUntilDump?: boolean;
}): SatelliteChatSnapshot {
  const messages = takeLast(input.messages, SATELLITE_CHAT_MESSAGE_LIMIT).map(slimChatMessage);
  const prefer = new Set<number>();
  for (const message of messages) {
    prefer.add(message.sender_id);
    if (message.to != null) prefer.add(message.to);
  }
  prefer.add(input.myNodeNum);
  const nodes: SatelliteNode[] = [];
  const seen = new Set<number>();
  const push = (node: MeshNode | undefined) => {
    if (!node || seen.has(node.node_id) || nodes.length >= SATELLITE_NODE_LIMIT) return;
    seen.add(node.node_id);
    nodes.push(slimMeshNode(node));
  };
  for (const id of prefer) push(input.nodes.get(id));
  for (const node of input.nodes.values()) {
    if (nodes.length >= SATELLITE_NODE_LIMIT) break;
    push(node);
  }
  return {
    kind: 'chat',
    protocol: input.protocol,
    identityId: input.identityId ?? null,
    myNodeNum: input.myNodeNum,
    ownNodeIds: [...(input.ownNodeIds ?? [])].filter((id) => Number.isInteger(id) && id > 0),
    messages,
    channels: input.channels.slice(0, 64).map((channel) => ({
      index: channel.index,
      name: clip(channel.name, 64),
    })),
    nodes,
    isConnected: input.isConnected,
    isMqttOnly: input.isMqttOnly === true,
    connectionType: connectionType(input.connectionType),
    dmOnlyChat: input.dmOnlyChat === true,
    channelSendBlockedUntilDump: input.channelSendBlockedUntilDump === true,
  };
}

const ROOM_SESSION_ROLES = new Set<SatelliteRoomSessionRole>(['readonly', 'readwrite', 'admin']);

function slimRoomSessions(
  sessions: readonly { nodeId: number; role: string }[] | undefined,
): SatelliteRoomSession[] {
  if (!sessions) return [];
  const out: SatelliteRoomSession[] = [];
  for (const session of sessions) {
    if (!Number.isInteger(session.nodeId) || session.nodeId <= 0) continue;
    if (!ROOM_SESSION_ROLES.has(session.role as SatelliteRoomSessionRole)) continue;
    out.push({ nodeId: session.nodeId, role: session.role as SatelliteRoomSessionRole });
    if (out.length >= 80) break;
  }
  return out;
}

const MESHCORE_ROOM_HW_MODEL = 'Room';

/** Room servers must survive the node cap so the pop-out room list matches the main window. */
export function selectRoomsSnapshotNodes(
  nodes: ReadonlyMap<number, MeshNode>,
  opts: {
    selectedRoomId?: number | null;
    sessions?: readonly { nodeId: number; role: string }[];
  },
): SatelliteNode[] {
  const out: SatelliteNode[] = [];
  const seen = new Set<number>();
  const push = (node: MeshNode | undefined) => {
    if (!node || seen.has(node.node_id) || out.length >= SATELLITE_NODE_LIMIT) return;
    seen.add(node.node_id);
    out.push(slimMeshNode(node));
  };
  if (typeof opts.selectedRoomId === 'number' && Number.isFinite(opts.selectedRoomId)) {
    push(nodes.get(opts.selectedRoomId));
  }
  for (const session of opts.sessions ?? []) {
    if (!Number.isInteger(session.nodeId) || session.nodeId <= 0) continue;
    push(nodes.get(session.nodeId));
  }
  for (const node of nodes.values()) {
    if (node.hw_model === MESHCORE_ROOM_HW_MODEL) push(node);
  }
  for (const node of nodes.values()) {
    if (out.length >= SATELLITE_NODE_LIMIT) break;
    push(node);
  }
  return out;
}

export function buildRoomsSnapshot(input: {
  identityId?: string | null;
  myNodeNum: number;
  isConnected: boolean;
  connectionType?: ConnectionType | null;
  selectedRoomId?: number | null;
  sessions?: readonly { nodeId: number; role: string }[];
  nodes: ReadonlyMap<number, MeshNode>;
  messages: readonly ChatMessage[];
}): SatelliteRoomsSnapshot {
  const roomMessages = input.messages.filter((message) => message.roomServerId != null);
  const messages = takeLast(
    roomMessages.length > 0 ? roomMessages : input.messages,
    SATELLITE_CHAT_MESSAGE_LIMIT,
  ).map(slimChatMessage);
  const nodes = selectRoomsSnapshotNodes(input.nodes, {
    selectedRoomId: input.selectedRoomId,
    sessions: input.sessions,
  });
  return {
    kind: 'rooms',
    identityId: input.identityId ?? null,
    myNodeNum: input.myNodeNum,
    isConnected: input.isConnected,
    connectionType: connectionType(input.connectionType),
    selectedRoomId:
      typeof input.selectedRoomId === 'number' && Number.isFinite(input.selectedRoomId)
        ? input.selectedRoomId
        : null,
    sessions: slimRoomSessions(input.sessions),
    nodes,
    messages,
  };
}

export function buildRrcSnapshot(input: {
  identityId?: string | null;
  hubDestHash: string | null;
  hubName: string | null;
  room: string | null;
  status: string;
  nickname: string | null;
  muted: boolean;
  localIdentityHash?: string | null;
  sidecarRunning?: boolean;
  capabilities?: SatelliteRrcSnapshot['capabilities'];
  limits?: SatelliteRrcSnapshot['limits'];
  hubs?: readonly SatelliteRrcHub[];
  rooms?: readonly SatelliteRrcRoom[];
  listedRooms?: readonly SatelliteRrcListedRoom[];
  sessions?: readonly SatelliteRrcSessionRow[];
  unreadByRoom?: Readonly<Record<string, number>>;
  unreadByHub?: Readonly<Record<string, number>>;
  messages: readonly RrcChatMessage[];
}): SatelliteRrcSnapshot {
  const activeRoomKey = input.room?.trim().toLowerCase() ?? '';
  return {
    kind: 'rrc',
    identityId: input.identityId ?? null,
    hubDestHash: input.hubDestHash,
    hubName: input.hubName ? clip(input.hubName, 128) : null,
    room: input.room ? clip(input.room, 128) : null,
    status: clip(input.status, 32),
    nickname: input.nickname ? clip(input.nickname, 64) : null,
    muted: input.muted,
    localIdentityHash: input.localIdentityHash ? clip(input.localIdentityHash, 128) : null,
    sidecarRunning: input.sidecarRunning === true,
    capabilities: {
      direct_notice: input.capabilities?.direct_notice === true,
      action: input.capabilities?.action === true,
      resource_envelope: input.capabilities?.resource_envelope === true,
    },
    limits: {
      max_nick_bytes: finite(input.limits?.max_nick_bytes) ? input.limits.max_nick_bytes : null,
      max_room_name_bytes: finite(input.limits?.max_room_name_bytes)
        ? input.limits.max_room_name_bytes
        : null,
      max_msg_body_bytes: finite(input.limits?.max_msg_body_bytes)
        ? input.limits.max_msg_body_bytes
        : null,
    },
    hubs: hubsForSatelliteSnapshot(input.hubs ?? [], input.hubDestHash).map((hub) => ({
      destination_hash: clip(hub.destination_hash, 128),
      display_name: hub.display_name ? clip(hub.display_name, 128) : null,
      favorited: hub.favorited,
      source: hub.source ? clip(hub.source, 32) : null,
      hops: finite(hub.hops) ? hub.hops : null,
      announce_stamped: typeof hub.announce_stamped === 'boolean' ? hub.announce_stamped : null,
    })),
    rooms: (input.rooms ?? []).slice(0, SATELLITE_RRC_ROOM_LIMIT).map((room) => {
      const includeMembers = room.name.trim().toLowerCase() === activeRoomKey;
      return {
        name: clip(room.name, 128),
        topic: room.topic ? clip(room.topic, 256) : null,
        member_count: finite(room.member_count) ? room.member_count : 0,
        members: includeMembers
          ? room.members.slice(0, SATELLITE_RRC_MEMBER_LIMIT).map((member) => ({
              identity_hash: clip(member.identity_hash, 128),
              nickname: member.nickname ? clip(member.nickname, 64) : null,
            }))
          : [],
      };
    }),
    listedRooms: (input.listedRooms ?? []).slice(0, SATELLITE_RRC_LISTED_LIMIT).map((room) => ({
      name: clip(room.name, 128),
      topic: room.topic ? clip(room.topic, 256) : null,
    })),
    sessions: (input.sessions ?? []).slice(0, SATELLITE_RRC_HUB_LIMIT).map((session) => ({
      hub: clip(session.hub, 128),
      status: clip(session.status, 32),
      hubName: session.hubName ? clip(session.hubName, 128) : null,
      activeRoom: session.activeRoom ? clip(session.activeRoom, 128) : null,
    })),
    unreadByRoom: { ...(input.unreadByRoom ?? {}) },
    unreadByHub: { ...(input.unreadByHub ?? {}) },
    messages: takeLast(input.messages, SATELLITE_RRC_MESSAGE_LIMIT).map((message) => ({
      id: clip(message.id, 80),
      room: clip(message.room, 128),
      kind: message.kind,
      body: clip(message.body, SATELLITE_TEXT_LIMIT),
      nickname: message.nickname ? clip(message.nickname, 64) : null,
      timestamp: message.timestamp,
      sender_hash: message.sender_hash ?? null,
      react_to: typeof message.react_to === 'string' ? clip(message.react_to, 80) : null,
      react_op: message.react_op === 0 || message.react_op === 1 ? message.react_op : null,
    })),
  };
}

function slimNomadNodes(
  nodes: readonly {
    destination_hash?: string;
    display_name?: string | null;
    favorited?: boolean;
    hops?: number | null;
  }[],
): SatelliteNomadNode[] {
  const byHash = new Map<string, SatelliteNomadNode>();
  for (const node of nodes) {
    if (typeof node.destination_hash !== 'string') continue;
    const hash = clip(node.destination_hash.trim(), 128);
    if (!hash || byHash.has(hash)) continue;
    const name = (node.display_name ?? '').trim();
    byHash.set(hash, {
      hash,
      name: clip(name || hash.slice(0, 16), 128),
      favorited: node.favorited === true,
      hops: finite(node.hops) ? node.hops : null,
    });
  }
  const favorited: SatelliteNomadNode[] = [];
  const rest: SatelliteNomadNode[] = [];
  for (const node of byHash.values()) {
    if (node.favorited) favorited.push(node);
    else rest.push(node);
  }
  return [...favorited, ...rest].slice(0, SATELLITE_NOMAD_NODE_LIMIT);
}

export function buildNomadSnapshot(input: {
  identityId?: string | null;
  hash: string | null;
  path: string;
  content: string | null;
  contentType?: string | null;
  fitWidth: boolean;
  displayName?: string | null;
  hops?: number | null;
  urlBar?: string;
  canGoBack?: boolean;
  canGoForward?: boolean;
  favorited?: boolean;
  identifying?: boolean;
  sidecarRunning?: boolean;
  nodes?: readonly {
    destination_hash?: string;
    display_name?: string | null;
    favorited?: boolean;
    hops?: number | null;
  }[];
}): SatelliteNomadSnapshot {
  return {
    kind: 'nomad',
    identityId: input.identityId ?? null,
    hash: input.hash,
    path: clip(input.path || '/', 512),
    content: input.content == null ? null : input.content.slice(0, SATELLITE_NOMAD_CONTENT_LIMIT),
    contentType: input.contentType ? clip(input.contentType, 128) : null,
    fitWidth: input.fitWidth,
    displayName: input.displayName ? clip(input.displayName, 128) : null,
    hops: finite(input.hops) ? input.hops : null,
    urlBar: clip(input.urlBar ?? '', 512),
    canGoBack: input.canGoBack === true,
    canGoForward: input.canGoForward === true,
    favorited: input.favorited === true,
    identifying: input.identifying === true,
    sidecarRunning: input.sidecarRunning === true,
    nodes: slimNomadNodes(input.nodes ?? []),
  };
}

export function buildReticulumMapSnapshot(input: {
  identityId?: string | null;
  stackConfigured: boolean;
  markers: readonly SatelliteReticulumMarker[];
}): SatelliteReticulumMapSnapshot {
  return {
    kind: 'reticulumMap',
    identityId: input.identityId ?? null,
    stackConfigured: input.stackConfigured,
    markers: input.markers.slice(0, SATELLITE_MARKER_LIMIT).map((marker) => ({
      discoveryHash: clip(marker.discoveryHash, 128),
      name: clip(marker.name, 128),
      interfaceType: clip(marker.interfaceType, 64),
      latitude: marker.latitude,
      longitude: marker.longitude,
      reachable: marker.reachable,
      peerHash: marker.peerHash ? clip(marker.peerHash, 128) : null,
    })),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function readPosition(value: unknown): SatellitePosition | null {
  if (!isRecord(value) || !finite(value.lat) || !finite(value.lon)) return null;
  if (typeof value.source !== 'string' || !GPS_SOURCES.includes(value.source as GpsSource)) {
    return null;
  }
  return { lat: value.lat, lon: value.lon, source: value.source as GpsSource };
}

function readNodes(value: unknown): SatelliteNode[] | null {
  if (!Array.isArray(value)) return null;
  const nodes: SatelliteNode[] = [];
  for (const entry of value) {
    if (!isRecord(entry) || !finite(entry.node_id)) continue;
    nodes.push({
      node_id: entry.node_id,
      long_name: typeof entry.long_name === 'string' ? entry.long_name : '',
      short_name: typeof entry.short_name === 'string' ? entry.short_name : '',
      hw_model: typeof entry.hw_model === 'string' ? entry.hw_model : '',
      snr: finite(entry.snr) ? entry.snr : 0,
      battery: finite(entry.battery) ? entry.battery : 0,
      last_heard: finite(entry.last_heard) ? entry.last_heard : 0,
      latitude: finite(entry.latitude) ? entry.latitude : null,
      longitude: finite(entry.longitude) ? entry.longitude : null,
      rssi: finite(entry.rssi) ? entry.rssi : undefined,
      role: finite(entry.role) ? entry.role : undefined,
      hops_away: finite(entry.hops_away) ? entry.hops_away : undefined,
      favorited: entry.favorited === true,
    });
    if (nodes.length >= SATELLITE_NODE_LIMIT) break;
  }
  return nodes;
}

export function readMapSnapshot(
  value: unknown,
  kind: 'mapOverview' | 'mapRadar',
): SatelliteMapSnapshot | null {
  if (!isRecord(value) || value.kind !== kind) return null;
  const protocol = value.protocol;
  if (protocol !== 'meshtastic' && protocol !== 'meshcore' && protocol !== 'meshcom') return null;
  if (!finite(value.myNodeNum)) return null;
  const nodes = readNodes(value.nodes);
  if (!nodes) return null;
  return {
    kind,
    protocol,
    identityId: typeof value.identityId === 'string' ? value.identityId : null,
    myNodeNum: value.myNodeNum,
    ourPosition: readPosition(value.ourPosition),
    nodes,
    packets: Array.isArray(value.packets) ? slimPackets(value.packets) : [],
  };
}

export function readChatSnapshot(value: unknown): SatelliteChatSnapshot | null {
  if (!isRecord(value) || value.kind !== 'chat' || !Array.isArray(value.messages)) return null;
  const protocol = value.protocol;
  if (
    protocol !== 'meshtastic' &&
    protocol !== 'meshcore' &&
    protocol !== 'reticulum' &&
    protocol !== 'meshcom'
  ) {
    return null;
  }
  if (!finite(value.myNodeNum)) return null;
  const nodes = readNodes(value.nodes);
  if (!nodes) return null;
  const messages = readChatMessages(value.messages);
  const channels = Array.isArray(value.channels)
    ? value.channels.filter(
        (channel): channel is { index: number; name: string } =>
          isRecord(channel) && finite(channel.index) && typeof channel.name === 'string',
      )
    : [];
  return {
    kind: 'chat',
    protocol,
    identityId: typeof value.identityId === 'string' ? value.identityId : null,
    myNodeNum: value.myNodeNum,
    ownNodeIds: Array.isArray(value.ownNodeIds)
      ? value.ownNodeIds.filter((id): id is number => typeof id === 'number' && id > 0)
      : [],
    messages,
    channels,
    nodes,
    isConnected: value.isConnected === true,
    isMqttOnly: value.isMqttOnly === true,
    connectionType: connectionType(
      typeof value.connectionType === 'string' ? (value.connectionType as ConnectionType) : null,
    ),
    dmOnlyChat: value.dmOnlyChat === true,
    channelSendBlockedUntilDump: value.channelSendBlockedUntilDump === true,
  };
}

export function readRoomsSnapshot(value: unknown): SatelliteRoomsSnapshot | null {
  if (!isRecord(value) || value.kind !== 'rooms' || !finite(value.myNodeNum)) return null;
  const nodes = readNodes(value.nodes);
  if (!nodes || !Array.isArray(value.messages)) return null;
  return {
    kind: 'rooms',
    identityId: typeof value.identityId === 'string' ? value.identityId : null,
    myNodeNum: value.myNodeNum,
    isConnected: value.isConnected === true,
    connectionType: connectionType(
      typeof value.connectionType === 'string' ? (value.connectionType as ConnectionType) : null,
    ),
    selectedRoomId: finite(value.selectedRoomId) ? value.selectedRoomId : null,
    sessions: slimRoomSessions(
      Array.isArray(value.sessions)
        ? value.sessions.filter(
            (entry): entry is { nodeId: number; role: string } =>
              isRecord(entry) && finite(entry.nodeId) && typeof entry.role === 'string',
          )
        : [],
    ),
    nodes,
    messages: readChatMessages(value.messages),
  };
}

function readRrcMembers(value: unknown): SatelliteRrcMember[] {
  if (!Array.isArray(value)) return [];
  const members: SatelliteRrcMember[] = [];
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry.identity_hash !== 'string') continue;
    members.push({
      identity_hash: entry.identity_hash,
      nickname: typeof entry.nickname === 'string' ? entry.nickname : null,
    });
    if (members.length >= SATELLITE_RRC_MEMBER_LIMIT) break;
  }
  return members;
}

function readCountMap(value: unknown): Record<string, number> {
  if (!isRecord(value)) return {};
  const out: Record<string, number> = {};
  for (const [key, count] of Object.entries(value)) {
    if (typeof key !== 'string' || !finite(count)) continue;
    out[key.slice(0, 128)] = count;
  }
  return out;
}

export function readRrcSnapshot(value: unknown): SatelliteRrcSnapshot | null {
  if (!isRecord(value) || value.kind !== 'rrc' || !Array.isArray(value.messages)) return null;
  const messages: SatelliteRrcMessage[] = [];
  for (const entry of value.messages) {
    if (!isRecord(entry) || typeof entry.id !== 'string' || typeof entry.body !== 'string')
      continue;
    messages.push({
      id: entry.id,
      room: typeof entry.room === 'string' ? entry.room : '',
      kind:
        entry.kind === 'notice' ||
        entry.kind === 'action' ||
        entry.kind === 'error' ||
        entry.kind === 'system'
          ? entry.kind
          : 'msg',
      body: entry.body,
      nickname: typeof entry.nickname === 'string' ? entry.nickname : null,
      timestamp: finite(entry.timestamp) ? entry.timestamp : 0,
      sender_hash: typeof entry.sender_hash === 'string' ? entry.sender_hash : null,
      react_to: typeof entry.react_to === 'string' ? entry.react_to : null,
      react_op: entry.react_op === 0 || entry.react_op === 1 ? entry.react_op : null,
    });
  }
  const hubs: SatelliteRrcHub[] = [];
  if (Array.isArray(value.hubs)) {
    for (const entry of value.hubs) {
      if (!isRecord(entry) || typeof entry.destination_hash !== 'string') continue;
      hubs.push({
        destination_hash: entry.destination_hash,
        display_name: typeof entry.display_name === 'string' ? entry.display_name : null,
        favorited: entry.favorited === true,
        source: typeof entry.source === 'string' ? entry.source : null,
        hops: finite(entry.hops) ? entry.hops : null,
        announce_stamped:
          typeof entry.announce_stamped === 'boolean' ? entry.announce_stamped : null,
      });
      if (hubs.length >= SATELLITE_RRC_HUB_LIMIT) break;
    }
  }
  const rooms: SatelliteRrcRoom[] = [];
  if (Array.isArray(value.rooms)) {
    for (const entry of value.rooms) {
      if (!isRecord(entry) || typeof entry.name !== 'string') continue;
      rooms.push({
        name: entry.name,
        topic: typeof entry.topic === 'string' ? entry.topic : null,
        member_count: finite(entry.member_count) ? entry.member_count : 0,
        members: readRrcMembers(entry.members),
      });
      if (rooms.length >= SATELLITE_RRC_ROOM_LIMIT) break;
    }
  }
  const listedRooms: SatelliteRrcListedRoom[] = [];
  if (Array.isArray(value.listedRooms)) {
    for (const entry of value.listedRooms) {
      if (!isRecord(entry) || typeof entry.name !== 'string') continue;
      listedRooms.push({
        name: entry.name,
        topic: typeof entry.topic === 'string' ? entry.topic : null,
      });
      if (listedRooms.length >= SATELLITE_RRC_LISTED_LIMIT) break;
    }
  }
  const sessions: SatelliteRrcSessionRow[] = [];
  if (Array.isArray(value.sessions)) {
    for (const entry of value.sessions) {
      if (!isRecord(entry) || typeof entry.hub !== 'string') continue;
      sessions.push({
        hub: entry.hub,
        status: typeof entry.status === 'string' ? entry.status : 'disconnected',
        hubName: typeof entry.hubName === 'string' ? entry.hubName : null,
        activeRoom: typeof entry.activeRoom === 'string' ? entry.activeRoom : null,
      });
      if (sessions.length >= SATELLITE_RRC_HUB_LIMIT) break;
    }
  }
  const capabilities = isRecord(value.capabilities) ? value.capabilities : {};
  const limits = isRecord(value.limits) ? value.limits : {};
  return {
    kind: 'rrc',
    identityId: typeof value.identityId === 'string' ? value.identityId : null,
    hubDestHash: typeof value.hubDestHash === 'string' ? value.hubDestHash : null,
    hubName: typeof value.hubName === 'string' ? value.hubName : null,
    room: typeof value.room === 'string' ? value.room : null,
    status: typeof value.status === 'string' ? value.status : '',
    nickname: typeof value.nickname === 'string' ? value.nickname : null,
    muted: value.muted === true,
    localIdentityHash: typeof value.localIdentityHash === 'string' ? value.localIdentityHash : null,
    sidecarRunning: value.sidecarRunning === true,
    capabilities: {
      direct_notice: capabilities.direct_notice === true,
      action: capabilities.action === true,
      resource_envelope: capabilities.resource_envelope === true,
    },
    limits: {
      max_nick_bytes: finite(limits.max_nick_bytes) ? limits.max_nick_bytes : null,
      max_room_name_bytes: finite(limits.max_room_name_bytes) ? limits.max_room_name_bytes : null,
      max_msg_body_bytes: finite(limits.max_msg_body_bytes) ? limits.max_msg_body_bytes : null,
    },
    hubs,
    rooms,
    listedRooms,
    sessions,
    unreadByRoom: readCountMap(value.unreadByRoom),
    unreadByHub: readCountMap(value.unreadByHub),
    messages,
  };
}

export function readNomadSnapshot(value: unknown): SatelliteNomadSnapshot | null {
  if (!isRecord(value) || value.kind !== 'nomad') return null;
  return {
    kind: 'nomad',
    identityId: typeof value.identityId === 'string' ? value.identityId : null,
    hash: typeof value.hash === 'string' ? value.hash : null,
    path: typeof value.path === 'string' ? value.path : '/',
    content: typeof value.content === 'string' ? value.content : null,
    contentType: typeof value.contentType === 'string' ? value.contentType : null,
    fitWidth: value.fitWidth !== false,
    displayName: typeof value.displayName === 'string' ? value.displayName : null,
    hops: finite(value.hops) ? value.hops : null,
    urlBar: typeof value.urlBar === 'string' ? value.urlBar : '',
    canGoBack: value.canGoBack === true,
    canGoForward: value.canGoForward === true,
    favorited: value.favorited === true,
    identifying: value.identifying === true,
    sidecarRunning: value.sidecarRunning === true,
    nodes: readNomadNodes(value.nodes),
  };
}

function readNomadNodes(value: unknown): SatelliteNomadNode[] {
  if (!Array.isArray(value)) return [];
  const nodes: SatelliteNomadNode[] = [];
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry.hash !== 'string' || !entry.hash.trim()) continue;
    const hash = entry.hash.trim().slice(0, 128);
    nodes.push({
      hash,
      name:
        typeof entry.name === 'string' && entry.name.trim()
          ? entry.name.trim().slice(0, 128)
          : hash.slice(0, 16),
      favorited: entry.favorited === true,
      hops: finite(entry.hops) ? entry.hops : null,
    });
    if (nodes.length >= SATELLITE_NOMAD_NODE_LIMIT) break;
  }
  return nodes;
}

export function readReticulumMapSnapshot(value: unknown): SatelliteReticulumMapSnapshot | null {
  if (!isRecord(value) || value.kind !== 'reticulumMap' || !Array.isArray(value.markers)) {
    return null;
  }
  const markers: SatelliteReticulumMarker[] = [];
  for (const entry of value.markers) {
    if (!isRecord(entry) || !finite(entry.latitude) || !finite(entry.longitude)) continue;
    if (typeof entry.discoveryHash !== 'string') continue;
    markers.push({
      discoveryHash: entry.discoveryHash,
      name: typeof entry.name === 'string' ? entry.name : entry.discoveryHash,
      interfaceType: typeof entry.interfaceType === 'string' ? entry.interfaceType : '',
      latitude: entry.latitude,
      longitude: entry.longitude,
      reachable: entry.reachable === true,
      peerHash: typeof entry.peerHash === 'string' ? entry.peerHash : null,
    });
    if (markers.length >= SATELLITE_MARKER_LIMIT) break;
  }
  return {
    kind: 'reticulumMap',
    identityId: typeof value.identityId === 'string' ? value.identityId : null,
    stackConfigured: value.stackConfigured === true,
    markers,
  };
}
