import { create } from 'zustand';

import { isAppWindowInactive } from '@/renderer/lib/appWindowActivity';
import {
  compareChatReceiveOrder,
  earliestChatReceivedAt,
  nextChatReceivedAt,
} from '@/renderer/lib/chatReceiveOrder';
import {
  clearRrcActiveRoom,
  loadRrcActiveRoom,
  saveRrcActiveRoom,
} from '@/renderer/lib/rrcActiveRoom';
import {
  isRrcWhisperPeerHash,
  parseRrcDmRoomKey,
  type RrcDmPeer,
  rrcDmRoomKey,
} from '@/renderer/lib/rrcDmRoom';
import { shouldShowRrcWhoTranscript } from '@/renderer/lib/rrcMessageDisplay';
import { persistRrcMessage } from '@/renderer/lib/rrcMessagePersist';
import {
  clearHydratedRrcHubNicks,
  unmarkHydratedRrcHubNicks,
} from '@/renderer/lib/rrcNickHydration';
import { isCacheableRrcIdentityHash, persistRrcNick } from '@/renderer/lib/rrcNickPersist';
import { removeRrcOpenDm, upsertRrcOpenDm } from '@/renderer/lib/rrcOpenDms';
import {
  mergeRrcReadWatermark,
  openingRrcReadWatermark,
  snapshotRrcReadWatermark,
} from '@/renderer/lib/rrcReadWatermark';
import {
  clearHydratedRrcRoomKeysForHub,
  unmarkHydratedRrcRoomKey,
} from '@/renderer/lib/rrcRoomHistoryHydration';
import {
  coalesceRrcMemberRoster,
  dedupeRrcMembers,
  rrcIdentityHashesMatch,
} from '@/renderer/lib/rrcRoomMembers';
import { RRC_HUB_STREAM_ROOM, rrcRoomMatchKey, rrcRoomsMatch } from '@/renderer/lib/rrcRoomName';
import {
  MAX_RRC_HUB_GENERATION_CEILINGS,
  MAX_RRC_MEMBERS_PER_ROOM,
  MAX_RRC_MESSAGE_ROOMS_PER_HUB,
  MAX_RRC_NICK_HUBS,
  MAX_RRC_ROOMS_PER_HUB,
  RRC_ROOM_HISTORY_LOAD_COUNT,
  setWithMaxSize,
  trimMapToMaxSizeKeeping,
} from '@/renderer/lib/sessionMemoryCaps';
import type {
  RrcChatMessage,
  RrcHubCapabilities,
  RrcHubLimits,
  RrcListedRoom,
  RrcRoomInfo,
  RrcRoomMember,
  RrcSessionStatus,
} from '@/shared/rrc-types';

const MAX_MESSAGES_PER_ROOM = RRC_ROOM_HISTORY_LOAD_COUNT;
const MAX_ROOMS_PER_HUB = MAX_RRC_ROOMS_PER_HUB;
const MAX_MEMBERS_PER_ROOM = MAX_RRC_MEMBERS_PER_ROOM;
/** Cache enough names for a large hub without unbounded renderer growth. */
const MAX_NICKS_PER_HUB = 2000;

export { RRC_HUB_STREAM_ROOM };

/** Soft cap on simultaneous connected hub sessions — mirrors sidecar `MAX_HUB_SESSIONS`. */
export const MAX_RRC_HUB_SESSIONS = 8;

function normRoom(room: string): string {
  return room.trim().toLowerCase();
}

function normHub(hub: string | null | undefined): string | null {
  if (!hub) return null;
  const h = hub.trim().toLowerCase();
  return h || null;
}

/** Evict oldest room entries when a hub exceeds the soft room cap. */
function trimRoomMap(rooms: Map<string, RrcRoomInfo>): Map<string, RrcRoomInfo> {
  if (rooms.size <= MAX_ROOMS_PER_HUB) return rooms;
  const next = new Map(rooms);
  const overflow = next.size - MAX_ROOMS_PER_HUB;
  let dropped = 0;
  for (const key of next.keys()) {
    if (dropped >= overflow) break;
    if (key.startsWith('[') || key.startsWith('@')) continue; // keep synthetic streams / DMs
    next.delete(key);
    dropped += 1;
  }
  return next;
}

/**
 * Soft storage key for messages/unread so `#lobby` and `lobby` share one bucket.
 * Synthetic rooms keep their exact spelling.
 */
function roomStorageKey(room: string): string {
  return rrcRoomMatchKey(room) || normRoom(room);
}

function msgKey(hub: string, room: string): string {
  return `${hub}::${roomStorageKey(room)}`;
}

/**
 * Coalesce `#name` / `name` onto one map entry.
 * Keep the first already-joined key so PART uses the same spelling as JOIN.
 */
function coalesceRoomAliases(
  rooms: Map<string, RrcRoomInfo>,
  incomingRoom: string,
): { key: string; existing: RrcRoomInfo | undefined; rooms: Map<string, RrcRoomInfo> } {
  const incomingKey = normRoom(incomingRoom);
  const existingKeys = [...rooms.keys()].filter((k) => rrcRoomsMatch(k, incomingKey));
  const key = existingKeys[0] ?? incomingKey;
  const aliases = [...existingKeys];
  if (!aliases.includes(incomingKey)) aliases.push(incomingKey);
  let existing: RrcRoomInfo | undefined;
  const next = new Map(rooms);
  for (const alias of aliases) {
    const info = next.get(alias);
    if (!info) continue;
    if (!existing) {
      existing = info;
    } else {
      const union = dedupeRrcMembers([...(existing.members ?? []), ...(info.members ?? [])]);
      existing = {
        name: existing.name ?? info.name,
        members: union,
        member_count: union.length,
        topic: existing.topic ?? info.topic ?? null,
      };
    }
    if (alias !== key) next.delete(alias);
  }
  return { key, existing, rooms: next };
}

/**
 * Survives clearHubSession so a clear+reconnect cannot reuse a pre-await generation
 * and let a stale getStatus() wipe the new session.
 */
const hubGenerationCeiling = new Map<string, number>();

/** Next monotonic generation for `hub` (also advances the clear/recreate ceiling). */
function nextRrcHubGeneration(hub: string, existingGeneration = 0): number {
  const ceiling = hubGenerationCeiling.get(hub) ?? 0;
  const next = Math.max(existingGeneration, ceiling) + 1;
  setWithMaxSize(hubGenerationCeiling, hub, next, MAX_RRC_HUB_GENERATION_CEILINGS);
  return next;
}

/** Keep only the newest room transcripts per hub so PART/clear misses cannot grow the map forever. */
function trimRoomMessageBuckets(
  messages: Map<string, RrcChatMessage[]>,
  hub: string,
  keepKeys: Iterable<string>,
): Map<string, RrcChatMessage[]> {
  const keep = new Set(keepKeys);
  const prefix = `${hub}::`;
  const hubKeys = [...messages.keys()].filter((key) => key.startsWith(prefix));
  if (hubKeys.length <= MAX_RRC_MESSAGE_ROOMS_PER_HUB) return messages;
  const next = new Map(messages);
  let overflow = hubKeys.length - MAX_RRC_MESSAGE_ROOMS_PER_HUB;
  for (const key of hubKeys) {
    if (overflow <= 0) break;
    if (keep.has(key)) continue;
    next.delete(key);
    unmarkHydratedRrcRoomKey(key);
    overflow -= 1;
  }
  return next;
}

/** Keep only the newest cached nicklists per hub. */
function trimNickHubs(
  nicksByHub: Map<string, RrcCachedNick[]>,
  keepHub: string,
): Map<string, RrcCachedNick[]> {
  const trimmed = trimMapToMaxSizeKeeping(nicksByHub, MAX_RRC_NICK_HUBS, [keepHub]);
  if (trimmed !== nicksByHub) {
    for (const hub of nicksByHub.keys()) {
      if (!trimmed.has(hub)) unmarkHydratedRrcHubNicks(hub);
    }
  }
  return trimmed;
}

/** Buckets that must survive cap eviction: the inserted/hydrated room and the displayed room. */
function messageKeepKeysForHub(
  hub: string,
  key: string,
  activeRoom: string | null | undefined,
): string[] {
  const keep = [key];
  if (activeRoom) {
    const activeKey = msgKey(hub, roomStorageKey(activeRoom));
    if (activeKey !== key) keep.push(activeKey);
  }
  return keep;
}

/** Test/helper: reset clear/recreate generation ceilings. */
function resetRrcHubGenerationCeilings(): void {
  hubGenerationCeiling.clear();
}

