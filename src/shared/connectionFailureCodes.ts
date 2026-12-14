/**
 * Stable connection failure code → troubleshooter cause id maps.
 * Shared so the connection troubleshooter and help-topic helpers use one table.
 */

/** Cause ids the connection troubleshooter can name (keep in sync with TROUBLESHOOTER_CAUSE_COPY). */
export const REQUIRED_HELP_CONNECTION_CAUSES = [
  'ble_adapter_missing',
  'ble_helper_unavailable',
  'ble_pairing_required',
  'ble_peripheral_in_use',
  'ble_scan_busy',
  'ble_mac_conflict',
  'ble_bond_recovery',
  'ble_unsupported',
  'ble_dbus_unreachable',
  'pairing_failed',
  'connect_timeout',
  'serial_permission',
  'serial_no_device',
  'tcp_port_refused',
  'tcp_host_unreachable',
  'tcp_subnet_mismatch',
  'mdns_unresolved',
  'sibling_port_open',
  'udp_port_in_use',
  'serial_held_by_other_protocol',
  'serial_dual_port',
  'rnsd_external_running',
  'reconnect_exhausted',
  'mqtt_auth_failed',
  'mqtt_tls_failed',
  'mqtt_broker_unreachable',
  'mqtt_broker_error',
] as const;

export type ConnectionFailureCauseId = (typeof REQUIRED_HELP_CONNECTION_CAUSES)[number];

const MQTT_AUTH_RE =
  /not authori[sz]ed|bad user ?name or password|authentication|connack.*\b[45]\b/i;
const MQTT_TLS_RE = /certificate|self[- ]signed|\btls\b|\bssl\b|handshake/i;
const MQTT_UNREACHABLE_RE =
  /ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|getaddrinfo|timed out|timeout/i;

/** Classify a broker error message (mqtt.js / Node socket text) into an MQTT cause id. */
export function mqttCauseForError(message: string): ConnectionFailureCauseId {
  if (MQTT_AUTH_RE.test(message)) return 'mqtt_auth_failed';
  if (MQTT_TLS_RE.test(message)) return 'mqtt_tls_failed';
  if (MQTT_UNREACHABLE_RE.test(message)) return 'mqtt_broker_unreachable';
  return 'mqtt_broker_error';
}

/** Sidecar GATT codes (`src/main/gatt-sidecar-proxy.ts`) → cause ids. */
export const GATT_CODE_CAUSE: Readonly<Partial<Record<string, ConnectionFailureCauseId>>> = {
  adapter_missing: 'ble_adapter_missing',
  sidecar_unavailable: 'ble_helper_unavailable',
  sidecar_not_running: 'ble_helper_unavailable',
  pairing_required: 'ble_pairing_required',
  peripheral_in_use: 'ble_peripheral_in_use',
  scan_busy: 'ble_scan_busy',
  mac_conflict: 'ble_mac_conflict',
  rnode_bond_recovery: 'ble_bond_recovery',
  connect_timeout: 'connect_timeout',
  authentication_failed: 'pairing_failed',
  unsupported: 'ble_unsupported',
};

/** Preflight check codes (`src/shared/connectionPreflight.ts`) → cause ids. */
export const PREFLIGHT_CODE_CAUSE: Readonly<Partial<Record<string, ConnectionFailureCauseId>>> = {
  serial_device_not_accessible: 'serial_permission',
  serial_group_missing: 'serial_permission',
  dbus_unreachable: 'ble_dbus_unreachable',
  no_serial_devices: 'serial_no_device',
  tcp_port_refused: 'tcp_port_refused',
  tcp_host_unreachable: 'tcp_host_unreachable',
  tcp_connect_error: 'tcp_host_unreachable',
  tcp_subnet_mismatch: 'tcp_subnet_mismatch',
  mdns_unresolved: 'mdns_unresolved',
  sibling_port_open: 'sibling_port_open',
  udp_port_in_use: 'udp_port_in_use',
  adapter_missing: 'ble_adapter_missing',
  sidecar_not_running: 'ble_helper_unavailable',
  sidecar_unavailable: 'ble_helper_unavailable',
  adapter_unavailable: 'ble_adapter_missing',
  ble_adapter_unavailable: 'ble_adapter_missing',
};

export function causeIdFromGattCode(code: string): ConnectionFailureCauseId | null {
  return GATT_CODE_CAUSE[code] ?? null;
}

export function causeIdFromPreflightCode(code: string): ConnectionFailureCauseId | null {
  return PREFLIGHT_CODE_CAUSE[code] ?? null;
}
