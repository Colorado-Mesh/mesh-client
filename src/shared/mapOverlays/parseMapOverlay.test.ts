import { describe, expect, it } from 'vitest';

import {
  assertOverlayByteBudget,
  assertSafeKmlXml,
  mapOverlayFormatFromName,
  MapOverlayParseError,
  parseGeoJsonToFeatureCollection,
  parseKmlToGeoJson,
  parseMapOverlayText,
} from './parseMapOverlay';

const SAMPLE_GEOJSON = JSON.stringify({
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      properties: { name: 'HQ' },
      geometry: { type: 'Point', coordinates: [-105.0, 39.7] },
    },
  ],
});

const SAMPLE_KML = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>Trail</name>
    <Placemark>
      <name>Start</name>
      <Point><coordinates>-105.0,39.7,0</coordinates></Point>
    </Placemark>
    <Placemark>
      <name>Path</name>
      <LineString>
        <coordinates>
          -105.0,39.7,0
          -105.1,39.8,0
        </coordinates>
      </LineString>
    </Placemark>
    <Placemark>
      <name>Zone</name>
      <Polygon>
        <outerBoundaryIs>
          <LinearRing>
            <coordinates>
              -105.0,39.7,0
              -105.0,39.8,0
              -105.1,39.8,0
              -105.0,39.7,0
            </coordinates>
          </LinearRing>
        </outerBoundaryIs>
      </Polygon>
    </Placemark>
  </Document>
</kml>`;

describe('mapOverlayFormatFromName', () => {
  it('detects geojson/kml/kmz extensions', () => {
    expect(mapOverlayFormatFromName('a.geojson')).toBe('geojson');
    expect(mapOverlayFormatFromName('a.JSON')).toBe('geojson');
    expect(mapOverlayFormatFromName('a.kml')).toBe('kml');
    expect(mapOverlayFormatFromName('a.kmz')).toBe('kmz');
    expect(mapOverlayFormatFromName('a.txt')).toBeNull();
  });
});

describe('parseGeoJsonToFeatureCollection', () => {
  it('parses a FeatureCollection fixture', () => {
    const fc = parseGeoJsonToFeatureCollection(SAMPLE_GEOJSON);
    expect(fc.features).toHaveLength(1);
    expect(fc.features[0]?.geometry?.type).toBe('Point');
  });

  it('wraps a bare Feature', () => {
    const fc = parseGeoJsonToFeatureCollection(
      JSON.stringify({
        type: 'Feature',
        properties: null,
        geometry: { type: 'Point', coordinates: [1, 2] },
      }),
    );
    expect(fc.features).toHaveLength(1);
  });

  it('rejects malformed JSON', () => {
    expect(() => parseGeoJsonToFeatureCollection('{')).toThrow(MapOverlayParseError);
  });

  it('rejects oversize payloads via the shared byte budget', () => {
    expect(() => {
      assertOverlayByteBudget('abcd', 3);
    }).toThrow(/exceeds/);
    expect(() => {
      assertOverlayByteBudget('ab', 3);
    }).not.toThrow();
  });
});

describe('parseKmlToGeoJson', () => {
  it('parses Point, LineString, and Polygon placemarks', () => {
    const fc = parseKmlToGeoJson(SAMPLE_KML);
    expect(fc.features.map((f) => f.geometry?.type).sort()).toEqual([
      'LineString',
      'Point',
      'Polygon',
    ]);
  });

  it('rejects DOCTYPE / ENTITY (XXE-ish) payloads', () => {
    const evil = `<?xml version="1.0"?>
