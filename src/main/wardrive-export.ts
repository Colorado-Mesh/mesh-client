import type { WardriveSessionSummary } from '../shared/hobbyistGapsContracts';
import type { WardriveRecordPacketInput, WardriveTrackPoint } from '../shared/wardriveTypes';
import { formatGpxTracks, type GpxTrackPoint } from './gpxExportFormat';

function escapeCsv(value: string): string {
  if (/[",\n\r]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

export function wardriveTrackToGpx(
  session: WardriveSessionSummary,
  points: readonly WardriveTrackPoint[],
): string {
  const gpxPoints: GpxTrackPoint[] = points.map((p) => ({
    node_id: 0,
    latitude: p.lat,
    longitude: p.lon,
    recorded_at: p.recordedAt,
    name: session.label,
  }));
  return formatGpxTracks(gpxPoints, { creator: 'mesh-client wardrive' });
}

export function wardriveToGeoJson(
  session: WardriveSessionSummary,
  points: readonly WardriveTrackPoint[],
  packets: readonly WardriveRecordPacketInput[],
): string {
  const lineCoords = points
    .filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lon))
    .map((p) => [p.lon, p.lat]);
  const features: Record<string, unknown>[] = [];
  if (lineCoords.length >= 2) {
    features.push({
      type: 'Feature',
      properties: {
        kind: 'meshClientWardriveTrack',
        sessionId: session.id,
        label: session.label,
        identityId: session.identityId,
        startedAt: session.startedAt,
        endedAt: session.endedAt,
      },
      geometry: { type: 'LineString', coordinates: lineCoords },
    });
  }
  for (const pkt of packets) {
    if (pkt.lat == null || pkt.lon == null) continue;
    features.push({
      type: 'Feature',
      properties: {
        kind: 'meshClientWardrivePacket',
        recordedAt: pkt.recordedAt,
        protocol: pkt.protocol,
        source: pkt.source,
        portLabel: pkt.portLabel,
        fromNodeId: pkt.fromNodeId,
        snr: pkt.snr,
        rssi: pkt.rssi,
      },
      geometry: { type: 'Point', coordinates: [pkt.lon, pkt.lat] },
    });
  }
  return JSON.stringify({ type: 'FeatureCollection', features }, null, 2);
}

export function wardriveSessionsToCsv(sessions: readonly WardriveSessionSummary[]): string {
  const header =
    'id,identity_id,label,started_at,ended_at,packet_count,node_count,rf_count,mqtt_count';
  const lines = sessions.map((s) =>
    [
      escapeCsv(s.id),
      escapeCsv(s.identityId),
      escapeCsv(s.label),
      String(s.startedAt),
      s.endedAt == null ? '' : String(s.endedAt),
      String(s.packetCount),
      String(s.nodeCount),
      String(s.rfCount),
      String(s.mqttCount),
    ].join(','),
  );
  return `${header}\n${lines.join('\n')}\n`;
}

export function wardriveTrackToCsv(points: readonly WardriveTrackPoint[]): string {
  const header = 'recorded_at,lat,lon,alt_m,accuracy_m';
  const lines = points.map((p) =>
    [
      String(p.recordedAt),
      String(p.lat),
      String(p.lon),
      p.altM == null ? '' : String(p.altM),
      p.accuracyM == null ? '' : String(p.accuracyM),
    ].join(','),
  );
  return `${header}\n${lines.join('\n')}\n`;
}
