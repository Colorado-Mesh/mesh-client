import { describe, expect, it } from 'vitest';

import {
  wardriveSessionsToCsv,
  wardriveToGeoJson,
  wardriveTrackToCsv,
  wardriveTrackToGpx,
} from './wardrive-export';

describe('wardrive-export', () => {
  const session = {
    id: 's1',
    identityId: 'id-1',
    label: 'Drive',
    startedAt: 1_700_000_000_000,
    endedAt: 1_700_000_360_000,
    packetCount: 2,
    nodeCount: 1,
    rfCount: 2,
    mqttCount: 0,
  };

  const points = [
    { recordedAt: 1_700_000_000_000, lat: 39.7, lon: -104.9 },
    { recordedAt: 1_700_000_100_000, lat: 39.71, lon: -104.89 },
  ];

  it('emits GPX, GeoJSON, and CSV', () => {
    const gpx = wardriveTrackToGpx(session, points);
    expect(gpx).toContain('<gpx');
    expect(gpx).toContain('39.7');
    const geo = wardriveToGeoJson(session, points, []);
    expect(geo).toContain('LineString');
    expect(wardriveSessionsToCsv([session])).toContain('Drive');
    expect(wardriveTrackToCsv(points)).toContain('39.7');
  });
});
