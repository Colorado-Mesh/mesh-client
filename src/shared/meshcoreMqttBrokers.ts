/** US LetsMesh broker (WebSocket TLS on 443). */
export const LETSMESH_HOST_US = 'mqtt-us-v1.letsmesh.net';
/** EU LetsMesh broker (WebSocket TLS on 443). */
export const LETSMESH_HOST_EU = 'mqtt-eu-v1.letsmesh.net';
/** MeshMapper broker (WebSocket TLS on 443). Canonical host is `.net` (wiki / working TLS). */
export const MESHMAPPER_HOST = 'mqtt.meshmapper.net';
/**
 * Legacy MeshMapper hostname (TLS alert on `.cc` SNI). Migrated to {@link MESHMAPPER_HOST} on load.
 * Still treated as a device-signing host so mid-session JWT paths do not break before rewrite.
 */
export const MESHMAPPER_HOST_LEGACY_CC = 'mqtt.meshmapper.cc';
/** Colorado Mesh broker (WebSocket TLS on 443). */
export const COLORADO_MESH_HOST = 'mqtt.meshcore.coloradomesh.org';
/** Waev broker (WebSocket TLS on 443, JWT auth; `/mqtt` websocket path). */
export const WAEV_HOST = 'mqtt.waev.app';
/** Meshat.se MeshCore broker (WebSocket TLS on 443, JWT auth; `/mqtt` websocket path). */
export const MESHATSE_HOST = 'meshcore-mqtt.meshat.se';
/** MeshCore Canada primary broker (WebSocket TLS on 443, JWT auth; `/mqtt` websocket path). */
export const MESHCORE_CA_HOST_PRIMARY = 'mqtt1.meshcore.ca';
/** MeshCore Canada backup broker (WebSocket TLS on 443, JWT auth; `/mqtt` websocket path). */
export const MESHCORE_CA_HOST_BACKUP = 'mqtt2.meshcore.ca';
/** EastMesh AU broker (WebSocket TLS on 443, JWT auth; `/mqtt` websocket path). */
export const EASTMESH_HOST = 'mqtt2.eastmesh.au';
/** RF Lab broker (WebSocket TLS on 443, JWT auth; `/mqtt` websocket path). */
export const RFLAB_HOST = 'mqtt.rflab.io';
/** Chicagoland Mesh broker (WebSocket TLS on 443, JWT auth; `/mqtt` websocket path). */
export const CHIMESH_HOST = 'mqtt.chimesh.org';

/**
 * All device-signing MQTT brokers (WebSocket TLS on 443, JWT auth) mapped to their required
 * WebSocket path. Single source of truth for both the host allowlist ({@link isLetsMeshSettings})
 * and the expected `wsPath` ({@link deviceSigningWsPathForHost}) so the two never drift.
 */
const DEVICE_SIGNING_HOST_WS_PATHS: Record<string, '/ws' | '/mqtt'> = {
  [LETSMESH_HOST_US]: '/ws',
  [LETSMESH_HOST_EU]: '/ws',
  [MESHMAPPER_HOST]: '/ws',
  [MESHMAPPER_HOST_LEGACY_CC]: '/ws',
  [COLORADO_MESH_HOST]: '/ws',
  [WAEV_HOST]: '/mqtt',
  [MESHATSE_HOST]: '/mqtt',
  [MESHCORE_CA_HOST_PRIMARY]: '/mqtt',
  [MESHCORE_CA_HOST_BACKUP]: '/mqtt',
  [EASTMESH_HOST]: '/mqtt',
  [RFLAB_HOST]: '/mqtt',
  [CHIMESH_HOST]: '/mqtt',
};

const DEVICE_SIGNING_HOSTS = new Set(Object.keys(DEVICE_SIGNING_HOST_WS_PATHS));

export function isLetsMeshSettings(server: string): boolean {
  return DEVICE_SIGNING_HOSTS.has(server.trim());
}

/** Required WebSocket path for a device-signing broker host, or null when host is not device-signing. */
export function deviceSigningWsPathForHost(server: string): '/ws' | '/mqtt' | null {
  return DEVICE_SIGNING_HOST_WS_PATHS[server.trim()] ?? null;
}

/** Rewrite legacy MeshMapper `.cc` host to the canonical `.net` broker. */
export function migrateMeshmapperServerHost(server: string): string {
  return server.trim() === MESHMAPPER_HOST_LEGACY_CC ? MESHMAPPER_HOST : server;
}
