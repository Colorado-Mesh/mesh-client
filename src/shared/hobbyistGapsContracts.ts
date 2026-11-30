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

/** Reserved for main-owned device backup file ops; renderer-only backup may leave unused. */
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
  nodes: '/api/v1/nodes',
  messages: '/api/v1/messages',
  send: '/api/v1/messages/send',
  events: '/api/v1/events',
} as const;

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
/** Failed Basic-auth attempts (HTTP + WebSocket upgrades) allowed per rolling minute. */
export const LOCAL_API_AUTH_FAILURE_LIMIT_PER_MIN = 30;
/** Minimum password length when saving Local API credentials. */
export const LOCAL_API_PASSWORD_MIN_LENGTH = 12;

export const LOCAL_API_BRIDGE_CHANNELS = {
  sendRequest: 'localApi:bridgeSendRequest',
  sendResponse: 'localApi:bridgeSendResponse',
  pushEvent: 'localApi:bridgePushEvent',
  /** Renderer reports the focused tab's identity so /nodes and /messages read only its rows. */
  focus: 'localApi:bridgeFocus',
  /** Main → renderer Local API status (enabled / listening / auth). */
  status: 'localApi:status',
} as const;

/** The identity the focused tab shows; `null` until the renderer reports one. */
export interface LocalApiFocus {
  identityId: string;
  protocol: MeshProtocol;
}

export interface LocalApiStoredCredentials {
  userId: string;
  password: string;
}

export interface LocalApiSendBody {
  text: string;
  channel?: number;
  toNode?: number | null;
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