/** Per-hub RRC session state, keyed by lowercase hub destination hash in `sessionsByHub`. */
export interface RrcHubSessionState {
  status: RrcSessionStatus;
  /**
   * Monotonic per-hub counter bumped on status apply / clear. Async status reconcile
   * captures this before getStatus() and skips hubs that advanced while awaiting.
   */
  generation: number;
  hubName: string | null;
  capabilities: RrcHubCapabilities;
  /** WELCOME hub operational limits (bytes / rates). */
  limits: RrcHubLimits;
  rooms: Map<string, RrcRoomInfo>;
  listedRooms: RrcListedRoom[];
  /**
   * True after a Ratspeak chunked `/list` header NOTICE until replace/end
   * or a non-list notice closes the directory stream.
   */
  listedRoomsDirectoryOpen: boolean;
  activeRoom: string | null;
  lastError: string | null;
  /** Sticky moderation / remote-takedown banner. */
  moderationBanner: string | null;
  unreadByRoom: Map<string, number>;
  /** Timestamp of the first alert-eligible arrival in each unread run. */
  unreadStartedAtByRoom: Map<string, number>;
  /** True while a local PART is in flight (voluntary leave). */
  partIntentRooms: Set<string>;
  /** True when user requested disconnect (not hub drop). */
  disconnectIntent: boolean;
  /** Soft room keys we already auto-requested `/who` for (survives panel remount). */
  whoRequestedRooms: Set<string>;
  /** Soft room keys that already showed one `/who` NOTICE in the transcript. */
  whoTranscriptShownRooms: Set<string>;
  /** Soft room keys whose next `/who` NOTICE should appear (Refresh / composer). */
  whoTranscriptForceRooms: Set<string>;
  /**
   * Soft room keys waiting for a `/who` NOTICE after send (auto or forced).
   * Cleared on reply arrival or when the drop-detection watchdog fires.
   */
  whoReplyPendingRooms: Set<string>;
}

function emptyHubSession(): RrcHubSessionState {
  return {
    status: 'disconnected',
    generation: 0,
    hubName: null,
    capabilities: {},
    limits: {},
    rooms: new Map(),
    listedRooms: [],
    listedRoomsDirectoryOpen: false,
    activeRoom: null,
    lastError: null,
    moderationBanner: null,
    unreadByRoom: new Map(),
    unreadStartedAtByRoom: new Map(),
    partIntentRooms: new Set(),
    disconnectIntent: false,
    whoRequestedRooms: new Set(),
    whoTranscriptShownRooms: new Set(),
    whoTranscriptForceRooms: new Set(),
    whoReplyPendingRooms: new Set(),
  };
}

function dropMatchingWhoKeys(set: Set<string>, room: string): Set<string> {
  const next = new Set(set);
  for (const k of next) {
    if (rrcRoomsMatch(k, room)) next.delete(k);
  }
  return next;
}

/** Mirror the focused hub's per-hub fields onto the store's top-level compat fields. */
function mirrorFromSession(
  hub: string | null,
  session: RrcHubSessionState,
): Pick<
  RrcSessionStoreState,
  | 'hubDestHash'
  | 'status'
  | 'hubName'
  | 'capabilities'
  | 'limits'
  | 'rooms'
  | 'listedRooms'
  | 'activeRoom'
  | 'lastError'
  | 'moderationBanner'
  | 'unreadByRoom'
  | 'partIntentRooms'
  | 'disconnectIntent'
> {
  return {
    hubDestHash: hub,
    status: session.status,
    hubName: session.hubName,
    capabilities: session.capabilities,
    limits: session.limits,
    rooms: session.rooms,
    listedRooms: session.listedRooms,
    activeRoom: session.activeRoom,
    lastError: session.lastError,
    moderationBanner: session.moderationBanner,
    unreadByRoom: session.unreadByRoom,
    partIntentRooms: session.partIntentRooms,
    disconnectIntent: session.disconnectIntent,
  };
}

/**
 * Apply `updater` to the resolved hub's session (explicit `hubHash`, else the focused hub) and
 * refresh the top-level mirror fields when that hub is the focused one. No-ops when neither an
 * explicit hub nor a focused hub is available.
 */
function mutateHubSession(
  s: RrcSessionStoreState,
  hubHash: string | undefined,
  updater: (session: RrcHubSessionState) => RrcHubSessionState,
): Partial<RrcSessionStoreState> {
  const hub = hubHash !== undefined ? normHub(hubHash) : s.focusedHubHash;
  if (!hub) return {};
  const existing = s.sessionsByHub.get(hub) ?? emptyHubSession();
  const nextSession = updater(existing);
  const sessionsByHub = new Map(s.sessionsByHub);
  sessionsByHub.set(hub, nextSession);
  const mirror = hub === s.focusedHubHash ? mirrorFromSession(hub, nextSession) : {};
  const changedRoom = hub === s.focusedHubHash && nextSession.activeRoom !== existing.activeRoom;
  let boundary = s.rrcReadBoundary;
  if (changedRoom && nextSession.activeRoom) {
    const room = nextSession.activeRoom;
    snapshotRrcReadWatermark(
      hub,
      room,
      nextSession.unreadByRoom.get(roomStorageKey(room)),
      s.messages.get(msgKey(hub, room)) ?? [],
      nextSession.unreadStartedAtByRoom.get(roomStorageKey(room)),
    );
    boundary = openingRrcReadWatermark(hub, room);
  }
  return {
    sessionsByHub,
    ...mirror,
    ...(changedRoom
      ? { rrcReadingLatest: false, rrcReadBoundary: nextSession.activeRoom ? boundary : null }
      : {}),
  };
}

/**
 * Tear down one hub's session: stash its live unread onto `unreadByHub`, drop its rooms/messages,
 * and — when it was focused — refocus another connected hub (or `null`) and refresh mirrors.
 * Shared by `applyStatus('disconnected', hub)` and `clearHubSession(hub)`.
 */
function removeHubSession(s: RrcSessionStoreState, hub: string): Partial<RrcSessionStoreState> {
  clearHydratedRrcRoomKeysForHub(hub);
  const session = s.sessionsByHub.get(hub);
  // Advance ceiling so an in-flight reconcile that captured the old generation cannot
  // mistreat a clear+reconnect as still "current".
  nextRrcHubGeneration(hub, session?.generation ?? 0);
  const sessionsByHub = new Map(s.sessionsByHub);
  sessionsByHub.delete(hub);

  const unreadByHub = new Map(s.unreadByHub);
  if (session) {
    let roomTotal = 0;
    for (const v of session.unreadByRoom.values()) roomTotal += v;
    if (roomTotal > 0) {
      unreadByHub.set(hub, Math.max(unreadByHub.get(hub) ?? 0, roomTotal));
    }
  }

  const messages = new Map(s.messages);
  const prefix = `${hub}::`;
  for (const key of [...messages.keys()]) {
    if (key.startsWith(prefix)) messages.delete(key);
  }

  if (s.focusedHubHash !== hub) {
    return { sessionsByHub, unreadByHub, messages };
  }
  const nextFocused = [...sessionsByHub.keys()][0] ?? null;
  const nextSession = nextFocused
    ? (sessionsByHub.get(nextFocused) ?? emptyHubSession())
    : emptyHubSession();
  if (nextFocused && nextSession.activeRoom)
    snapshotRrcReadWatermark(
      nextFocused,
      nextSession.activeRoom,
      nextSession.unreadByRoom.get(roomStorageKey(nextSession.activeRoom)),
      messages.get(msgKey(nextFocused, nextSession.activeRoom)) ?? [],
      nextSession.unreadStartedAtByRoom.get(roomStorageKey(nextSession.activeRoom)),
    );
  return {
    sessionsByHub,
    unreadByHub,
    messages,
    focusedHubHash: nextFocused,
    rrcReadingLatest: false,
    rrcReadBoundary:
      nextFocused && nextSession.activeRoom
        ? openingRrcReadWatermark(nextFocused, nextSession.activeRoom)
        : null,
    ...mirrorFromSession(nextFocused, nextSession),
  };
}

export interface RrcCachedNick {
  hash: string;
  nickname: string;
}

const EMPTY_HUB_NICKS: RrcCachedNick[] = [];

/**
 * Nicks known for the focused hub (SQLite cache + this session's sightings).
 * Names hash-only roster rows that `/who` never described.
 */
export function selectRrcFocusedHubNicks(s: RrcSessionStoreState): RrcCachedNick[] {
  const hub = s.focusedHubHash;
  if (!hub) return EMPTY_HUB_NICKS;
  return s.nicksByHub.get(hub) ?? EMPTY_HUB_NICKS;
}

