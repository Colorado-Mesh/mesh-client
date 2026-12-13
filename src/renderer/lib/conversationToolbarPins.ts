import { errLikeToLogString } from './errLikeToLogString';

/**
 * Customizable conversation quick-action bar shared by Chat and Rooms.
 * Always-visible controls (Catch up, search, starred, mute) are not stored here.
 */
export const CONVERSATION_TOOLBAR_PINS_STORAGE_KEY = 'mesh-client:conversationToolbarPins';

/** Actions the user can pin or leave in the overflow menu. */
export const CONVERSATION_TOOLBAR_ACTION_IDS = [
  'jumpToDate',
  'storeForward',
  'reachCheck',
  'export',
  'wordFilter',
  'globalSearch',
  'markUnread',
  'pin',
  'archive',
  'showArchived',
  'clearDm',
  'weather',
  'roomDetails',
  'leaveRoom',
  'manageRoom',
  'removeFromRooms',
] as const;

export type ConversationToolbarActionId = (typeof CONVERSATION_TOOLBAR_ACTION_IDS)[number];

export type ConversationToolbarSurface = 'chat' | 'rooms';

/** Surfaces each action may appear on. */
const CONVERSATION_TOOLBAR_ACTION_SURFACES: Readonly<
  Record<ConversationToolbarActionId, readonly ConversationToolbarSurface[]>
> = {
  jumpToDate: ['chat', 'rooms'],
  storeForward: ['chat'],
  reachCheck: ['chat'],
  export: ['chat', 'rooms'],
  wordFilter: ['chat', 'rooms'],
  globalSearch: ['chat', 'rooms'],
  markUnread: ['chat', 'rooms'],
  pin: ['chat', 'rooms'],
  archive: ['chat', 'rooms'],
  showArchived: ['chat', 'rooms'],
  clearDm: ['chat'],
  weather: ['chat', 'rooms'],
  roomDetails: ['rooms'],
  leaveRoom: ['rooms'],
  manageRoom: ['rooms'],
  removeFromRooms: ['rooms'],
};

/**
 * Default pins match today's Chat toolbar order. Room-only actions are included so Rooms
 * shows details / leave without requiring a first-run customize step.
 */
export const DEFAULT_CONVERSATION_TOOLBAR_PINS: readonly ConversationToolbarActionId[] = [
  'jumpToDate',
  'storeForward',
  'reachCheck',
  'export',
  'wordFilter',
  'globalSearch',
  'markUnread',
  'pin',
  'archive',
  'showArchived',
  'clearDm',
  'weather',
  'roomDetails',
  'leaveRoom',
];

const ACTION_ID_SET: ReadonlySet<string> = new Set(CONVERSATION_TOOLBAR_ACTION_IDS);

function isActionId(value: unknown): value is ConversationToolbarActionId {
  return typeof value === 'string' && ACTION_ID_SET.has(value);
}

/** Drops unknown ids and duplicates; keeps order. Empty list is allowed (everything in …). */
export function sanitizeConversationToolbarPins(value: unknown): ConversationToolbarActionId[] {
  if (!Array.isArray(value)) return [...DEFAULT_CONVERSATION_TOOLBAR_PINS];
  const pins: ConversationToolbarActionId[] = [];
  for (const entry of value) {
    if (!isActionId(entry) || pins.includes(entry)) continue;
    pins.push(entry);
  }
  return pins;
}

export function readConversationToolbarPins(): ConversationToolbarActionId[] {
  try {
    const raw = localStorage.getItem(CONVERSATION_TOOLBAR_PINS_STORAGE_KEY);
    if (raw == null) return [...DEFAULT_CONVERSATION_TOOLBAR_PINS];
    return sanitizeConversationToolbarPins(JSON.parse(raw));
  } catch (e) {
    console.debug('[conversationToolbarPins] read ' + errLikeToLogString(e));
    return [...DEFAULT_CONVERSATION_TOOLBAR_PINS];
  }
}

export function writeConversationToolbarPins(
  pins: readonly ConversationToolbarActionId[],
): boolean {
  try {
    localStorage.setItem(CONVERSATION_TOOLBAR_PINS_STORAGE_KEY, JSON.stringify(pins));
    return true;
  } catch (e) {
    console.debug('[conversationToolbarPins] write ' + errLikeToLogString(e));
    return false;
  }
}

/** Adds or removes `id`. Pin order is append-on-add. */
export function toggleConversationToolbarPin(
  pins: readonly ConversationToolbarActionId[],
  id: ConversationToolbarActionId,
): ConversationToolbarActionId[] {
  if (pins.includes(id)) return pins.filter((p) => p !== id);
  return [...pins, id];
}

/** Whether this action may render on the given surface. */
export function conversationToolbarActionApplies(
  id: ConversationToolbarActionId,
  surface: ConversationToolbarSurface,
): boolean {
  return CONVERSATION_TOOLBAR_ACTION_SURFACES[id].includes(surface);
}

/** Pins that apply to `surface`, in pin order. */
export function pinnedActionsForSurface(
  pins: readonly ConversationToolbarActionId[],
  surface: ConversationToolbarSurface,
): ConversationToolbarActionId[] {
  return pins.filter((id) => conversationToolbarActionApplies(id, surface));
}

/** Overflow candidates: applicable actions not currently pinned. */
export function overflowActionsForSurface(
  pins: readonly ConversationToolbarActionId[],
  surface: ConversationToolbarSurface,
): ConversationToolbarActionId[] {
  const pinned = new Set(pins);
  return CONVERSATION_TOOLBAR_ACTION_IDS.filter(
    (id) => conversationToolbarActionApplies(id, surface) && !pinned.has(id),
  );
}
