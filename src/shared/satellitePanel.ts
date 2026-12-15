import type { MeshProtocol } from './meshProtocol';
import { MS_PER_MINUTE, MS_PER_SECOND } from './timeConstants';

export const SATELLITE_PANEL_MAX_JSON_BYTES = 2 * 1024 * 1024;

const COMMAND_ACK_TIMEOUT_MS = 15 * MS_PER_SECOND;
/** Covers MeshCore room login (120 s) and post (sent wait + hop-scaled wait + 120 s) budgets. */
const ROOM_COMMAND_ACK_TIMEOUT_MS = 6 * MS_PER_MINUTE;
const ROOM_ACK_COMMANDS = new Set(['leaveRoom', 'loginRoom', 'postRoom']);

export function satellitePanelCommandAckTimeoutMs(commandType: string): number {
  return ROOM_ACK_COMMANDS.has(commandType) ? ROOM_COMMAND_ACK_TIMEOUT_MS : COMMAND_ACK_TIMEOUT_MS;
}

export type SatellitePanelKind =
  'mapOverview' | 'mapRadar' | 'reticulumMap' | 'chat' | 'rooms' | 'rrc' | 'nomad';

export type SatelliteMapProtocol = 'meshtastic' | 'meshcore' | 'meshcom';
export type SatelliteChatProtocol = MeshProtocol;

export type SatellitePanelSlot =
  | `mapOverview:${SatelliteMapProtocol}`
  | `mapRadar:${SatelliteMapProtocol}`
  | 'reticulumMap'
  | `chat:${SatelliteChatProtocol}`
  | 'rooms'
  | 'rrc'
  | 'nomad';

const MAP_PROTOCOLS: readonly SatelliteMapProtocol[] = ['meshtastic', 'meshcore', 'meshcom'];
const CHAT_PROTOCOLS: readonly SatelliteChatProtocol[] = [
  'meshtastic',
  'meshcore',
  'reticulum',
  'meshcom',
];
const FIXED_SLOTS = ['reticulumMap', 'rooms', 'rrc', 'nomad'] as const;
const COMMAND_TYPE = /^[a-zA-Z][a-zA-Z0-9]{0,63}$/;

export interface SatellitePanelState {
  slot: SatellitePanelSlot;
  open: boolean;
  /** The pop-out page is listening; the main window should publish a full snapshot. */
  ready: boolean;
}

export interface SatellitePanelInit {
  slot: SatellitePanelSlot;
  alwaysOnTop: boolean;
}

export interface SatellitePanelCommand {
  type: string;
  payload?: unknown;
}

export interface SatellitePanelCommandEvent {
  slot: SatellitePanelSlot;
  command: SatellitePanelCommand;
}

export interface SatellitePanelCommandAck {
  ok: boolean;
  error?: string;
}

export interface SatellitePanelCommandAckPayload extends SatellitePanelCommandAck {
  requestId: string;
}

const COMMAND_REQUEST_ID = /^[a-zA-Z0-9_-]{8,64}$/;

export function satelliteCommandRequestId(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const id = (payload as Record<string, unknown>).requestId;
  return typeof id === 'string' && COMMAND_REQUEST_ID.test(id) ? id : null;
}

export function parseSatellitePanelCommandAck(
  value: unknown,
): SatellitePanelCommandAckPayload | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const requestId = satelliteCommandRequestId({ requestId: raw.requestId });
  if (!requestId) return null;
  const error = typeof raw.error === 'string' ? raw.error.slice(0, 240) : undefined;
  return error ? { requestId, ok: raw.ok === true, error } : { requestId, ok: raw.ok === true };
}

