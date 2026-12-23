/**
 * Shared IPC / setting / route constants for the hobbyist-gaps feature pack.
 * Workstreams must import these literals — do not duplicate magic strings.
 */

import type { MeshProtocol } from './meshProtocol';

export const MESH_PROFILE_IPC = {
  list: 'meshProfile:list',
  create: 'meshProfile:create',
  rename: 'meshProfile:rename',
  archive: 'meshProfile:archive',
  setActive: 'meshProfile:setActive',
} as const;

// fallow-ignore-next-line unused-export -- reserved for main-owned backup file ops
export const DEVICE_BACKUP_IPC = {
  exportDialog: 'deviceBackup:exportDialog',
  importDialog: 'deviceBackup:importDialog',
} as const;

export const LOCAL_API_IPC = {
  getStatus: 'localApi:getStatus',
  setEnabled: 'localApi:setEnabled',
  setAuthEnabled: 'localApi:setAuthEnabled',
  setCredentials: 'localApi:setCredentials',
  getListenInfo: 'localApi:getListenInfo',
  forgetCredentials: 'localApi:forgetCredentials',
} as const;

export const WARDRIVE_IPC = {
  start: 'wardrive:start',
  stop: 'wardrive:stop',
  list: 'wardrive:list',
  export: 'wardrive:export',
  getActive: 'wardrive:getActive',
  getTrack: 'wardrive:getTrack',
  recordPoint: 'wardrive:recordPoint',
  recordPacket: 'wardrive:recordPacket',
  clearAll: 'wardrive:clearAll',
} as const;

export type MeshProfileId = string;
export type WardriveSessionId = string;

/** Local API HTTP paths (server + docs/curl share these). */
export const LOCAL_API_ROUTES = {
  health: '/api/v1/health',
  identities: '/api/v1/identities',
  nodes: '/api/v1/nodes',
  messages: '/api/v1/messages',
  send: '/api/v1/messages/send',
  events: '/api/v1/events',
} as const;

export const LOCAL_API_VERSION = 1;

/** app_settings / preference keys used across hobbyist-gap workstreams. */
export const HOBBYIST_SETTING_KEYS = {
  activeMeshProfileId: 'meshProfiles.activeId',
  localApiEnabled: 'localApi.enabled',
  localApiPort: 'localApi.port',
  localApiAuthEnabled: 'localApi.authEnabled',
} as const;

/** Default local API listen port when enabled. */
export const LOCAL_API_DEFAULT_PORT = 18_765;

/** Loopback bind address (not configurable). */
export const LOCAL_API_BIND_HOST = '127.0.0.1';

/** secure_secrets key storing JSON `{ userId, password }` for HTTP Basic auth. */
export const LOCAL_API_SECRET_KEY = 'localApi:basicAuth';

export const LOCAL_API_MAX_BODY_BYTES = 64 * 1024;
export const LOCAL_API_MESSAGES_DEFAULT_LIMIT = 200;
export const LOCAL_API_MESSAGES_MAX_LIMIT = 2000;
/** Max HTTP requests per minute per server instance (localhost clients). */
export const LOCAL_API_HTTP_RATE_LIMIT_PER_MIN = 240;
/** Chat sends accepted per rolling minute; protects the mesh from runaway automation. */
export const LOCAL_API_SEND_RATE_LIMIT_PER_MIN = 30;
/** Failed Basic-auth attempts (HTTP + WebSocket upgrades) allowed per rolling minute. */
export const LOCAL_API_AUTH_FAILURE_LIMIT_PER_MIN = 30;
/** Minimum password length when saving Local API credentials. */
export const LOCAL_API_PASSWORD_MIN_LENGTH = 12;
/** Max inbound event payloads accepted from the renderer per IPC call. */
export const LOCAL_API_MAX_EVENTS_PER_BATCH = 100;
/** Serialized size cap for one WebSocket event frame. */
export const LOCAL_API_EVENT_MAX_BYTES = 64 * 1024;
/** Close WebSocket subscribers whose outbound buffer grows past this (slow clients). */
export const LOCAL_API_WS_MAX_BUFFERED_BYTES = 512 * 1024;
/** Max identity descriptors accepted from the renderer directory report. */
export const LOCAL_API_MAX_IDENTITIES = 64;