/** Cache any nick a roster snapshot (`/who`, JOINED advisory) revealed. */
function learnNicksFromMembers(
  get: () => RrcSessionStoreState,
  hubHash: string | undefined,
  members: readonly RrcRoomMember[],
): void {
  const nicks: RrcCachedNick[] = [];
  for (const m of members) {
    const nickname = m.nickname?.trim();
    if (nickname) nicks.push({ hash: m.identity_hash, nickname });
  }
  if (nicks.length === 0) return;
  get().learnHubNicks(hubHash ?? get().focusedHubHash, nicks);
}

export interface RrcSessionStoreState {
  /** All tracked hub sessions, keyed by lowercase hub destination hash. */
  sessionsByHub: Map<string, RrcHubSessionState>;
  /** Per-hub nick cache (hash → nick), hydrated from SQLite and grown as peers speak. */
  nicksByHub: Map<string, RrcCachedNick[]>;
  /** Hub currently shown in the main pane; drives the mirror fields below. */
  focusedHubHash: string | null;
  nickname: string;
  /** Local Reticulum identity hash (hex) for self-echo unread suppression. */
  localIdentityHash: string | null;
  /** Live + hydrated messages keyed by `${hub}::${room}`, shared across all hub sessions. */
  messages: Map<string, RrcChatMessage[]>;
  /** Per-hub unread totals stashed when a hub session is removed (survives disconnect). */
  unreadByHub: Map<string, number>;
  showTimestamps: boolean;
  /**
   * True while the RRC panel tab is focused (not merely mounted / last-visited).
   * Unread bumps are suppressed only when this is true and the message matches
   * the focused hub's activeRoom — sticky activeRoom alone must not suppress.
   */
  rrcPanelFocused: boolean;
  rrcReadingLatest: boolean;
  /** Opening/reading boundary stays fixed until the visible transcript is caught up. */
  rrcReadBoundary: number | null;

  // ── Mirror fields: always reflect `sessionsByHub.get(focusedHubHash)`. ──
  status: RrcSessionStatus;
  hubDestHash: string | null;
  hubName: string | null;
  capabilities: RrcHubCapabilities;
  limits: RrcHubLimits;
  rooms: Map<string, RrcRoomInfo>;
  listedRooms: RrcListedRoom[];
  activeRoom: string | null;
  lastError: string | null;
  moderationBanner: string | null;
  unreadByRoom: Map<string, number>;
  partIntentRooms: Set<string>;
  disconnectIntent: boolean;

  /** Focus a hub in the main pane. Never disconnects or wipes other hubs. */
  setFocusedHub: (hash: string | null) => void;
  /** Whether the RRC panel is the focused tab (drives unread suppress). */
  setRrcPanelFocused: (focused: boolean) => void;
  setRrcReadingLatest: (hub: string, room: string, readingLatest: boolean) => void;
  setNickname: (nick: string) => void;
  setLocalIdentityHash: (hash: string | null) => void;
  setActiveRoom: (room: string | null, hubHash?: string) => void;
  setShowTimestamps: (show: boolean) => void;
  setCapabilities: (caps: RrcHubCapabilities, hubHash?: string) => void;
  setLimits: (limits: RrcHubLimits, hubHash?: string) => void;
  setListedRooms: (rooms: RrcListedRoom[], hubHash?: string) => void;
  /** Clear listed rooms and open chunked `/list` accumulation for this hub. */
  beginListedRoomsDirectory: (hubHash?: string) => void;
  /** Append rooms while a chunked `/list` directory is open. */
  appendListedRooms: (rooms: RrcListedRoom[], hubHash?: string) => void;
  /** Stop accepting chunked `/list` room-row notices. */
  endListedRoomsDirectory: (hubHash?: string) => void;
  /** True while waiting for Ratspeak chunked `/list` room-row notices. */
  isListedRoomsDirectoryOpen: (hubHash?: string) => boolean;
  setRoomTopic: (room: string, topic: string | null, hubHash?: string) => void;
  mergeRoomMembers: (
    room: string,
    members: RrcRoomMember[],
    mode: 'replace' | 'merge',
    hubHash?: string,
  ) => void;
  /** EX1 peer PARTED fanout — drop hashes (and optional nick-only matches) from nicklist. */
  removeRoomMembers: (room: string, members: RrcRoomMember[], hubHash?: string) => void;
  markPartIntent: (room: string, hubHash?: string) => void;
  clearPartIntent: (room: string, hubHash?: string) => void;
  setDisconnectIntent: (intent: boolean, hubHash?: string) => void;
  setModerationBanner: (message: string | null, hubHash?: string) => void;
  /**
   * Open a client-local per-peer DM (`@hash`) — no hub JOIN.
   * Persists to localStorage so the DM survives restart until `closeDm`
   * (unless `persist: false` when restoring already-saved tabs).
   */
  openDm: (
    peer: RrcDmPeer,
    hubHash?: string,
    opts?: { focus?: boolean; persist?: boolean },
  ) => void;
  /**
   * Close a client-local DM: remove from JOINED + open-DM prefs.
   * Keeps SQLite / in-memory message history unless Clear history is used.
   */
  closeDm: (roomOrHash: string, hubHash?: string) => void;
  /** Update one hub's session (creating it if new). Never wipes sibling hubs. */
  applyStatus: (
    status: RrcSessionStatus,
    hubDestHash?: string | null,
    hubName?: string | null,
  ) => void;
  setError: (message: string | null, hubHash?: string) => void;
  roomJoined: (room: string, members?: RrcRoomMember[], hubHash?: string) => void;
  /**
   * Remove room membership. When `forced`, treat as remote takedown and keep
   * a system trail (caller should set moderationBanner).
   */
  roomParted: (room: string, opts?: { forced?: boolean }, hubHash?: string) => void;
  addMessage: (msg: RrcChatMessage, opts?: { bumpUnread?: boolean; hubDestHash?: string }) => void;
  /**
   * Merge SQLite history ahead of live messages (dedup by id). Does not re-persist.
   */
  mergeHistoryMessages: (hubHash: string, room: string, history: RrcChatMessage[]) => void;
  /** Clear in-memory messages for one hub room (DB clear is a separate IPC call). */
  clearRoomMessages: (hubHash: string, room: string) => void;
  clearUnread: (room: string, hubHash?: string) => void;
  clearActiveRoomMessages: (hubHash?: string) => void;
  /** Tear down every tracked hub (stack teardown). */
  clearSession: () => void;
  /** Tear down one hub after a local disconnect. */
  clearHubSession: (hubHash: string) => void;
  /**
   * Mark a room as auto-`/who`'d. Returns true when this call newly reserved the
   * slot (caller should send). Survives remount; cleared on part / hub teardown.
   */
  markWhoRequested: (room: string, hubHash?: string) => boolean;
  /** Release the auto-`/who` slot after a failed send so a later attempt can retry. */
  releaseWhoRequested: (room: string, hubHash?: string) => void;
  /**
   * First `/who` NOTICE per join may go to chat. Returns true when this notice
   * should be appended; later snapshots update the nicklist only.
   */
  consumeWhoTranscriptSlot: (room: string, hubHash?: string) => boolean;
  /** Next `/who` NOTICE for this room should appear in chat (Refresh / composer). */
  reserveWhoTranscriptForce: (room: string, hubHash?: string) => void;
  /** True while a forced `/who` is still waiting for the hub NOTICE that fills it. */
  hasWhoTranscriptForce: (room: string, hubHash?: string) => boolean;
  /** Drop a forced transcript reservation after a failed `/who` send. */
  releaseWhoTranscriptForce: (room: string, hubHash?: string) => void;
  /** Mark a room as waiting for a `/who` NOTICE (auto or forced send). */
  markWhoReplyPending: (room: string, hubHash?: string) => void;
  /** Clear the pending `/who` reply marker (reply arrived or watchdog fired). */
  clearWhoReplyPending: (room: string, hubHash?: string) => void;
  /** True while a `/who` send is still waiting for a parsed hub NOTICE. */
  hasWhoReplyPending: (room: string, hubHash?: string) => boolean;
  /**
   * Record nick sightings for a hub (chat sender, `/who` row, JOINED advisory).
   * Persists new/changed entries so names survive transcript clears and restarts.
   */
  learnHubNicks: (hubHash: string | null | undefined, nicks: RrcCachedNick[]) => void;
  /** Seed the cache from SQLite (`db:listRrcNicks`) without re-persisting. */
  hydrateHubNicks: (hubHash: string, nicks: RrcCachedNick[]) => void;
  /** Sum of live unread across every session, plus stashed unread for removed hubs. */
  totalUnread: () => number;
  unreadForHub: (hubHash: string) => number;
  messagesForActiveRoom: () => RrcChatMessage[];
  roomMessageKey: (room: string, hubHash?: string) => string | null;
}

export const RRC_NICKNAME_STORAGE_KEY = 'mesh-client:rrcNickname';