export interface SatellitePanelApi {
  /** False in the browser development stub, where no second window can be opened. */
  available: boolean;
  open: (slot: SatellitePanelSlot) => Promise<void>;
  close: (slot: SatellitePanelSlot) => Promise<void>;
  getOpen: () => Promise<SatellitePanelSlot[]>;
  /** Panel data is produced by the main window and only relayed by main. */
  publish: (slot: SatellitePanelSlot, snapshot: unknown) => void;
  onState: (callback: (state: SatellitePanelState) => void) => () => void;
  /** Main window listens for actions taken in a pop-out. */
  onCommand: (callback: (event: SatellitePanelCommandEvent) => void) => () => void;
  init: () => Promise<SatellitePanelInit | null>;
  onSnapshot: (callback: (snapshot: unknown) => void) => () => void;
  command: (command: SatellitePanelCommand) => void;
  /** Pop-out only: await main-window validation for correlated commands (e.g. chat send). */
  commandWithAck?: (command: SatellitePanelCommand) => Promise<SatellitePanelCommandAck>;
  /** Main window only: resolves a pending {@link commandWithAck} in the pop-out. */
  ackCommand: (payload: SatellitePanelCommandAckPayload) => void;
  setAlwaysOnTop: (value: boolean) => Promise<boolean>;
  dock: () => Promise<void>;
}

function isMapProtocol(value: string): value is SatelliteMapProtocol {
  return (MAP_PROTOCOLS as readonly string[]).includes(value);
}

function isChatProtocol(value: string): value is SatelliteChatProtocol {
  return (CHAT_PROTOCOLS as readonly string[]).includes(value);
}

export function parseSatellitePanelSlot(value: unknown): SatellitePanelSlot | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > 64) return null;
  if ((FIXED_SLOTS as readonly string[]).includes(value)) return value as SatellitePanelSlot;
  const parts = value.split(':');
  if (parts.length !== 2) return null;
  const [kind, protocol] = parts;
  if (!kind || !protocol) return null;
  if ((kind === 'mapOverview' || kind === 'mapRadar') && isMapProtocol(protocol)) {
    return `${kind}:${protocol}`;
  }
  if (kind === 'chat' && isChatProtocol(protocol)) return `chat:${protocol}`;
  return null;
}

export function satellitePanelKind(slot: SatellitePanelSlot): SatellitePanelKind {
  const kind = slot.split(':')[0];
  switch (kind) {
    case 'mapOverview':
    case 'mapRadar':
    case 'reticulumMap':
    case 'chat':
    case 'rooms':
    case 'rrc':
    case 'nomad':
      return kind;
    default:
      return 'nomad';
  }
}

export function satellitePanelProtocol(slot: SatellitePanelSlot): MeshProtocol | null {
  const colon = slot.indexOf(':');
  if (colon === -1) {
    if (slot === 'rooms') return 'meshcore';
    if (slot === 'reticulumMap' || slot === 'rrc' || slot === 'nomad') return 'reticulum';
    return null;
  }
  const protocol = slot.slice(colon + 1);
  return isChatProtocol(protocol) || isMapProtocol(protocol) ? protocol : null;
}

/** UTF-8 byte length of the JSON form, or null when the value is not JSON. */
function satelliteJsonByteLength(value: unknown): number | null {
  try {
    const text = JSON.stringify(value);
    if (typeof text !== 'string') return null;
    return new TextEncoder().encode(text).length;
  } catch (e: unknown) {
    console.debug('[shared/satellitePanel] catch:', e instanceof Error ? e.message : String(e));
    return null;
  }
}

export function isSatelliteJsonWithinLimit(
  value: unknown,
  maxBytes = SATELLITE_PANEL_MAX_JSON_BYTES,
): boolean {
  const bytes = satelliteJsonByteLength(value);
  return bytes != null && bytes <= maxBytes;
}

/**
 * A command crossing from a pop-out into main. Shape and JSON size are bounded here;
 * the main window checks the payload fields for the command type it handles.
 */
export function parseSatellitePanelCommand(value: unknown): SatellitePanelCommand | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.type !== 'string' || !COMMAND_TYPE.test(raw.type)) return null;
  const command: SatellitePanelCommand = { type: raw.type };
  if ('payload' in raw) command.payload = raw.payload;
  if (!isSatelliteJsonWithinLimit(command)) return null;
  return command;
}