export const LOCAL_API_BRIDGE_CHANNELS = {
  sendRequest: 'localApi:bridgeSendRequest',
  sendResponse: 'localApi:bridgeSendResponse',
  /** Renderer publishes typed live events for WebSocket subscribers. */
  publishEvents: 'localApi:bridgePublishEvents',
  /** Renderer reports the focused tab's identity so /nodes and /messages read only its rows. */
  focus: 'localApi:bridgeFocus',
  /** Renderer reports the identity directory and connection summaries for `/identities`. */
  identities: 'localApi:bridgeIdentities',
  /** Main → renderer Local API status (enabled / listening / auth). */
  status: 'localApi:status',
} as const;

/** Error codes returned by the HTTP routes (docs contract tests check these). */
export const LOCAL_API_ERROR_CODES = [
  'invalid_body',
  'invalid_identity',
  'invalid_cursor',
  'identity_not_found',
  'unsupported_target',
  'browser_request_refused',
  'not_found',
  'body_too_large',
  'unsupported_media_type',
  'rate_limited',
  'send_rate_limited',
  'internal_error',
  'send_failed',
  'no_renderer',
  'disconnected',
] as const;

/** The identity the focused tab shows; `null` until the renderer reports one. */
export interface LocalApiFocus {
  identityId: string;
  protocol: MeshProtocol;
}

export interface LocalApiIdentityConnectionSummary {
  status: string;
  mqttStatus: string;
  connectionType: string | null;
}

/** One identity the app currently knows about; `focused` marks the active tab's identity. */
export interface LocalApiIdentityDescriptor {
  identityId: string;
  protocol: MeshProtocol;
  displayName: string | null;
  selfNodeNum: number | null;
  focused: boolean;
  connection: LocalApiIdentityConnectionSummary;
}

export interface LocalApiMessagesQuery {
  limit: number;
  /** Opaque cursor previously returned as `nextCursor`; null for the newest page. */
  cursor: string | null;
}

export interface LocalApiMessagesPage {
  messages: unknown[];
  nextCursor: string | null;
}

export type LocalApiMessagesPageResult =
  { ok: true; page: LocalApiMessagesPage } | { ok: false; error: 'invalid_cursor' };

export interface LocalApiMessageEventData {
  messageId: string;
  /** Previous store id when this event follows a message-id rename, else null. */
  replacesMessageId: string | null;
  senderId: number;
  senderName: string | null;
  to: number | null;
  payload: string;
  channelIndex: number;
  timestamp: number;
  receivedAt: number | null;
  packetId: number | null;
  status: string | null;
  mqttStatus: string | null;
  receivedVia: string | null;
  rxHops: number | null;
  rxSnr: number | null;
  rxRssi: number | null;
  replyTo: string | null;
  replyPreviewText: string | null;
  replyPreviewSender: string | null;
  roomServerId: number | null;
  localOutbound: boolean;
  viaStoreForward: boolean;
  error: string | null;
  meshBeacon: string | null;
}

export interface LocalApiMessageDeletedEventData {
  messageId: string;
}

export interface LocalApiNodeEventData {
  nodeId: number;
  longName: string | null;
  shortName: string | null;
  hwModel: string | null;
  role: number | null;
  lastHeardAt: number | null;
  latitude: number | null;
  longitude: number | null;
  altitude: number | null;
  batteryLevel: number | null;
  voltage: number | null;
  snr: number | null;
  rssi: number | null;
  hopsAway: number | null;
  viaMqtt: boolean | null;
  source: 'rf' | 'mqtt' | null;
  favorited: boolean;
  onRadio: boolean | null;
  reticulumDestinationHash: string | null;
}

