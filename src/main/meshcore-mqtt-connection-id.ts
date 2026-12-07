import {
  MESHCORE_MQTT_CHAT_CONNECTION_ID,
  MESHCORE_MQTT_CONNECTION_ID_MAX_LENGTH,
  type MeshcoreMqttConnectionRole,
} from '../shared/meshcoreMqttConnections';
import {
  normalizeOptionalMqttConnectionId,
  resolveMqttConnectTarget,
} from '../shared/mqttConnectionId';

/**
 * Normalize a renderer-supplied MeshCore connection id. `null` means "not supplied" so callers can
 * keep the legacy single-connection behavior distinct from a targeted disconnect.
 */
export function normalizeOptionalMeshcoreConnectionId(
  value: unknown,
  channel: string,
): string | null {
  return normalizeOptionalMqttConnectionId(value, channel, MESHCORE_MQTT_CONNECTION_ID_MAX_LENGTH);
}

/** Connection id defaulting to the chat broker when omitted (token/clientId lookups). */
export function resolveMeshcoreConnectionId(value: unknown, channel: string): string {
  return normalizeOptionalMeshcoreConnectionId(value, channel) ?? MESHCORE_MQTT_CHAT_CONNECTION_ID;
}

/**
 * Validate a `mqtt:connect` role/id pair. Omitting both keeps the legacy chat connection; a feed
 * must never target the chat slot and chat must never target a feed id.
 */
export function resolveMeshcoreConnectTarget(
  value: unknown,
  role: unknown,
): { connectionId: string; role: MeshcoreMqttConnectionRole } {
  return resolveMqttConnectTarget<'chat'>(value, role, {
    defaultId: MESHCORE_MQTT_CHAT_CONNECTION_ID,
    defaultRole: 'chat',
    maxLength: MESHCORE_MQTT_CONNECTION_ID_MAX_LENGTH,
  });
}
