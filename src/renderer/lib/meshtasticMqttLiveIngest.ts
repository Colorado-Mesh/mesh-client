import { readMeshtasticMqttSettingsFromStorage } from './meshtasticMqttSettingsStorage';
import type { MeshProtocol } from './types';

/**
 * Meshtastic MQTT may stay connected while the MeshCore tab is active (dual-mode).
 * Ingest live MQTT node/chat updates when Meshtastic is the active tab, or when an
 * RF radio is connected so dual-mode users still merge MQTT with live RF state.
 * MeshCore-only users without a Meshtastic radio should not accumulate Meshtastic
 * MQTT traffic in SQLite/UI while on the MeshCore tab — keep the socket, gate ingest.
 */
export function shouldIngestMeshtasticMqttLive(
  storedProtocol: MeshProtocol,
  hasRfDevice: boolean,
): boolean {
  return storedProtocol === 'meshtastic' || hasRfDevice;
}

/** Auto-launch Meshtastic MQTT when Meshtastic is the stored tab or auto-connect is enabled. */
export function shouldAutoLaunchMeshtasticMqtt(storedProtocol: MeshProtocol): boolean {
  if (storedProtocol === 'meshtastic') return true;
  return readMeshtasticMqttSettingsFromStorage().autoLaunch;
}

/**
 * Keep an established Meshtastic MQTT socket across protocol tabs.
 * Disconnect only via explicit user disconnect or hiding Meshtastic in App → Protocols.
 * Live SQLite/UI writes still follow {@link shouldIngestMeshtasticMqttLive}.
 *
 * Args kept for call-site compatibility with the former tab/RF policy.
 */
export function shouldMaintainMeshtasticMqttConnection(
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- API compatibility
  storedProtocol: MeshProtocol,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- API compatibility
  hasRfDevice: boolean,
): boolean {
  return true;
}