export interface LocalApiNodeDeletedEventData {
  nodeId: number;
}

export interface LocalApiConnectionEventData {
  status: string;
  mqttStatus: string;
  connectionType: string | null;
  connectionLoss: boolean;
  reconnectAttempt: number;
}

export interface LocalApiFocusEventData {
  identityId: string | null;
  protocol: MeshProtocol | null;
}

export interface LocalApiIdentitiesChangedEventData {
  identities: LocalApiIdentityDescriptor[];
}

export const LOCAL_API_EVENT_TYPES = [
  'message.added',
  'message.updated',
  'message.deleted',
  'node.updated',
  'node.deleted',
  'connection.updated',
  'focus.changed',
  'identities.changed',
] as const;

export type LocalApiEventType = (typeof LOCAL_API_EVENT_TYPES)[number];

/** Event payload sent from the renderer before main stamps `seq`, `at`, and `type`. */
export type LocalApiRendererEvent =
  | {
      event: 'message.added' | 'message.updated';
      identityId: string;
      protocol: MeshProtocol;
      data: LocalApiMessageEventData;
    }
  | {
      event: 'message.deleted';
      identityId: string;
      protocol: MeshProtocol;
      data: LocalApiMessageDeletedEventData;
    }
  | {
      event: 'node.updated';
      identityId: string;
      protocol: MeshProtocol;
      data: LocalApiNodeEventData;
    }
  | {
      event: 'node.deleted';
      identityId: string;
      protocol: MeshProtocol;
      data: LocalApiNodeDeletedEventData;
    }
  | {
      event: 'connection.updated';
      identityId: string;
      protocol: MeshProtocol;
      data: LocalApiConnectionEventData;
    }
  | {
      event: 'focus.changed';
      identityId: string | null;
      protocol: MeshProtocol | null;
      data: LocalApiFocusEventData;
    }
  | {
      event: 'identities.changed';
      identityId: null;
      protocol: null;
      data: LocalApiIdentitiesChangedEventData;
    };

/** WebSocket event frame: `type: "event"` with a monotonically increasing per-process `seq`. */
export interface LocalApiEventEnvelope {
  type: 'event';
  event: LocalApiEventType;
  seq: number;
  at: number;
  identityId: string | null;
  protocol: MeshProtocol | null;
  data: unknown;
}

export interface LocalApiStoredCredentials {
  userId: string;
  password: string;
}

export interface LocalApiSendBody {
  text: string;
  channel?: number;
  toNode?: number | null;
  /** Optional explicit identity; omit to use the focused tab's identity. */
  identityId?: string;
  /** Reticulum LXMF destination hash (32 hex chars) for direct messages. */
  toDestination?: string;
}

export type LocalApiSendResult =
  | { ok: true; messageId?: string }
  | { ok: false; error: 'disconnected' | 'invalid_body' | 'send_failed' | 'no_renderer' };

export interface MeshProfileRecord {
  id: MeshProfileId;
  name: string;
  createdAt: number;
  notes?: string;
  archived?: boolean;
}

export interface LocalApiStatus {
  enabled: boolean;
  authEnabled: boolean;
  /** True when userid+password are stored (password never returned). */
  credentialsConfigured: boolean;
  listening: boolean;
  host: string;
  port: number;
  /** User id when credentials exist; never includes password. */
  userId: string | null;
}

export interface LocalApiListenInfo {
  host: string;
  port: number;
  enabled: boolean;
  authEnabled: boolean;
  credentialsConfigured: boolean;
  userId: string | null;
}

export interface LocalApiCredentialsInput {
  userId: string;
  password: string;
}

export interface WardriveSessionSummary {
  id: WardriveSessionId;
  identityId: string;
  label: string;
  startedAt: number;
  endedAt: number | null;
  packetCount: number;
  nodeCount: number;
  rfCount: number;
  mqttCount: number;
}
