/**
 * Meshtastic MQTT multi-connection contract (primary bidirectional broker + publish-only feeds).
 *
 * The primary connection is the existing `MQTTManager` (subscribe + publish). Every other
 * connection is a publish-only uplink feed (for example Liam Cottle's map). Feeds never subscribe,
 * so they cannot ingest, echo, or loop traffic. Limits live here so main and renderer agree.
 */

import { normalizeOptionalMqttConnectionId, resolveMqttConnectTarget } from './mqttConnectionId';

export type MeshtasticMqttConnectionRole = 'primary' | 'feed';

/** Synthetic connection id for the single primary broker. */
export const MESHTASTIC_MQTT_PRIMARY_CONNECTION_ID = 'primary';

/** Bounds the renderer-supplied connection id (and the per-feed clientId setting key). */
export const MESHTASTIC_MQTT_CONNECTION_ID_MAX_LENGTH = 64;

/** Saved uplink-feed limit. */
export const MAX_MESHTASTIC_MQTT_FEEDS = 8;

/** Enabled feeds allowed at once; each is a live socket with its own reconnect timers. */
export const MAX_MESHTASTIC_MQTT_ENABLED_FEEDS = 3;

/**
 * Normalize a renderer-supplied Meshtastic connection id. `null` means "not supplied" so callers
 * keep the legacy single-primary behavior distinct from a targeted feed operation.
 */
export function normalizeOptionalMeshtasticConnectionId(
  value: unknown,
  channel: string,
): string | null {
  return normalizeOptionalMqttConnectionId(
    value,
    channel,
    MESHTASTIC_MQTT_CONNECTION_ID_MAX_LENGTH,
  );
}

/**
 * Validate a Meshtastic `mqtt:connect` role/id pair. Omitting both keeps the legacy primary
 * connection; a feed must never target the primary slot and primary must never target a feed id.
 */
export function resolveMeshtasticConnectTarget(
  value: unknown,
  role: unknown,
): { connectionId: string; role: MeshtasticMqttConnectionRole } {
  return resolveMqttConnectTarget<'primary'>(value, role, {
    defaultId: MESHTASTIC_MQTT_PRIMARY_CONNECTION_ID,
    defaultRole: 'primary',
    maxLength: MESHTASTIC_MQTT_CONNECTION_ID_MAX_LENGTH,
  });
}
