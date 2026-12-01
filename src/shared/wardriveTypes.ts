import type { WardriveSessionId, WardriveSessionSummary } from './hobbyistGapsContracts';
import type { MeshProtocol } from './meshProtocol';

export type WardriveExportFormat = 'gpx' | 'geojson' | 'csv' | 'zip';

/** True when lat/lon is a finite WGS84 position (GPX and GeoJSON both require the range). */
export function isValidWardriveLatLon(lat: unknown, lon: unknown): boolean {
  return (
    typeof lat === 'number' &&
    typeof lon === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= -90 &&
    lat <= 90 &&
    lon >= -180 &&
    lon <= 180
  );
}

export interface WardriveStartOptions {
  label?: string;
  identityId?: string;
}

export interface WardriveTrackPoint {
  recordedAt: number;
  lat: number;
  lon: number;
  altM?: number | null;
  accuracyM?: number | null;
}

export interface WardriveRecordPointInput {
  sessionId: WardriveSessionId;
  point: WardriveTrackPoint;
}

export interface WardriveRecordPacketInput {
  sessionId: WardriveSessionId;
  recordedAt: number;
  lat?: number | null;
  lon?: number | null;
  protocol: MeshProtocol;
  source: 'rf' | 'mqtt';
  portLabel?: string;
  fromNodeId?: number | null;
  snr?: number | null;
  rssi?: number | null;
  packetId?: number | null;
  hopsAway?: number | null;
  payloadPreview?: string;
}

export interface WardriveSessionDetail extends WardriveSessionSummary {
  track: WardriveTrackPoint[];
}
