/**
 * MeshCore MQTT multi-connection contract (chat broker + publish-only analyzer feeds).
 *
 * The chat connection is bidirectional (subscribe + chat publish); every other connection is a
 * publish-only packet-analyzer feed. Keeping the limits here lets main and renderer agree without
 * importing each other.
 */

export type MeshcoreMqttConnectionRole = 'chat' | 'feed';

/** Synthetic connection id for the single chat broker. */
export const MESHCORE_MQTT_CHAT_CONNECTION_ID = 'chat';

/**
 * Hard cap on simultaneous MeshCore MQTT sockets. The chat broker occupies one slot and the
 * built-in analyzer presets (8) each get a publish-only slot.
 */
export const MAX_MESHCORE_MQTT_CONNECTIONS = 9;

/** Bounds the renderer-supplied connection id (and the per-feed clientId setting key). */
export const MESHCORE_MQTT_CONNECTION_ID_MAX_LENGTH = 64;

/** Saved publish-feed limit (8 matches the number of built-in MeshCore broker presets). */
export const MAX_MESHCORE_MQTT_PUBLISH_FEEDS = 8;

/** Enabled publish feeds allowed while the chat broker holds its own slot. */
export const MAX_MESHCORE_MQTT_ENABLED_PUBLISH_FEEDS = MAX_MESHCORE_MQTT_CONNECTIONS - 1;
