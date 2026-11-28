import type { WardriveSessionId, WardriveSessionSummary } from './hobbyistGapsContracts';
import type { MeshProtocol } from './meshProtocol';

export type WardriveExportFormat = 'gpx' | 'geojson' | 'csv' | 'zip';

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