<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>
<kml><Placemark><Point><coordinates>0,0</coordinates></Point></Placemark></kml>`;
    expect(() => {
      assertSafeKmlXml(evil);
    }).toThrow(/DOCTYPE|ENTITY|unsafe/i);
    expect(() => parseKmlToGeoJson(evil)).toThrow(MapOverlayParseError);
  });

  it('rejects NetworkLink and http href (no network KML in v1)', () => {
    const network = `<kml><NetworkLink><Link><href>https://example.com/a.kml</href></Link></NetworkLink></kml>`;
    expect(() => parseKmlToGeoJson(network)).toThrow(/NetworkLink|network|unsupported/i);
    const href = `<kml><Placemark><Style><IconStyle><Icon><href>https://example.com/i.png</href></Icon></IconStyle></Style>
      <Point><coordinates>0,0</coordinates></Point></Placemark></kml>`;
    expect(() => parseKmlToGeoJson(href)).toThrow(/network|unsupported/i);
  });

  it('keeps both Point and LineString inside MultiGeometry', () => {
    const kml = `<kml><Placemark><name>Both</name><MultiGeometry>
      <Point><coordinates>-105.0,39.7,0</coordinates></Point>
      <LineString><coordinates>-105.0,39.7 -105.1,39.8</coordinates></LineString>
    </MultiGeometry></Placemark></kml>`;
    const fc = parseKmlToGeoJson(kml);
    expect(fc.features).toHaveLength(1);
    const geom = fc.features[0]?.geometry;
    expect(geom?.type).toBe('GeometryCollection');
    if (geom?.type === 'GeometryCollection') {
      expect(geom.geometries.map((g) => g.type).sort()).toEqual(['LineString', 'Point']);
    }
  });

  it('rejects empty required lon/lat fields instead of coercing to zero', () => {
    const missingLat = `<kml><Placemark><Point><coordinates>-105.0,</coordinates></Point></Placemark></kml>`;
    expect(() => parseKmlToGeoJson(missingLat)).toThrow(/Empty KML coordinate field|malformed/i);
  });

  it('allows local icon href followed by https URL in description while rejecting remote href (MAP-08)', () => {
    const localKmzKml = `<kml><Document>
      <Style id="s"><IconStyle><Icon><href>files/pin.png</href></Icon></IconStyle></Style>
      <Placemark>
        <name><![CDATA[Mt. Evans]]></name>
        <description>See https://example.com/trail for notes</description>
        <Point><coordinates>-105.6438,39.5883,4348</coordinates></Point>
      </Placemark>
    </Document></kml>`;
    const fc = parseKmlToGeoJson(localKmzKml);
    expect(fc.features).toHaveLength(1);
    expect(fc.features[0]?.properties?.name).toBe('Mt. Evans');

    const remoteCdataHref = `<kml><Placemark><Style><IconStyle><Icon><href><![CDATA[https://evil.example/a.png]]></href></Icon></IconStyle></Style><Point><coordinates>0,0</coordinates></Point></Placemark></kml>`;
    expect(() => parseKmlToGeoJson(remoteCdataHref)).toThrow(/network|unsupported/i);
  });

  it('preserves siblings after a nested MultiGeometry (MAP-08)', () => {
    const nested = `<kml><Placemark><name>Nested</name><MultiGeometry>
      <MultiGeometry>
        <Point><coordinates>-105.0,39.7</coordinates></Point>
        <Point><coordinates>-105.1,39.8</coordinates></Point>
      </MultiGeometry>
      <LineString><coordinates>-105.0,39.7 -105.2,39.9</coordinates></LineString>
    </MultiGeometry></Placemark></kml>`;
    const fc = parseKmlToGeoJson(nested);
    expect(fc.features).toHaveLength(1);
    const geom = fc.features[0]?.geometry;
    expect(geom?.type).toBe('GeometryCollection');
    if (geom?.type === 'GeometryCollection') {
      expect(geom.geometries).toHaveLength(2);
      expect(geom.geometries[0]?.type).toBe('GeometryCollection');
      expect(geom.geometries[1]?.type).toBe('LineString');
    }
  });

  it('handles 100 KB of repeated unclosed KML tags in linear time without ReDoS (MAP-08)', () => {
    const unclosedHrefs =
      '<href>'.repeat(18_000) +
      '<Placemark><Point><coordinates>-105,39</coordinates></Point></Placemark>';
    const start1 = performance.now();
    expect(parseKmlToGeoJson(unclosedHrefs).features).toHaveLength(1);
    expect(performance.now() - start1).toBeLessThan(500);

    const unclosedPlacemarks = '<Placemark>'.repeat(10_000);
    const start2 = performance.now();
    expect(() => parseKmlToGeoJson(unclosedPlacemarks)).toThrow(MapOverlayParseError);
    expect(performance.now() - start2).toBeLessThan(500);
  });
});

describe('parseMapOverlayText', () => {
  it('routes by format', () => {
    expect(parseMapOverlayText(SAMPLE_GEOJSON, 'geojson').features).toHaveLength(1);
    expect(parseMapOverlayText(SAMPLE_KML, 'kml').features.length).toBeGreaterThan(0);
  });
});
