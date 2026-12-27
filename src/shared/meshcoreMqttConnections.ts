/**
 * MeshCore MQTT multi-connection contract (chat broker + publish-only analyzer feeds).
 *
 * The chat connection is bidirectional (subscribe + chat publish); every other connection is a
 * publish-only packet-analyzer feed. Keeping the limits here lets main and renderer agree without
 * importing each other.
 */

export type MeshcoreMqttConnectionRole = 'chat' | 'feed';

/** A refresh belongs to a single request, even if chat or a feed reuses its connection id. */
export interface MeshcoreMqttTokenRefreshEvent {
  connectionId: string;
  serverHost: string;
  requestId: number;
  publicKey?: string;
}

/** Synthetic connection id for the single chat broker. */
export const MESHCORE_MQTT_CHAT_CONNECTION_ID = 'chat';

/**
 * Hard cap on simultaneous MeshCore MQTT sockets. The chat broker occupies one slot, so a user can
 * run up to ten analyzer feeds / observer sessions at once (matching the built-in analyzer list).
 */
export const MAX_MESHCORE_MQTT_CONNECTIONS = 11;

/** Bounds the renderer-supplied connection id (and the per-feed clientId setting key). */
export const MESHCORE_MQTT_CONNECTION_ID_MAX_LENGTH = 64;

/** Saved publish-feed limit (allows keeping extra custom/backup brokers alongside the 10 active slots). */
export const MAX_MESHCORE_MQTT_PUBLISH_FEEDS = 14;

/** Enabled publish feeds / observer sessions allowed while the chat broker holds the eleventh slot. */
export const MAX_MESHCORE_MQTT_ENABLED_PUBLISH_FEEDS = MAX_MESHCORE_MQTT_CONNECTIONS - 1;
