/**
 * Waypoint payload for Meshtastic MQTT publishing. One definition shared by the renderer API
 * types, the preload bridge, the main IPC handler, and the envelope builder so the IPC contract
 * cannot drift between them.
 */
export interface MeshtasticWaypointInput {
  id: number;
  latitudeI: number;
  longitudeI: number;
  name: string;
  description?: string;
  icon?: number;
  lockedTo?: number;
  expire?: number;
  geofenceRadius?: number;
  boundingBox?: {
    longitudeWestI: number;
    latitudeSouthI: number;
    longitudeEastI: number;
    latitudeNorthI: number;
  };
  notifyOnEnter?: boolean;
  notifyOnExit?: boolean;
  notifyFavoritesOnly?: boolean;
}
