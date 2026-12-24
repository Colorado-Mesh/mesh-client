import { describe, expect, it } from 'vitest';

import {
  COLORADO_MESH_ALLOWED_IATAS,
  suggestColoradoMeshIata,
  unsupportedColoradoMeshIata,
} from './coloradoMeshIata';
import type { MeshcoreIataAirport } from './meshcoreMqttIataCatalog';

const SAMPLE_AIRPORTS: MeshcoreIataAirport[] = [
  {
    code: 'DEN',
    name: 'Denver International Airport',
    city: 'Denver',
    lat: 39.8607,
    lon: -104.6854,
  },
  {
    code: 'FNL',
    name: 'Northern Colorado Regional',
    city: 'Loveland',
    lat: 40.5833,
    lon: -105.0833,
  },
  {
    code: 'COS',
    name: 'Colorado Springs Airport',
    city: 'Colorado Springs',
    lat: 38.8004,
    lon: -104.7033,
  },
  { code: 'HDN', name: 'Yampa Valley Airport', city: 'Hayden', lat: 40.4845, lon: -107.2209 },
  { code: 'WBU', name: 'Boulder Municipal', city: 'Boulder', lat: 40.0374, lon: -105.2311 },
  {
    code: 'BJC',
    name: 'Rocky Mountain Metropolitan',
    city: 'Broomfield',
    lat: 39.9122,
    lon: -105.1072,
  },
  { code: 'APA', name: 'Centennial Airport', city: 'Centennial', lat: 39.7333, lon: -104.9833 },
  { code: 'GXY', name: 'Weld County', city: 'Greeley', lat: 40.4167, lon: -104.7 },
  { code: 'SEA', name: 'Seattle-Tacoma', city: 'Seattle', lat: 47.4489, lon: -122.3094 },
];

describe('coloradoMeshIata', () => {
  it.each(COLORADO_MESH_ALLOWED_IATAS)('accepts Colorado Mesh region code %s', (code) => {
    expect(unsupportedColoradoMeshIata(`meshcore/${code}`)).toBeNull();
    expect(unsupportedColoradoMeshIata(`meshcore/${code.toLowerCase()}`)).toBeNull();
  });

  it('accepts test and ignores empty or malformed prefixes', () => {
    expect(unsupportedColoradoMeshIata('meshcore/test')).toBeNull();
    expect(unsupportedColoradoMeshIata('')).toBeNull();
    expect(unsupportedColoradoMeshIata('meshcore')).toBeNull();
    expect(unsupportedColoradoMeshIata('meshcore/#')).toBeNull();
  });

  it('flags valid IATA codes outside Colorado Mesh allowlist', () => {
    expect(unsupportedColoradoMeshIata('meshcore/WBU')).toBe('WBU');
    expect(unsupportedColoradoMeshIata('meshcore/wbu')).toBe('WBU');
    expect(unsupportedColoradoMeshIata('meshcore/SEA')).toBe('SEA');
  });

  it.each([
    ['WBU', 'DEN'],
    ['BJC', 'DEN'],
    ['APA', 'DEN'],
    ['GXY', 'FNL'],
  ])('suggests %s -> %s for nearby Colorado airports', (picked, expected) => {
    expect(suggestColoradoMeshIata(picked, SAMPLE_AIRPORTS)).toBe(expected);
  });

  it('returns null for distant airports, allowed codes, or unknown codes', () => {
    expect(suggestColoradoMeshIata('SEA', SAMPLE_AIRPORTS)).toBeNull();
    expect(suggestColoradoMeshIata('DEN', SAMPLE_AIRPORTS)).toBeNull();
    expect(suggestColoradoMeshIata('ZZZ', SAMPLE_AIRPORTS)).toBeNull();
  });
});