/**
 * Hubs whose remembered room (rrcActiveRoom.ts) was already restored, or replaced by a choice,
 * since the app started. The remembered room takes focus once per run: a re-JOIN after a link
 * flap or an inbound whisper leaves the user where they are.
 */
const rememberedRoomSettled = new Set<string>();

function pendingRememberedRoom(hub: string | null): string | null {
  if (!hub || rememberedRoomSettled.has(hub)) return null;
  return loadRrcActiveRoom(hub);
}

/** Test hook: a fresh app start, so every hub may restore its remembered room again. */
export function resetRrcRememberedRoomForTests(): void {
  rememberedRoomSettled.clear();
}

function loadInitialRrcNickname(): string {
  try {
    const nick = localStorage.getItem(RRC_NICKNAME_STORAGE_KEY)?.trim();
    if (nick) return nick;
  } catch (e: unknown) {
    console.debug('[renderer/stores/rrcSessionStore] catch:', e);
  }
  return 'mesh-client';
}

const EMPTY_ACTIVE_ROOM_MESSAGES: RrcChatMessage[] = [];

/**
 * Zustand selector for the focused hub's active-room transcript. Reads one Map
 * bucket so components re-render when that room's array changes, not when
 * subscribing to the stable `messagesForActiveRoom` action reference.
 */
export function selectRrcActiveRoomMessages(s: RrcSessionStoreState): RrcChatMessage[] {
  const hub = s.focusedHubHash;
  const room = s.activeRoom;
  if (!hub || !room) return EMPTY_ACTIVE_ROOM_MESSAGES;
  return s.messages.get(msgKey(hub, room)) ?? EMPTY_ACTIVE_ROOM_MESSAGES;
}

