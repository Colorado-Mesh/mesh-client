import { describe, expect, it } from 'vitest';

import {
  assertOverlayByteBudget,
  assertSafeKmlXml,
  kmlDocumentName,
  mapOverlayDisplayName,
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

describe('GeoJSON geometry normalization and validation errors', () => {
  it('normalizes every supported geometry shape and sanitizes properties', () => {
    const geometries = [
      { type: 'Point', coordinates: [1, 2, 3] },
      { type: 'Point', coordinates: [1, 2, 'bad'] },
      {
        type: 'MultiPoint',
        coordinates: [
          [1, 2],
          [3, 4],
        ],
      },
      {
        type: 'LineString',
        coordinates: [
          [1, 2],
          [3, 4],
        ],
      },
      { type: 'MultiLineString', coordinates: [[[1, 2]], [[3, 4]]] },
      {
        type: 'Polygon',
        coordinates: [
          [
            [1, 2],
            [3, 4],
            [5, 6],
            [1, 2],
          ],
        ],
      },
      {
        type: 'MultiPolygon',
        coordinates: [
          [
            [
              [1, 2],
              [3, 4],
              [1, 2],
            ],
          ],
          [
            [
              [5, 6],
              [7, 8],
              [5, 6],
            ],
          ],
        ],
      },
      {
        type: 'GeometryCollection',
        geometries: [{ type: 'Point', coordinates: [1, 2] }],
      },
    ];
    for (const geometry of geometries) {
      const fc = parseGeoJsonToFeatureCollection(JSON.stringify(geometry));
      expect(fc.features).toHaveLength(1);
      expect(fc.features[0]?.properties).toBeNull();
    }
    const collection = parseGeoJsonToFeatureCollection(
      JSON.stringify({
        type: 'FeatureCollection',
        features: [{ type: 'Feature', properties: [] }],
      }),
    );
    expect(collection.features[0]?.properties).toBeNull();
    expect(collection.features[0]?.geometry).toBeNull();
  });

  it('rejects malformed roots, features, collections, and coordinates', () => {
    const malformed = [
      'null',
      '[]',
      JSON.stringify({ type: 'Unknown' }),
      JSON.stringify({ type: 'FeatureCollection' }),
      JSON.stringify({ type: 'FeatureCollection', features: [] }),
      JSON.stringify({ type: 'FeatureCollection', features: [null] }),
      JSON.stringify({ type: 'Feature', geometry: { type: 'Unknown' } }),
      JSON.stringify({ type: 'Point', coordinates: [1] }),
      JSON.stringify({ type: 'Point', coordinates: [181, 0] }),
      JSON.stringify({ type: 'Point', coordinates: [0, 91] }),
      JSON.stringify({ type: 'MultiPoint', coordinates: [] }),
      JSON.stringify({ type: 'MultiPoint', coordinates: [[1, 'bad']] }),
      JSON.stringify({ type: 'MultiLineString', coordinates: [[[1, 2]], null] }),
      JSON.stringify({ type: 'MultiLineString', coordinates: 'nope' }),
      JSON.stringify({ type: 'MultiPolygon', coordinates: [[[[1, 2]], null]] }),
      JSON.stringify({ type: 'MultiPolygon', coordinates: [null] }),
      JSON.stringify({ type: 'MultiPolygon', coordinates: 'nope' }),
      JSON.stringify({
        type: 'GeometryCollection',
        geometries: [{ type: 'Point', coordinates: [1, 2] }, { type: 'Unknown' }],
      }),
      JSON.stringify({ type: 'GeometryCollection', geometries: 'nope' }),
    ];
    for (const text of malformed) {
      expect(() => parseGeoJsonToFeatureCollection(text), text).toThrow(MapOverlayParseError);
    }
  });

  it('checks KML safety and derives display names', () => {
    assertSafeKmlXml('<kml><Placemark/></kml>');
    expect(() => {
      assertSafeKmlXml('<!ENTITY x SYSTEM "file:///etc/passwd">');
    }).toThrow(MapOverlayParseError);
    expect(mapOverlayDisplayName('trail.GeoJSON')).toBe('trail');
    expect(mapOverlayDisplayName('zone.kml')).toBe('zone');
    expect(mapOverlayDisplayName('.json')).toBe('.json');
  });
});

describe('KML geometry validation and document names', () => {
  it('parses multi geometry single child, inner polygon rings, and ignores comments/missing geometry', () => {
    const inner = `<kml><!-- comment --><Document><name><![CDATA[  Trail &amp; Ridge  ]]></name>
      <Placemark><name>Single &lt;one&gt;</name><MultiGeometry><Point><coordinates>1,2,3</coordinates></Point></MultiGeometry></Placemark>
      <Placemark><name>Hole</name><Polygon><outerBoundaryIs><LinearRing><coordinates>0,0 0,1 1,1 0,0</coordinates></LinearRing></outerBoundaryIs>
        <innerBoundaryIs><LinearRing><coordinates>0.1,0.1 0.1,0.2 0.2,0.2 0.1,0.1</coordinates></LinearRing></innerBoundaryIs>
      </Polygon></Placemark>
      <Placemark><name>No geometry</name></Placemark>
      <Placemark><Point><coordinates>1,2,bad</coordinates></Point></Placemark>
    </Document></kml>`;
    const fc = parseKmlToGeoJson(inner);
    expect(fc.features).toHaveLength(3);
    expect(fc.features[0]?.geometry).toEqual({ type: 'Point', coordinates: [1, 2, 3] });
    expect(fc.features[0]?.properties).toEqual({ name: 'Single <one>' });
    expect(fc.features[1]?.geometry).toEqual({
      type: 'Polygon',
      coordinates: [
        [
          [0, 0],
          [0, 1],
          [1, 1],
          [0, 0],
        ],
        [
          [0.1, 0.1],
          [0.1, 0.2],
          [0.2, 0.2],
          [0.1, 0.1],
        ],
      ],
    });
    expect(fc.features[2]?.properties).toBeNull();
    expect(fc.features[2]?.geometry).toEqual({ type: 'Point', coordinates: [1, 2] });
    expect(kmlDocumentName(inner, 'fallback')).toBe('Trail & Ridge');
    expect(kmlDocumentName('<kml><Document><name>Doc</name></Document></kml>', 'fallback')).toBe(
      'Doc',
    );
    expect(kmlDocumentName('<kml><Document></Document></kml>', 'fallback')).toBe('fallback');
    expect(kmlDocumentName('<!DOCTYPE x>', 'fallback')).toBe('fallback');
  });

  it('rejects invalid KML coordinates, missing coordinates, empty documents, and unsafe XML', () => {
    const bad = [
      '<kml><Placemark><Point><coordinates>1</coordinates></Point></Placemark></kml>',
      '<kml><Placemark><Point><coordinates>a,2</coordinates></Point></Placemark></kml>',
      '<kml><Placemark><Point><coordinates>181,2</coordinates></Point></Placemark></kml>',
      '<kml><Placemark><Point><coordinates>1,91</coordinates></Point></Placemark></kml>',
      '<kml><Placemark><Point></Point></Placemark></kml>',
      '<kml><Placemark><Polygon></Polygon></Placemark></kml>',
      '<kml><Placemark><LineString><coordinates>   </coordinates></LineString></Placemark></kml>',
      '<kml></kml>',
      '<kml><Placemark><name>No coordinates</name><LineString></LineString></Placemark></kml>',
    ];
    for (const text of bad) {
      expect(() => parseKmlToGeoJson(text), text).toThrow(MapOverlayParseError);
    }
  });
});
