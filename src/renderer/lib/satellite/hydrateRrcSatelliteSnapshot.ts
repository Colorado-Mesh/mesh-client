import { rrcRoomMatchKey } from '@/renderer/lib/rrcRoomName';
import type { SatelliteRrcSnapshot } from '@/renderer/lib/satellite/satelliteSnapshots';
import { useRrcHubStore } from '@/renderer/stores/rrcHubStore';
import { useRrcSessionStore } from '@/renderer/stores/rrcSessionStore';
import type {
  RrcChatMessage,
  RrcHubInfo,
  RrcHubSource,
  RrcListedRoom,
  RrcRoomInfo,
  RrcSessionStatus,
} from '@/shared/rrc-types';

const SESSION_STATUSES: readonly RrcSessionStatus[] = [
  'disconnected',
  'connecting',
  'awaiting_welcome',
  'active',
  'reconnecting',
];

function asStatus(value: string): RrcSessionStatus {
  return SESSION_STATUSES.includes(value as RrcSessionStatus)
    ? (value as RrcSessionStatus)
    : 'disconnected';
}

function asHubSource(value: string | null): RrcHubSource | undefined {
  return value === 'recommended' || value === 'discovered' || value === 'manual'
    ? value
    : undefined;
}

function roomStorageKey(room: string): string {
  return rrcRoomMatchKey(room) || room.trim().toLowerCase();
}

function msgKey(hub: string, room: string): string {
  return `${hub}::${roomStorageKey(room)}`;
}

/**
 * Mirror main-window RRC state into the satellite renderer stores so the full
 * RrcPanel (hubs, rooms, members, transcript) can paint. Does not persist.
 */
export function hydrateRrcSatelliteSnapshot(data: SatelliteRrcSnapshot): void {
  const hubs = new Map<string, RrcHubInfo>();
  for (const hub of data.hubs) {
    const hash = hub.destination_hash.trim().toLowerCase();
    if (!hash) continue;
    hubs.set(hash, {
      destination_hash: hash,
      display_name: hub.display_name,
      favorited: hub.favorited,
      hops: hub.hops,
      source: asHubSource(hub.source),
      announce_stamped: hub.announce_stamped,
    });
  }
  useRrcHubStore.setState({ hubs, lastRefreshAt: Date.now() });

  const focused = data.hubDestHash?.trim().toLowerCase() || null;
  const rooms = new Map<string, RrcRoomInfo>();
  for (const room of data.rooms) {
    const name = room.name.trim();
    if (!name) continue;
    rooms.set(name, {
      name,
      topic: room.topic,
      member_count: room.member_count,
      members: room.members.map((member) => ({
        identity_hash: member.identity_hash,
        nickname: member.nickname,
      })),
    });
  }
  const listedRooms: RrcListedRoom[] = data.listedRooms.map((room) => ({
    name: room.name,
    topic: room.topic ?? undefined,
  }));
  const unreadByRoom = new Map<string, number>();
  for (const [room, count] of Object.entries(data.unreadByRoom)) {
    unreadByRoom.set(room, count);
  }
  const unreadByHub = new Map<string, number>();
  for (const [hub, count] of Object.entries(data.unreadByHub)) {
    unreadByHub.set(hub.toLowerCase(), count);
  }

  const sessionsByHub = new Map(useRrcSessionStore.getState().sessionsByHub);
  for (const row of data.sessions) {
    const hub = row.hub.trim().toLowerCase();
    if (!hub) continue;
    const prev = sessionsByHub.get(hub);
    sessionsByHub.set(hub, {
      generation: prev?.generation ?? 1,
      status: asStatus(row.status),
      hubName: row.hubName,
      capabilities: hub === focused ? data.capabilities : (prev?.capabilities ?? {}),
      limits: hub === focused ? data.limits : (prev?.limits ?? {}),
      rooms: hub === focused ? rooms : (prev?.rooms ?? new Map<string, RrcRoomInfo>()),
      listedRooms: hub === focused ? listedRooms : (prev?.listedRooms ?? []),
      listedRoomsDirectoryOpen: prev?.listedRoomsDirectoryOpen ?? false,
      activeRoom: hub === focused ? data.room : row.activeRoom,
      lastError: hub === focused ? null : (prev?.lastError ?? null),
      moderationBanner: prev?.moderationBanner ?? null,
      unreadByRoom:
        hub === focused ? unreadByRoom : (prev?.unreadByRoom ?? new Map<string, number>()),
      unreadStartedAtByRoom: prev?.unreadStartedAtByRoom ?? new Map<string, number>(),
      partIntentRooms: prev?.partIntentRooms ?? new Set<string>(),
      disconnectIntent: prev?.disconnectIntent ?? false,
      whoRequestedRooms: prev?.whoRequestedRooms ?? new Set<string>(),
      whoTranscriptShownRooms: prev?.whoTranscriptShownRooms ?? new Set<string>(),
      whoTranscriptForceRooms: prev?.whoTranscriptForceRooms ?? new Set<string>(),
      whoReplyPendingRooms: prev?.whoReplyPendingRooms ?? new Set<string>(),
    });
  }

  if (focused && !sessionsByHub.has(focused) && data.status) {
    sessionsByHub.set(focused, {
      generation: 1,
      status: asStatus(data.status),
      hubName: data.hubName,
      capabilities: data.capabilities,
      limits: data.limits,
      rooms,
      listedRooms,
      listedRoomsDirectoryOpen: false,
      activeRoom: data.room,
      lastError: null,
      moderationBanner: null,
      unreadByRoom,
      unreadStartedAtByRoom: new Map<string, number>(),
      partIntentRooms: new Set<string>(),
      disconnectIntent: false,
      whoRequestedRooms: new Set<string>(),
      whoTranscriptShownRooms: new Set<string>(),
      whoTranscriptForceRooms: new Set<string>(),
      whoReplyPendingRooms: new Set<string>(),
    });
  }

  const messages = new Map(useRrcSessionStore.getState().messages);
  if (focused && data.room) {
    const list: RrcChatMessage[] = data.messages.map((message) => ({
      id: message.id,
      room: message.room || data.room || '',
      kind: message.kind,
      body: message.body,
      nickname: message.nickname,
      timestamp: message.timestamp,
      sender_hash: message.sender_hash,
      react_to: message.react_to ?? undefined,
      react_op: message.react_op === 0 || message.react_op === 1 ? message.react_op : undefined,
    }));
    messages.set(msgKey(focused, data.room), list);
  }

  const focusedSession = focused ? sessionsByHub.get(focused) : undefined;
  useRrcSessionStore.setState({
    sessionsByHub,
    messages,
    focusedHubHash: focused,
    nickname: data.nickname ?? useRrcSessionStore.getState().nickname,
    localIdentityHash: data.localIdentityHash,
    unreadByHub,
    rrcPanelFocused: true,
    hubDestHash: focused,
    status: focusedSession?.status ?? 'disconnected',
    hubName: focusedSession?.hubName ?? null,
    capabilities: focusedSession?.capabilities ?? {},
    limits: focusedSession?.limits ?? {},
    rooms: focusedSession?.rooms ?? new Map(),
    listedRooms: focusedSession?.listedRooms ?? [],
    activeRoom: focusedSession?.activeRoom ?? null,
    lastError: focusedSession?.lastError ?? null,
    moderationBanner: focusedSession?.moderationBanner ?? null,
    unreadByRoom: focusedSession?.unreadByRoom ?? new Map(),
    partIntentRooms: focusedSession?.partIntentRooms ?? new Set(),
    disconnectIntent: focusedSession?.disconnectIntent ?? false,
  });
}