export const useRrcSessionStore = create<RrcSessionStoreState>((set, get) => ({
  sessionsByHub: new Map(),
  nicksByHub: new Map(),
  focusedHubHash: null,
  nickname: loadInitialRrcNickname(),
  localIdentityHash: null,
  messages: new Map(),
  unreadByHub: new Map(),
  showTimestamps: false,
  rrcPanelFocused: false,
  rrcReadingLatest: false,
  rrcReadBoundary: null,

  status: 'disconnected',
  hubDestHash: null,
  hubName: null,
  capabilities: {},
  limits: {},
  rooms: new Map(),
  listedRooms: [],
  activeRoom: null,
  lastError: null,
  moderationBanner: null,
  unreadByRoom: new Map(),
  partIntentRooms: new Set(),
  disconnectIntent: false,

  setFocusedHub: (hash) => {
    const hub = normHub(hash);
    set((s) => {
      const session = hub ? (s.sessionsByHub.get(hub) ?? emptyHubSession()) : emptyHubSession();
      if (hub && session.activeRoom && s.focusedHubHash !== hub) {
        const room = session.activeRoom;
        snapshotRrcReadWatermark(
          hub,
          room,
          session.unreadByRoom.get(roomStorageKey(room)),
          s.messages.get(msgKey(hub, room)) ?? [],
          session.unreadStartedAtByRoom.get(roomStorageKey(room)),
        );
      }
      return {
        focusedHubHash: hub,
        ...mirrorFromSession(hub, session),
        ...(hub !== s.focusedHubHash
          ? {
              rrcReadingLatest: false,
              rrcReadBoundary:
                hub && session.activeRoom ? openingRrcReadWatermark(hub, session.activeRoom) : null,
            }
          : {}),
      };
    });
  },

  setRrcPanelFocused: (focused) => {
    const state = get();
    if (focused && !state.rrcPanelFocused && state.focusedHubHash && state.activeRoom) {
      const hub = state.focusedHubHash;
      const room = state.activeRoom;
      snapshotRrcReadWatermark(
        hub,
        room,
        state.unreadByRoom.get(roomStorageKey(room)),
        state.messages.get(msgKey(hub, room)) ?? [],
        state.sessionsByHub.get(hub)?.unreadStartedAtByRoom.get(roomStorageKey(room)),
      );
    }
    if (
      !focused &&
      state.rrcPanelFocused &&
      state.rrcReadBoundary === null &&
      state.focusedHubHash &&
      state.activeRoom
    )
      snapshotRrcReadWatermark(
        state.focusedHubHash,
        state.activeRoom,
        state.unreadByRoom.get(roomStorageKey(state.activeRoom)),
        state.messages.get(msgKey(state.focusedHubHash, state.activeRoom)) ?? [],
        state.sessionsByHub
          .get(state.focusedHubHash)
          ?.unreadStartedAtByRoom.get(roomStorageKey(state.activeRoom)),
      );
    set({
      rrcPanelFocused: focused,
      ...(!focused ? { rrcReadingLatest: false } : {}),
      ...(focused !== state.rrcPanelFocused && state.focusedHubHash && state.activeRoom
        ? { rrcReadBoundary: openingRrcReadWatermark(state.focusedHubHash, state.activeRoom) }
        : {}),
    });
  },

  setRrcReadingLatest: (hub, room, readingLatest) => {
    const state = get();
    if (normHub(hub) !== state.focusedHubHash || !rrcRoomsMatch(state.activeRoom ?? '', room))
      return;
    readingLatest = readingLatest && state.rrcPanelFocused && !isAppWindowInactive();
    if (state.rrcReadingLatest === readingLatest) return;
    if (!readingLatest && state.rrcReadBoundary === null) {
      snapshotRrcReadWatermark(
        hub,
        room,
        state.unreadByRoom.get(roomStorageKey(room)),
        state.messages.get(msgKey(hub, room)) ?? [],
        state.sessionsByHub.get(hub)?.unreadStartedAtByRoom.get(roomStorageKey(room)),
      );
    }
    set({
      rrcReadingLatest: readingLatest,
      ...(!readingLatest && state.rrcReadBoundary === null
        ? { rrcReadBoundary: openingRrcReadWatermark(hub, room) }
        : {}),
    });
  },

  setNickname: (nick) => {
    set({ nickname: nick.trim() || 'mesh-client' });
  },

  setLocalIdentityHash: (hash) => {
    set({ localIdentityHash: hash ? hash.trim().toLowerCase() : null });
  },

  setActiveRoom: (room, hubHash) => {
    const hub = hubHash !== undefined ? normHub(hubHash) : get().focusedHubHash;
    const chosen: { key: string | null } = { key: null };
    set((s) =>
      mutateHubSession(s, hubHash, (session) => {
        if (!room) return { ...session, activeRoom: null };
        const soft = [...session.rooms.keys()].find((k) => rrcRoomsMatch(k, room));
        const key = soft ?? normRoom(room);
        chosen.key = key;
        return { ...session, activeRoom: key };
      }),
    );
    // The hub stream is a fallback for system lines, not a room to come back to.
    if (hub && chosen.key && !chosen.key.startsWith('[')) {
      rememberedRoomSettled.add(hub);
      saveRrcActiveRoom(hub, chosen.key);
    }
  },

  setShowTimestamps: (show) => {
    set({ showTimestamps: show });
  },

  setCapabilities: (caps, hubHash) => {
    set((s) => mutateHubSession(s, hubHash, (session) => ({ ...session, capabilities: caps })));
  },

  setLimits: (limits, hubHash) => {
    set((s) => mutateHubSession(s, hubHash, (session) => ({ ...session, limits })));
  },

  setListedRooms: (rooms, hubHash) => {
    set((s) =>
      mutateHubSession(s, hubHash, (session) => ({
        ...session,
        listedRooms: rooms,
        listedRoomsDirectoryOpen: false,
      })),
    );
  },

  beginListedRoomsDirectory: (hubHash) => {
    set((s) =>
      mutateHubSession(s, hubHash, (session) => ({
        ...session,
        listedRooms: [],
        listedRoomsDirectoryOpen: true,
      })),
    );
  },

  appendListedRooms: (rooms, hubHash) => {
    if (rooms.length === 0) return;
    set((s) =>
      mutateHubSession(s, hubHash, (session) => {
        const byKey = new Map(
          session.listedRooms.map((r) => [rrcRoomMatchKey(r.name), r] as const),
        );
        for (const room of rooms) {
          const key = rrcRoomMatchKey(room.name);
          if (!key) continue;
          const prev = byKey.get(key);
          byKey.set(key, prev ? { ...prev, ...room, name: prev.name || room.name } : room);
        }
        return {
          ...session,
          listedRooms: [...byKey.values()],
          listedRoomsDirectoryOpen: true,
        };
      }),
    );
  },

  endListedRoomsDirectory: (hubHash) => {
    set((s) =>
      mutateHubSession(s, hubHash, (session) =>
        session.listedRoomsDirectoryOpen
          ? { ...session, listedRoomsDirectoryOpen: false }
          : session,
      ),
    );
  },

  isListedRoomsDirectoryOpen: (hubHash) => {
    const s = get();
    const hub = hubHash !== undefined ? normHub(hubHash) : s.focusedHubHash;
    if (!hub) return false;
    return Boolean(s.sessionsByHub.get(hub)?.listedRoomsDirectoryOpen);
  },

  setRoomTopic: (room, topic, hubHash) => {
    set((s) =>
      mutateHubSession(s, hubHash, (session) => {
        const { key, existing, rooms } = coalesceRoomAliases(session.rooms, room);
        if (existing || rooms.has(key)) {
          const cur = rooms.get(key) ?? existing;
          rooms.set(key, {
            name: cur?.name ?? room,
            members: cur?.members,
            member_count: cur?.member_count,
            topic: topic || null,
          });
        }
        const listedRooms = session.listedRooms.map((r) =>
          rrcRoomsMatch(r.name, room) ? { ...r, topic: topic || undefined } : r,
        );
        return { ...session, rooms, listedRooms };
      }),
    );
  },

  mergeRoomMembers: (room, members, mode, hubHash) => {
    learnNicksFromMembers(get, hubHash, members);
    set((s) =>
      mutateHubSession(s, hubHash, (session) => {
        const { key, existing, rooms } = coalesceRoomAliases(session.rooms, room);
        let nextMembers: RrcRoomMember[];
        if (mode === 'merge') {
          const prior = existing?.members ?? [];
          if (prior.length === 0) {
            nextMembers = coalesceRrcMemberRoster(members, undefined);
          } else {
            const byHash = new Map<string, RrcRoomMember>();
            for (const m of prior) {
              byHash.set(m.identity_hash.toLowerCase(), m);
            }
            for (const m of members) {
              const prev = [...byHash.values()].find(
                (p) =>
                  rrcIdentityHashesMatch(p.identity_hash, m.identity_hash) ||
                  (Boolean(m.nickname?.trim()) &&
                    Boolean(p.nickname?.trim()) &&
                    m.nickname!.trim().toLowerCase() === p.nickname!.trim().toLowerCase()),
              );
              if (prev) {
                byHash.delete(prev.identity_hash.toLowerCase());
                const [upgraded] = coalesceRrcMemberRoster([m], [prev]);
                if (upgraded) byHash.set(upgraded.identity_hash.toLowerCase(), upgraded);
              } else {
                byHash.set(m.identity_hash.toLowerCase(), {
                  identity_hash: m.identity_hash.toLowerCase(),
                  nickname: m.nickname ?? null,
                });
              }
            }
            nextMembers = [...byHash.values()];
          }
        } else if (members.length === 0 && (existing?.members?.length ?? 0) > 0) {
          // Empty `/who` (or parse miss) must not wipe a known roster.
          nextMembers = existing!.members!;
        } else {
          // Authoritative `/who` snapshot: drop peers absent from the notice so
          // departed nicks disappear. Truncated notices should use merge mode.
          nextMembers = coalesceRrcMemberRoster(members, existing?.members, {
            keepUnmatchedExisting: false,
          });
        }
        rooms.set(key, {
          name: existing?.name ?? room,
          topic: existing?.topic,
          members: nextMembers.slice(0, MAX_MEMBERS_PER_ROOM),
          member_count: Math.min(nextMembers.length, MAX_MEMBERS_PER_ROOM),
        });
        return { ...session, rooms: trimRoomMap(rooms) };
      }),
    );
  },

  removeRoomMembers: (room, members, hubHash) => {
    if (members.length === 0) return;
    set((s) =>
      mutateHubSession(s, hubHash, (session) => {
        const { key, existing, rooms } = coalesceRoomAliases(session.rooms, room);
        if (!existing?.members?.length) return session;
        const removeHashes = members
          .map((m) => m.identity_hash.trim().toLowerCase())
          .filter((h) => h.length >= 8);
        const removeNicks = members
          .map((m) => m.nickname?.trim().toLowerCase())
          .filter((n): n is string => Boolean(n));
        const nextMembers = existing.members.filter((m) => {
          const h = m.identity_hash.toLowerCase();
          if (removeHashes.some((rh) => rrcIdentityHashesMatch(h, rh))) return false;
          const nick = m.nickname?.trim().toLowerCase();
          if (nick && removeNicks.includes(nick)) return false;
          return true;
        });
        rooms.set(key, {
          ...existing,
          name: existing.name ?? room,
          members: nextMembers,
          member_count: nextMembers.length,
        });
        return { ...session, rooms: trimRoomMap(rooms) };
      }),
    );
  },

  markPartIntent: (room, hubHash) => {
    const key = rrcRoomMatchKey(room) || normRoom(room);
    set((s) =>
      mutateHubSession(s, hubHash, (session) => {
        const partIntentRooms = new Set(session.partIntentRooms);
        partIntentRooms.add(key);
        return { ...session, partIntentRooms };
      }),
    );
  },

  clearPartIntent: (room, hubHash) => {
    set((s) =>
      mutateHubSession(s, hubHash, (session) => {
        const partIntentRooms = new Set(session.partIntentRooms);
        for (const k of [...partIntentRooms]) {
          if (rrcRoomsMatch(k, room)) partIntentRooms.delete(k);
        }
        return { ...session, partIntentRooms };
      }),
    );
  },

  setDisconnectIntent: (intent, hubHash) => {
    set((s) =>
      mutateHubSession(s, hubHash, (session) => ({ ...session, disconnectIntent: intent })),
    );
  },

  setModerationBanner: (message, hubHash) => {
    set((s) =>
      mutateHubSession(s, hubHash, (session) => ({ ...session, moderationBanner: message })),
    );
  },

  openDm: (peer, hubHash, opts) => {
    const hash = peer.identity_hash.trim().toLowerCase();
    if (!isRrcWhisperPeerHash(hash)) return;
    const room = rrcDmRoomKey(hash);
    const nick = peer.nickname?.trim() ? peer.nickname.trim() : null;
    const targetHub = hubHash !== undefined ? normHub(hubHash) : get().focusedHubHash;
    // Only user actions focus a DM, so that is the choice to remember. Restoring open DMs at
    // startup (persist: false) may return to the DM the user last had open; an inbound whisper
    // (focus: false) never takes focus.
    const chosen = opts?.focus !== false;
    const restoring =
      !chosen && opts?.persist === false && pendingRememberedRoom(targetHub) === room;
    const focus = chosen || restoring;
    set((s) => {
      const hub = hubHash !== undefined ? normHub(hubHash) : s.focusedHubHash;
      if (!hub) return {};
      // Restoring from loadRrcOpenDms must not rewrite storage (preserves newest-first order).
      if (opts?.persist !== false) {
        upsertRrcOpenDm(hub, { identity_hash: hash, nickname: nick });
      }
      return mutateHubSession(s, hub, (session) => {
        const rooms = new Map(session.rooms);
        const existing = rooms.get(room);
        const prevMember = existing?.members?.[0];
        const nextNick = nick ?? prevMember?.nickname ?? null;
        rooms.set(room, {
          name: room,
          members: [{ identity_hash: hash, nickname: nextNick }],
          member_count: 1,
          topic: existing?.topic ?? null,
        });
        return {
          ...session,
          rooms: trimRoomMap(rooms),
          activeRoom: focus ? room : session.activeRoom,
        };
      });
    });
    if (targetHub && focus) {
      rememberedRoomSettled.add(targetHub);
      if (chosen) saveRrcActiveRoom(targetHub, room);
    }
  },

  closeDm: (roomOrHash, hubHash) => {
    const parsed = parseRrcDmRoomKey(roomOrHash);
    const hash =
      parsed ?? (isRrcWhisperPeerHash(roomOrHash) ? roomOrHash.trim().toLowerCase() : null);
    if (!hash) return;
    const room = rrcDmRoomKey(hash);
    const targetHub = hubHash !== undefined ? normHub(hubHash) : get().focusedHubHash;
    set((s) => {
      const hub = hubHash !== undefined ? normHub(hubHash) : s.focusedHubHash;
      if (!hub) return {};
      removeRrcOpenDm(hub, hash);
      return mutateHubSession(s, hub, (session) => {
        const rooms = new Map(session.rooms);
        rooms.delete(room);
        const unreadByRoom = new Map(session.unreadByRoom);
        const unreadStartedAtByRoom = new Map(session.unreadStartedAtByRoom);
        for (const [rk] of session.unreadByRoom) {
          if (rrcRoomsMatch(rk, room)) {
            unreadByRoom.delete(rk);
            unreadStartedAtByRoom.delete(rk);
          }
        }
        const activeGone = session.activeRoom != null && rrcRoomsMatch(session.activeRoom, room);
        let nextActive = activeGone ? null : session.activeRoom;
        if (activeGone) {
          // Prefer another real room, else another open DM, else null.
          for (const name of rooms.keys()) {
            if (!name.startsWith('[')) {
              nextActive = name;
              break;
            }
          }
        }
        return {
          ...session,
          rooms,
          unreadByRoom,
          unreadStartedAtByRoom,
          activeRoom: nextActive,
        };
      });
    });
    // A closed DM is no longer the room to come back to.
    if (targetHub && loadRrcActiveRoom(targetHub) === room) clearRrcActiveRoom(targetHub);
  },

  applyStatus: (status, hubDestHash, hubName) => {
    set((s) => {
      const targetHub = hubDestHash !== undefined ? normHub(hubDestHash) : s.focusedHubHash;
      if (!targetHub) return {};
      if (status === 'disconnected') {
        return removeHubSession(s, targetHub);
      }
      const isNewSession = !s.sessionsByHub.has(targetHub);
      const existing = s.sessionsByHub.get(targetHub) ?? emptyHubSession();
      // A reconnect re-JOINs every room, and rrcd JOINED rosters carry no nicks.
      // Re-arm auto `/who` so the nicklist resolves hashes to names again.
      const reHandshake = status === 'connecting' || status === 'awaiting_welcome';
      const nextSession: RrcHubSessionState = {
        ...existing,
        status,
        generation: nextRrcHubGeneration(targetHub, existing.generation),
        hubName: hubName !== undefined ? hubName : existing.hubName,
        whoRequestedRooms: reHandshake ? new Set() : existing.whoRequestedRooms,
        whoReplyPendingRooms: reHandshake ? new Set() : existing.whoReplyPendingRooms,
      };
      const sessionsByHub = new Map(s.sessionsByHub);
      sessionsByHub.set(targetHub, nextSession);

      // A fresh session should not inherit a stale badge count stashed from a prior connection.
      let unreadByHub = s.unreadByHub;
      if (isNewSession && unreadByHub.has(targetHub)) {
        unreadByHub = new Map(unreadByHub);
        unreadByHub.delete(targetHub);
      }

      const focusedHubHash = s.focusedHubHash ?? targetHub;
      const mirror = focusedHubHash === targetHub ? mirrorFromSession(targetHub, nextSession) : {};
      if (focusedHubHash !== s.focusedHubHash && nextSession.activeRoom)
        snapshotRrcReadWatermark(
          targetHub,
          nextSession.activeRoom,
          nextSession.unreadByRoom.get(roomStorageKey(nextSession.activeRoom)),
          s.messages.get(msgKey(targetHub, nextSession.activeRoom)) ?? [],
          nextSession.unreadStartedAtByRoom.get(roomStorageKey(nextSession.activeRoom)),
        );
      return {
        sessionsByHub,
        unreadByHub,
        focusedHubHash,
        ...mirror,
        ...(focusedHubHash !== s.focusedHubHash
          ? {
              rrcReadingLatest: false,
              rrcReadBoundary: nextSession.activeRoom
                ? openingRrcReadWatermark(targetHub, nextSession.activeRoom)
                : null,
            }
          : {}),
      };
    });
  },

  setError: (message, hubHash) => {
    set((s) => mutateHubSession(s, hubHash, (session) => ({ ...session, lastError: message })));
  },

  roomJoined: (room, members, hubHash) => {
    learnNicksFromMembers(get, hubHash, members ?? []);
    const hub = hubHash !== undefined ? normHub(hubHash) : get().focusedHubHash;
    const remembered = pendingRememberedRoom(hub);
    const restored = { done: false };
    set((s) =>
      mutateHubSession(s, hubHash, (session) => {
        const { key, existing, rooms } = coalesceRoomAliases(session.rooms, room);
        const incoming = members ?? [];
        // rrcd defaults `include_joined_member_list=false`, so JOINED body is often empty.
        // Empty must not wipe a roster filled by `/who`. Non-empty JOINED (full list or
        // single-peer join notify) merges by identity hash.
        let nextMembers: RrcRoomMember[];
        if (incoming.length === 0) {
          nextMembers = existing?.members ? [...existing.members] : [];
        } else if (!existing?.members?.length) {
          nextMembers = incoming.map((m) => ({
            identity_hash: m.identity_hash.toLowerCase(),
            nickname: m.nickname,
          }));
        } else {
          const byHash = new Map<string, RrcRoomMember>();
          for (const m of existing.members) {
            byHash.set(m.identity_hash.toLowerCase(), m);
          }
          for (const m of incoming) {
            const h = m.identity_hash.toLowerCase();
            const prev = [...byHash.values()].find(
              (p) =>
                rrcIdentityHashesMatch(p.identity_hash, h) ||
                (Boolean(m.nickname?.trim()) &&
                  Boolean(p.nickname?.trim()) &&
                  m.nickname!.trim().toLowerCase() === p.nickname!.trim().toLowerCase()),
            );
            if (prev) {
              byHash.delete(prev.identity_hash.toLowerCase());
              const [upgraded] = coalesceRrcMemberRoster([m], [prev], {
                keepUnmatchedExisting: false,
              });
              if (upgraded) byHash.set(upgraded.identity_hash.toLowerCase(), upgraded);
            } else {
              byHash.set(h, {
                identity_hash: h,
                nickname: m.nickname ?? null,
              });
            }
          }
          nextMembers = [...byHash.values()];
        }
        rooms.set(key, {
          name: existing?.name && rrcRoomsMatch(existing.name, key) ? existing.name : room,
          members: nextMembers.slice(0, MAX_MEMBERS_PER_ROOM),
          member_count: Math.min(nextMembers.length, MAX_MEMBERS_PER_ROOM),
          topic: existing?.topic ?? null,
        });
        // After a restart the first JOIN fills the empty slot, then the room the user last opened
        // takes over when it arrives, once per run.
        const isRemembered = remembered != null && rrcRoomsMatch(remembered, key);
        if (isRemembered) restored.done = true;
        const activeRoom =
          (session.activeRoom && rrcRoomsMatch(session.activeRoom, key)) || isRemembered
            ? key
            : (session.activeRoom ?? key);
        return { ...session, rooms: trimRoomMap(rooms), activeRoom };
      }),
    );
    if (hub && restored.done) rememberedRoomSettled.add(hub);
  },

  roomParted: (room, opts, hubHash) => {
    set((s) => {
      const hub = hubHash !== undefined ? normHub(hubHash) : s.focusedHubHash;
      if (!hub) return {};
      const existing = s.sessionsByHub.get(hub) ?? emptyHubSession();
      const rooms = new Map(existing.rooms);
      const aliases = [...rooms.keys()].filter((k) => rrcRoomsMatch(k, room));
      for (const alias of aliases) rooms.delete(alias);

      const messages = new Map(s.messages);
      if (!opts?.forced) {
        for (const alias of aliases) {
          const key = msgKey(hub, alias);
          messages.delete(key);
          unmarkHydratedRrcRoomKey(key);
        }
      }

      const unreadByRoom = new Map(existing.unreadByRoom);
      const unreadStartedAtByRoom = new Map(existing.unreadStartedAtByRoom);
      for (const [rk] of existing.unreadByRoom) {
        if (rrcRoomsMatch(rk, room)) {
          unreadByRoom.delete(rk);
          unreadStartedAtByRoom.delete(rk);
        }
      }
      const partIntentRooms = new Set(existing.partIntentRooms);
      for (const k of [...partIntentRooms]) {
        if (rrcRoomsMatch(k, room)) partIntentRooms.delete(k);
      }
      const whoRequestedRooms = dropMatchingWhoKeys(existing.whoRequestedRooms, room);
      const whoTranscriptShownRooms = dropMatchingWhoKeys(existing.whoTranscriptShownRooms, room);
      const whoTranscriptForceRooms = dropMatchingWhoKeys(
        existing.whoTranscriptForceRooms ?? new Set<string>(),
        room,
      );
      const whoReplyPendingRooms = dropMatchingWhoKeys(
        existing.whoReplyPendingRooms ?? new Set<string>(),
        room,
      );
      const activeGone = existing.activeRoom != null && rrcRoomsMatch(existing.activeRoom, room);
      const nextSession: RrcHubSessionState = {
        ...existing,
        rooms,
        unreadByRoom,
        unreadStartedAtByRoom,
        partIntentRooms,
        whoRequestedRooms,
        whoTranscriptShownRooms,
        whoTranscriptForceRooms,
        whoReplyPendingRooms,
        activeRoom: activeGone ? null : existing.activeRoom,
      };
      const sessionsByHub = new Map(s.sessionsByHub);
      sessionsByHub.set(hub, nextSession);
      const mirror = hub === s.focusedHubHash ? mirrorFromSession(hub, nextSession) : {};
      return {
        sessionsByHub,
        messages,
        ...mirror,
        ...(hub === s.focusedHubHash && activeGone
          ? { rrcReadingLatest: false, rrcReadBoundary: null }
          : {}),
      };
    });
  },

  addMessage: (msg, opts) => {
    const toPersist: { hub: string; msg: RrcChatMessage }[] = [];
    set((s) => {
      const hub = opts?.hubDestHash !== undefined ? normHub(opts.hubDestHash) : s.focusedHubHash;
      if (!hub) return {};
      const room = msg.room?.trim() ? msg.room : RRC_HUB_STREAM_ROOM;
      const roomKey = roomStorageKey(room);
      const key = msgKey(hub, roomKey);
      const messages = new Map(s.messages);
      const existing = messages.get(key) ?? [];
      if (msg.id && existing.some((m) => m.id === msg.id)) {
        return {};
      }
      // Hub often re-acks the same join-info / status NOTICE; keep one line.
      // DM reactions are NOTICEs too, and the same emoji on two lines is two reactions.
      if (
        !msg.react_to &&
        (msg.kind === 'notice' || msg.kind === 'system') &&
        existing.length > 0 &&
        existing[existing.length - 1]?.kind === msg.kind &&
        existing[existing.length - 1]?.body === msg.body
      ) {
        return {};
      }
      // Live lines append in arrival order; the receipt keeps that order after a reload.
      const stored: RrcChatMessage = {
        ...msg,
        room: roomKey,
        receivedAt: msg.receivedAt ?? nextChatReceivedAt(),
      };
      const list = [...existing, stored].slice(-MAX_MESSAGES_PER_ROOM);
      messages.set(key, list);
      const session = s.sessionsByHub.get(hub) ?? emptyHubSession();
      const boundedMessages = trimRoomMessageBuckets(
        messages,
        hub,
        messageKeepKeysForHub(hub, key, session.activeRoom),
      );
      toPersist.push({ hub, msg: stored });
      const selfHash = s.localIdentityHash;
      const isSelf =
        Boolean(selfHash && msg.sender_hash?.toLowerCase() === selfHash) ||
        Boolean(msg.nickname && msg.nickname === s.nickname && !msg.sender_hash);
      // Only the focused RRC panel + hub+room counts as "viewing" — sticky
      // activeRoom after leaving the panel (or switching protocols) must not
      // suppress unread. Neither a background window nor another hub's activeRoom
      // counts as viewing; read focus here so an arriving event cannot race a React effect.
      const viewing =
        s.rrcPanelFocused &&
        s.rrcReadingLatest &&
        !isAppWindowInactive() &&
        hub === s.focusedHubHash &&
        session.activeRoom != null &&
        rrcRoomsMatch(session.activeRoom, roomKey);

      let nextSession = session;
      if (opts?.bumpUnread && !isSelf && !viewing) {
        const unreadByRoom = new Map(session.unreadByRoom);
        const unreadStartedAtByRoom = new Map(session.unreadStartedAtByRoom);
        if (!unreadByRoom.get(roomKey)) unreadStartedAtByRoom.set(roomKey, msg.timestamp);
        unreadByRoom.set(roomKey, (unreadByRoom.get(roomKey) ?? 0) + 1);
        nextSession = { ...session, unreadByRoom, unreadStartedAtByRoom };
      }
      const sessionsByHub = new Map(s.sessionsByHub);
      sessionsByHub.set(hub, nextSession);
      const mirror = hub === s.focusedHubHash ? mirrorFromSession(hub, nextSession) : {};
      return { messages: boundedMessages, sessionsByHub, ...mirror };
    });
    for (const item of toPersist) {
      persistRrcMessage(item.hub, item.msg);
      const hash = item.msg.sender_hash?.trim();
      const nick = item.msg.nickname?.trim();
      if (hash && nick) get().learnHubNicks(item.hub, [{ hash, nickname: nick }]);
    }
  },

  mergeHistoryMessages: (hubHash, room, history) => {
    set((s) => {
      const hub = normHub(hubHash);
      if (!hub || history.length === 0) return {};
      const roomKey = roomStorageKey(room);
      const key = msgKey(hub, roomKey);
      const messages = new Map(s.messages);
      // A line the hub delivered again before its history loaded took a new receipt. Its saved
      // row is the same line: the earlier receipt wins, and a row saved without one (before
      // receipt times were kept) clears it, as bulk loads do (`messageStore.ts`).
      const savedById = new Map(history.filter((m) => m.id).map((m) => [m.id, m]));
      let receiptsChanged = false;
      const existing = (messages.get(key) ?? []).map((m) => {
        const saved = m.id ? savedById.get(m.id) : undefined;
        if (!saved) return m;
        const receivedAt =
          saved.receivedAt == null
            ? undefined
            : earliestChatReceivedAt(m.receivedAt, saved.receivedAt);
        if (receivedAt === m.receivedAt) return m;
        receiptsChanged = true;
        return { ...m, receivedAt };
      });
      const seen = new Set(existing.map((m) => m.id).filter(Boolean));
      const incoming = history
        .filter((m) => m.id && !seen.has(m.id))
        .map((m) => ({ ...m, room: roomKey }));
      if (incoming.length === 0 && !receiptsChanged) return {};
      // Arrival order, not the senders' clocks (`chatReceiveOrder.ts`).
      const merged = [...incoming, ...existing]
        .sort((a, b) => compareChatReceiveOrder(a, b, (x, y) => x.id.localeCompare(y.id)))
        .slice(-MAX_MESSAGES_PER_ROOM);
      messages.set(key, merged);
      const activeRoom =
        s.sessionsByHub.get(hub)?.activeRoom ?? (hub === s.focusedHubHash ? s.activeRoom : null);
      return {
        messages: trimRoomMessageBuckets(
          messages,
          hub,
          messageKeepKeysForHub(hub, key, activeRoom),
        ),
      };
    });
  },

  clearRoomMessages: (hubHash, room) => {
    set((s) => {
      const hub = normHub(hubHash);
      if (!hub) return {};
      const messages = new Map(s.messages);
      messages.delete(msgKey(hub, room));
      return { messages };
    });
  },

  clearUnread: (room, hubHash) => {
    const readHub = hubHash !== undefined ? normHub(hubHash) : get().focusedHubHash;
    if (readHub) {
      const history = get().messages.get(msgKey(readHub, room)) ?? [];
      if (history.length)
        mergeRrcReadWatermark(readHub, room, Math.max(...history.map((m) => m.timestamp)));
    }
    set((s) => {
      const hub = hubHash !== undefined ? normHub(hubHash) : s.focusedHubHash;
      if (!hub) return {};
      const sessionMut = mutateHubSession(s, hub, (session) => {
        const unreadByRoom = new Map(session.unreadByRoom);
        const unreadStartedAtByRoom = new Map(session.unreadStartedAtByRoom);
        for (const [rk] of session.unreadByRoom) {
          if (rrcRoomsMatch(rk, room)) {
            unreadByRoom.delete(rk);
            unreadStartedAtByRoom.delete(rk);
          }
        }
        return { ...session, unreadByRoom, unreadStartedAtByRoom };
      });
      if (Object.keys(sessionMut).length === 0) return {};
      const unreadByHub = new Map(s.unreadByHub);
      unreadByHub.delete(hub);
      return {
        ...sessionMut,
        unreadByHub,
        ...(hub === s.focusedHubHash && rrcRoomsMatch(s.activeRoom ?? '', room)
          ? { rrcReadBoundary: null }
          : {}),
      };
    });
  },

  clearActiveRoomMessages: (hubHash) => {
    set((s) => {
      const hub = hubHash !== undefined ? normHub(hubHash) : s.focusedHubHash;
      const room = hub ? s.sessionsByHub.get(hub)?.activeRoom : null;
      if (!hub || !room) return {};
      const messages = new Map(s.messages);
      messages.delete(msgKey(hub, room));
      return { messages };
    });
  },

  clearSession: () => {
    for (const hub of get().sessionsByHub.keys()) clearHydratedRrcRoomKeysForHub(hub);
    clearHydratedRrcHubNicks();
    resetRrcHubGenerationCeilings();
    set(() => ({
      sessionsByHub: new Map(),
      nicksByHub: new Map(),
      focusedHubHash: null,
      messages: new Map(),
      unreadByHub: new Map(),
      rrcReadingLatest: false,
      rrcReadBoundary: null,
      ...mirrorFromSession(null, emptyHubSession()),
    }));
  },

  clearHubSession: (hubHash) => {
    set((s) => {
      const hub = normHub(hubHash);
      if (!hub) return {};
      return removeHubSession(s, hub);
    });
  },

  learnHubNicks: (hubHash, nicks) => {
    const hub = normHub(hubHash);
    if (!hub || nicks.length === 0) return;
    const toPersist: RrcCachedNick[] = [];
    set((s) => {
      const current = s.nicksByHub.get(hub) ?? [];
      const byHash = new Map(current.map((n) => [n.hash, n]));
      for (const raw of nicks) {
        const hash = raw.hash.trim().toLowerCase();
        const nickname = raw.nickname.trim();
        if (!nickname || /^anonymous$/i.test(nickname)) continue;
        if (!isCacheableRrcIdentityHash(hash)) continue;
        if (byHash.get(hash)?.nickname === nickname) continue;
        byHash.set(hash, { hash, nickname });
        toPersist.push({ hash, nickname });
      }
      if (toPersist.length === 0) return {};
      const nicksByHub = new Map(s.nicksByHub);
      nicksByHub.set(hub, [...byHash.values()].slice(-MAX_NICKS_PER_HUB));
      return { nicksByHub: trimNickHubs(nicksByHub, hub) };
    });
    for (const n of toPersist) {
      persistRrcNick(hub, n.hash, n.nickname);
    }
  },

  hydrateHubNicks: (hubHash, nicks) => {
    const hub = normHub(hubHash);
    if (!hub || nicks.length === 0) return;
    set((s) => {
      const current = s.nicksByHub.get(hub) ?? [];
      // Live sightings win: they are newer than anything the DB had at load time.
      const byHash = new Map(nicks.map((n) => [n.hash.trim().toLowerCase(), n]));
      for (const n of current) byHash.set(n.hash, n);
      const nicksByHub = new Map(s.nicksByHub);
      nicksByHub.set(hub, [...byHash.values()].slice(-MAX_NICKS_PER_HUB));
      return { nicksByHub: trimNickHubs(nicksByHub, hub) };
    });
  },

  totalUnread: () => {
    const s = get();
    let total = 0;
    for (const session of s.sessionsByHub.values()) {
      for (const v of session.unreadByRoom.values()) total += v;
    }
    for (const v of s.unreadByHub.values()) total += v;
    return total;
  },

  unreadForHub: (hubHash) => {
    const hub = normHub(hubHash);
    if (!hub) return 0;
    const s = get();
    const session = s.sessionsByHub.get(hub);
    if (session) {
      let fromRooms = 0;
      for (const v of session.unreadByRoom.values()) fromRooms += v;
      if (fromRooms > 0) return fromRooms;
    }
    return s.unreadByHub.get(hub) ?? 0;
  },

  messagesForActiveRoom: () => {
    const s = get();
    const hub = s.focusedHubHash;
    const room = s.activeRoom;
    if (!hub || !room) return [];
    return s.messages.get(msgKey(hub, room)) ?? [];
  },

  roomMessageKey: (room, hubHash) => {
    const s = get();
    const hub = hubHash !== undefined ? normHub(hubHash) : s.focusedHubHash;
    if (!hub) return null;
    return msgKey(hub, room);
  },

  markWhoRequested: (room, hubHash) => {
    let added = false;
    set((s) => {
      const hub = hubHash !== undefined ? normHub(hubHash) : s.focusedHubHash;
      if (!hub) return {};
      const existing = s.sessionsByHub.get(hub);
      if (!existing) return {};
      const key = rrcRoomMatchKey(room);
      if (!key) return {};
      if (existing.whoRequestedRooms.has(key)) return {};
      added = true;
      const whoRequestedRooms = new Set(existing.whoRequestedRooms);
      whoRequestedRooms.add(key);
      const nextSession: RrcHubSessionState = { ...existing, whoRequestedRooms };
      const sessionsByHub = new Map(s.sessionsByHub);
      sessionsByHub.set(hub, nextSession);
      const mirror = hub === s.focusedHubHash ? mirrorFromSession(hub, nextSession) : {};
      return { sessionsByHub, ...mirror };
    });
    return added;
  },

  releaseWhoRequested: (room, hubHash) => {
    set((s) =>
      mutateHubSession(s, hubHash, (session) => ({
        ...session,
        whoRequestedRooms: dropMatchingWhoKeys(session.whoRequestedRooms, room),
      })),
    );
  },

  consumeWhoTranscriptSlot: (room, hubHash) => {
    let show = false;
    set((s) => {
      const hub = hubHash !== undefined ? normHub(hubHash) : s.focusedHubHash;
      if (!hub) return {};
      const existing = s.sessionsByHub.get(hub);
      if (!existing) return {};
      const key = rrcRoomMatchKey(room);
      if (!key) return {};
      const forceRooms = existing.whoTranscriptForceRooms ?? new Set<string>();
      const force = [...forceRooms].some((k) => rrcRoomsMatch(k, room));
      if (!force && !shouldShowRrcWhoTranscript(existing.whoTranscriptShownRooms, room)) {
        return {};
      }
      show = true;
      const whoTranscriptShownRooms = new Set(existing.whoTranscriptShownRooms);
      whoTranscriptShownRooms.add(key);
      const whoTranscriptForceRooms = dropMatchingWhoKeys(forceRooms, room);
      const nextSession: RrcHubSessionState = {
        ...existing,
        whoTranscriptShownRooms,
        whoTranscriptForceRooms,
      };
      const sessionsByHub = new Map(s.sessionsByHub);
      sessionsByHub.set(hub, nextSession);
      const mirror = hub === s.focusedHubHash ? mirrorFromSession(hub, nextSession) : {};
      return { sessionsByHub, ...mirror };
    });
    return show;
  },

  reserveWhoTranscriptForce: (room, hubHash) => {
    set((s) => {
      const hub = hubHash !== undefined ? normHub(hubHash) : s.focusedHubHash;
      if (!hub) return {};
      const existing = s.sessionsByHub.get(hub);
      if (!existing) return {};
      const key = rrcRoomMatchKey(room);
      if (!key) return {};
      const whoTranscriptForceRooms = new Set(existing.whoTranscriptForceRooms ?? []);
      whoTranscriptForceRooms.add(key);
      const nextSession: RrcHubSessionState = { ...existing, whoTranscriptForceRooms };
      const sessionsByHub = new Map(s.sessionsByHub);
      sessionsByHub.set(hub, nextSession);
      const mirror = hub === s.focusedHubHash ? mirrorFromSession(hub, nextSession) : {};
      return { sessionsByHub, ...mirror };
    });
  },

  hasWhoTranscriptForce: (room, hubHash) => {
    const s = get();
    const hub = hubHash !== undefined ? normHub(hubHash) : s.focusedHubHash;
    if (!hub) return false;
    const forceRooms = s.sessionsByHub.get(hub)?.whoTranscriptForceRooms;
    if (!forceRooms) return false;
    return [...forceRooms].some((k) => rrcRoomsMatch(k, room));
  },

  releaseWhoTranscriptForce: (room, hubHash) => {
    set((s) =>
      mutateHubSession(s, hubHash, (session) => ({
        ...session,
        whoTranscriptForceRooms: dropMatchingWhoKeys(
          session.whoTranscriptForceRooms ?? new Set<string>(),
          room,
        ),
      })),
    );
  },

  markWhoReplyPending: (room, hubHash) => {
    set((s) => {
      const hub = hubHash !== undefined ? normHub(hubHash) : s.focusedHubHash;
      if (!hub) return {};
      const existing = s.sessionsByHub.get(hub);
      if (!existing) return {};
      const key = rrcRoomMatchKey(room);
      if (!key) return {};
      if (existing.whoReplyPendingRooms?.has(key)) return {};
      const whoReplyPendingRooms = new Set(existing.whoReplyPendingRooms ?? []);
      whoReplyPendingRooms.add(key);
      const nextSession: RrcHubSessionState = { ...existing, whoReplyPendingRooms };
      const sessionsByHub = new Map(s.sessionsByHub);
      sessionsByHub.set(hub, nextSession);
      const mirror = hub === s.focusedHubHash ? mirrorFromSession(hub, nextSession) : {};
      return { sessionsByHub, ...mirror };
    });
  },

  clearWhoReplyPending: (room, hubHash) => {
    set((s) =>
      mutateHubSession(s, hubHash, (session) => ({
        ...session,
        whoReplyPendingRooms: dropMatchingWhoKeys(
          session.whoReplyPendingRooms ?? new Set<string>(),
          room,
        ),
      })),
    );
  },

  hasWhoReplyPending: (room, hubHash) => {
    const s = get();
    const hub = hubHash !== undefined ? normHub(hubHash) : s.focusedHubHash;
    if (!hub) return false;
    const pending = s.sessionsByHub.get(hub)?.whoReplyPendingRooms;
    if (!pending) return false;
    return [...pending].some((k) => rrcRoomsMatch(k, room));
  },
}));
