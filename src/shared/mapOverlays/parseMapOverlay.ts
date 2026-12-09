/**
 * Safe-subset parsers for local GeoJSON and KML → FeatureCollection.
 * Rejects XXE-ish XML constructs and does not fetch network hrefs.
 */

import {
  MAP_OVERLAY_MAX_BYTES,
  type MapOverlayFeature,
  type MapOverlayFeatureCollection,
  type MapOverlayFormat,
  type MapOverlayGeometry,
  type MapOverlayPosition,
  sanitizeOverlayName,
} from './types';

export class MapOverlayParseError extends Error {
  readonly code: 'too_large' | 'empty' | 'malformed' | 'unsafe_xml' | 'unsupported';

  constructor(code: MapOverlayParseError['code'], message?: string) {
    super(message ?? code);
    this.name = 'MapOverlayParseError';
    this.code = code;
  }
}

const UNSAFE_XML_RE = /<!DOCTYPE\b|<!ENTITY\b|\bSYSTEM\s+["']|\bPUBLIC\s+["']/i;

export function assertOverlayByteBudget(text: string, maxBytes = MAP_OVERLAY_MAX_BYTES): void {
  const bytes = new TextEncoder().encode(text).byteLength;
  if (bytes > maxBytes) {
    throw new MapOverlayParseError('too_large', `Overlay exceeds ${maxBytes} bytes`);
  }
}

/** Reject DTD / entity constructs that enable XXE-style expansion. */
export function assertSafeKmlXml(text: string): void {
  if (UNSAFE_XML_RE.test(text)) {
    throw new MapOverlayParseError('unsafe_xml', 'DOCTYPE or ENTITY declarations are not allowed');
  }
}

export function mapOverlayFormatFromName(fileName: string): MapOverlayFormat | null {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.geojson') || lower.endsWith('.json')) return 'geojson';
  if (lower.endsWith('.kml')) return 'kml';
  if (lower.endsWith('.kmz')) return 'kmz';
  return null;
}

export function mapOverlayDisplayName(fileName: string): string {
  const base = fileName.replace(/\.(geojson|json|kml|kmz)$/i, '');
  return sanitizeOverlayName(base || fileName);
}

function isFiniteNumber(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n);
}

function asPosition(raw: unknown): MapOverlayPosition | null {
  if (!Array.isArray(raw) || raw.length < 2) return null;
  const lon: unknown = raw[0];
  const lat: unknown = raw[1];
  if (!isFiniteNumber(lon) || !isFiniteNumber(lat)) return null;
  if (lon < -180 || lon > 180 || lat < -90 || lat > 90) return null;
  const alt: unknown = raw[2];
  if (raw.length >= 3 && isFiniteNumber(alt)) return [lon, lat, alt];
  return [lon, lat];
}

function asPositionRing(raw: unknown): MapOverlayPosition[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const out: MapOverlayPosition[] = [];
  for (const p of raw) {
    const pos = asPosition(p);
    if (!pos) return null;
    out.push(pos);
  }
  return out;
}

const MAX_GEOMETRY_DEPTH = 16;

function sanitizeGeometry(raw: unknown, depth = 0): MapOverlayGeometry | null {
  if (depth > MAX_GEOMETRY_DEPTH || typeof raw !== 'object' || raw === null) return null;
  const g = raw as Record<string, unknown>;
  const type = g.type;
  if (typeof type !== 'string') return null;
  switch (type) {
    case 'Point': {
      const coordinates = asPosition(g.coordinates);
      return coordinates ? { type, coordinates } : null;
    }
    case 'MultiPoint':
    case 'LineString': {
      const coordinates = asPositionRing(g.coordinates);
      return coordinates ? { type, coordinates } : null;
    }
    case 'MultiLineString':
    case 'Polygon': {
      if (!Array.isArray(g.coordinates)) return null;
      const coordinates: MapOverlayPosition[][] = [];
      for (const ring of g.coordinates) {
        const parsed = asPositionRing(ring);
        if (!parsed) return null;
        coordinates.push(parsed);
      }
      return { type, coordinates };
    }
    case 'MultiPolygon': {
      if (!Array.isArray(g.coordinates)) return null;
      const coordinates: MapOverlayPosition[][][] = [];
      for (const poly of g.coordinates) {
        if (!Array.isArray(poly)) return null;
        const rings: MapOverlayPosition[][] = [];
        for (const ring of poly) {
          const parsed = asPositionRing(ring);
          if (!parsed) return null;
          rings.push(parsed);
        }
        coordinates.push(rings);
      }
      return { type, coordinates };
    }
    case 'GeometryCollection': {
      if (!Array.isArray(g.geometries)) return null;
      const geometries: MapOverlayGeometry[] = [];
      for (const child of g.geometries) {
        const parsed = sanitizeGeometry(child, depth + 1);
        if (!parsed) return null;
        geometries.push(parsed);
      }
      return { type, geometries };
    }
    default:
      return null;
  }
}

function featureFromGeometry(
  geometry: MapOverlayGeometry,
  properties: Record<string, unknown> | null,
): MapOverlayFeature {
  return { type: 'Feature', properties, geometry };
}

function sanitizeFeature(raw: unknown): MapOverlayFeature | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const f = raw as Record<string, unknown>;
  if (f.type !== 'Feature') return null;
  const geometry = f.geometry == null ? null : sanitizeGeometry(f.geometry);
  if (f.geometry != null && geometry == null) return null;
  const properties =
    f.properties == null
      ? null
      : typeof f.properties === 'object' && !Array.isArray(f.properties)
        ? (f.properties as Record<string, unknown>)
        : null;
  return { type: 'Feature', properties, geometry };
}

export function parseGeoJsonToFeatureCollection(text: string): MapOverlayFeatureCollection {
  assertOverlayByteBudget(text);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    throw new MapOverlayParseError('malformed', 'Invalid JSON');
  }
  if (typeof parsed !== 'object' || parsed === null) {
    throw new MapOverlayParseError('malformed', 'GeoJSON root must be an object');
  }
  const root = parsed as Record<string, unknown>;
  if (root.type === 'FeatureCollection') {
    if (!Array.isArray(root.features)) {
      throw new MapOverlayParseError('malformed', 'FeatureCollection.features must be an array');
    }
    const features: MapOverlayFeature[] = [];
    for (const item of root.features) {
      const feature = sanitizeFeature(item);
      if (!feature) throw new MapOverlayParseError('malformed', 'Invalid Feature in collection');
      features.push(feature);
    }
    if (features.length === 0) throw new MapOverlayParseError('empty');
    return { type: 'FeatureCollection', features };
  }
  if (root.type === 'Feature') {
    const feature = sanitizeFeature(root);
    if (!feature) throw new MapOverlayParseError('malformed', 'Invalid Feature');
    return { type: 'FeatureCollection', features: [feature] };
  }
  const geometry = sanitizeGeometry(root);
  if (!geometry) throw new MapOverlayParseError('malformed', 'Unsupported GeoJSON type');
  return { type: 'FeatureCollection', features: [featureFromGeometry(geometry, null)] };
}

function decodeXmlText(raw: string): string {
  return raw
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .trim();
}

function unwrapCdata(raw: string): string {
  return raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
}

function isTagNameChar(code: number): boolean {
  return (
    (code >= 65 && code <= 90) || // A-Z
    (code >= 97 && code <= 122) || // a-z
    (code >= 48 && code <= 57) || // 0-9
    code === 95 || // _
    code === 45 || // -
    code === 58 // :
  );
}

/**
 * Linear-time O(N) balanced XML tag block extractor.
 * Matches tags case-insensitively by local/full name without regex backtracking,
 * properly handling nested same-named tags (e.g. nested `<MultiGeometry>`).
 */
function extractTagBlocks(
  xml: string,
  targetTagsLower: ReadonlySet<string>,
  options: { firstOnly?: boolean; maxDepth?: number } = {},
): { tag: string; body: string }[] {
  const { firstOnly = false, maxDepth = MAX_GEOMETRY_DEPTH } = options;
  const results: { tag: string; body: string }[] = [];
  const len = xml.length;
  let pos = 0;
  let activeTag: string | null = null;
  let depth = 0;
  let bodyStart = 0;

  while (pos < len) {
    const lt = xml.indexOf('<', pos);
    if (lt < 0) break;

    if (xml.startsWith('<!--', lt)) {
      const commentEnd = xml.indexOf('-->', lt + 4);
      if (commentEnd < 0) break;
      pos = commentEnd + 3;
      continue;
    }
    if (xml.startsWith('<![CDATA[', lt)) {
      const cdataEnd = xml.indexOf(']]>', lt + 9);
      if (cdataEnd < 0) break;
      pos = cdataEnd + 3;
      continue;
    }

    const gt = xml.indexOf('>', lt + 1);
    if (gt < 0) break;

    let nameStart = lt + 1;
    let isClose = false;
    if (nameStart < gt && xml.charCodeAt(nameStart) === 47) {
      // '/'
      isClose = true;
      nameStart += 1;
    }

    let nameEnd = nameStart;
    while (nameEnd < gt && isTagNameChar(xml.charCodeAt(nameEnd))) {
      nameEnd += 1;
    }

    if (nameEnd > nameStart) {
      const nextChar = nameEnd < gt ? xml.charCodeAt(nameEnd) : 62;
      // Ensure tag boundary (whitespace, '/', or '>').
      const validBoundary =
        nameEnd === gt ||
        nextChar === 32 ||
        nextChar === 9 ||
        nextChar === 10 ||
        nextChar === 13 ||
        nextChar === 47;
      if (validBoundary) {
        const rawName = xml.slice(nameStart, nameEnd).toLowerCase();
        const colon = rawName.lastIndexOf(':');
        const localName = colon >= 0 ? rawName.slice(colon + 1) : rawName;
        const isSelfClosing = !isClose && gt > nameEnd && xml.charCodeAt(gt - 1) === 47;

        if (activeTag === null) {
          if (!isClose && !isSelfClosing && targetTagsLower.has(localName)) {
            activeTag = localName;
            depth = 1;
            bodyStart = gt + 1;
          }
        } else if (localName === activeTag) {
          if (isClose) {
            depth -= 1;
            if (depth === 0) {
              results.push({ tag: activeTag, body: xml.slice(bodyStart, lt) });
              activeTag = null;
              if (firstOnly) return results;
            }
          } else if (!isSelfClosing) {
            if (depth >= maxDepth) {
              // Bail out of pathologically deep nesting without stack overflow.
              activeTag = null;
              depth = 0;
            } else {
              depth += 1;
            }
          }
        }
      }
    }

    pos = gt + 1;
  }

  return results;
}

const NAME_TAG_SET = new Set(['name']);
const COORDINATES_TAG_SET = new Set(['coordinates']);
const MULTI_GEOMETRY_TAG_SET = new Set(['multigeometry']);
const CHILD_GEOMETRY_TAG_SET = new Set(['point', 'linestring', 'polygon', 'multigeometry']);
const POINT_TAG_SET = new Set(['point']);
const LINESTRING_TAG_SET = new Set(['linestring']);
const POLYGON_TAG_SET = new Set(['polygon']);
const OUTER_BOUNDARY_TAG_SET = new Set(['outerboundaryis']);
const INNER_BOUNDARY_TAG_SET = new Set(['innerboundaryis']);
const LINEAR_RING_TAG_SET = new Set(['linearring']);
const HREF_TAG_SET = new Set(['href']);
const PLACEMARK_TAG_SET = new Set(['placemark']);

function firstTagBody(xml: string, tagSet: ReadonlySet<string>): string | null {
  return extractTagBlocks(xml, tagSet, { firstOnly: true })[0]?.body ?? null;
}

function firstNameTagText(body: string): string | null {
  const raw = firstTagBody(body, NAME_TAG_SET);
  if (!raw) return null;
  return decodeXmlText(unwrapCdata(raw).replace(/<[^>]+>/g, ' '));
}

function parseCoordinateTuples(text: string): MapOverlayPosition[] {
  const out: MapOverlayPosition[] = [];
  for (const token of text.trim().split(/\s+/)) {
    if (!token) continue;
    const parts = token.split(',');
    if (parts.length < 2) {
      throw new MapOverlayParseError('malformed', 'Invalid KML coordinates');
    }
    const lonRaw = parts[0]?.trim() ?? '';
    const latRaw = parts[1]?.trim() ?? '';
    // Reject empty fields before Number() — Number('') is 0 and would pass isFinite.
    if (!lonRaw || !latRaw) {
      throw new MapOverlayParseError('malformed', 'Empty KML coordinate field');
    }
    const lon = Number(lonRaw);
    const lat = Number(latRaw);
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) {
      throw new MapOverlayParseError('malformed', 'Non-numeric KML coordinates');
    }
    if (lon < -180 || lon > 180 || lat < -90 || lat > 90) {
      throw new MapOverlayParseError('malformed', 'KML coordinates out of range');
    }
    if (parts.length >= 3) {
      const altRaw = parts[2]?.trim() ?? '';
      if (altRaw && Number.isFinite(Number(altRaw))) {
        out.push([lon, lat, Number(altRaw)]);
        continue;
      }
    }
    out.push([lon, lat]);
  }
  if (out.length === 0) throw new MapOverlayParseError('malformed', 'Empty KML coordinates');
  return out;
}

function coordinatesFromBlock(block: string): MapOverlayPosition[] {
  const raw = firstTagBody(block, COORDINATES_TAG_SET);
  if (!raw) throw new MapOverlayParseError('malformed', 'Missing KML coordinates');
  return parseCoordinateTuples(decodeXmlText(unwrapCdata(raw)));
}

function requireIndexed<T>(items: readonly T[], index: number, message: string): T {
  const value = items[index];
  if (value === undefined) throw new MapOverlayParseError('malformed', message);
  return value;
}

function parseKmlGeometry(block: string, depth = 0): MapOverlayGeometry | null {
  if (depth > MAX_GEOMETRY_DEPTH) return null;

  // MultiGeometry must win before Point/LineString so nested children are not truncated.
  const multiBody = firstTagBody(block, MULTI_GEOMETRY_TAG_SET);
  if (multiBody !== null) {
    const geometries: MapOverlayGeometry[] = [];
    for (const child of extractTagBlocks(multiBody, CHILD_GEOMETRY_TAG_SET)) {
      const parsed = parseKmlGeometryByTag(child.tag, child.body, depth + 1);
      if (parsed) geometries.push(parsed);
    }
    if (geometries.length === 0) return null;
    if (geometries.length === 1) {
      return requireIndexed(geometries, 0, 'Empty MultiGeometry');
    }
    return { type: 'GeometryCollection', geometries };
  }

  const pointBody = firstTagBody(block, POINT_TAG_SET);
  if (pointBody !== null) {
    return parseKmlGeometryByTag('point', pointBody, depth);
  }

  const lineBody = firstTagBody(block, LINESTRING_TAG_SET);
  if (lineBody !== null) {
    return parseKmlGeometryByTag('linestring', lineBody, depth);
  }

  const polygonBody = firstTagBody(block, POLYGON_TAG_SET);
  if (polygonBody !== null) {
    return parseKmlGeometryByTag('polygon', polygonBody, depth);
  }

  return null;
}

function parseKmlGeometryByTag(
  tagLower: string,
  body: string,
  depth: number,
): MapOverlayGeometry | null {
  if (depth > MAX_GEOMETRY_DEPTH) return null;
  if (tagLower === 'multigeometry') {
    const geometries: MapOverlayGeometry[] = [];
    for (const child of extractTagBlocks(body, CHILD_GEOMETRY_TAG_SET)) {
      const parsed = parseKmlGeometryByTag(child.tag, child.body, depth + 1);
      if (parsed) geometries.push(parsed);
    }
    if (geometries.length === 0) return null;
    if (geometries.length === 1) {
      return requireIndexed(geometries, 0, 'Empty MultiGeometry');
    }
    return { type: 'GeometryCollection', geometries };
  }
  if (tagLower === 'point') {
    return {
      type: 'Point',
      coordinates: requireIndexed(coordinatesFromBlock(body), 0, 'Empty Point coordinates'),
    };
  }
  if (tagLower === 'linestring') {
    return { type: 'LineString', coordinates: coordinatesFromBlock(body) };
  }
  if (tagLower === 'polygon') {
    const outerBoundary = firstTagBody(body, OUTER_BOUNDARY_TAG_SET);
    const outerRing = firstTagBody(outerBoundary ?? body, LINEAR_RING_TAG_SET);
    if (outerRing === null) return null;
    const rings: MapOverlayPosition[][] = [coordinatesFromBlock(outerRing)];
    for (const inner of extractTagBlocks(body, INNER_BOUNDARY_TAG_SET)) {
      const ringBody = firstTagBody(inner.body, LINEAR_RING_TAG_SET);
      if (ringBody !== null) rings.push(coordinatesFromBlock(ringBody));
    }
    return { type: 'Polygon', coordinates: rings };
  }
  return null;
}

function assertNoNetworkKml(text: string): void {
  if (/<NetworkLink\b/i.test(text)) {
    throw new MapOverlayParseError('unsupported', 'NetworkLink is not supported');
  }
  // Reject remote hrefs strictly within individual <href>...</href> tags — never span across
  // sibling tags (like <description> URLs) and never backtrack quadratically on unclosed tags.
  for (const href of extractTagBlocks(text, HREF_TAG_SET)) {
    if (/https?:\/\//i.test(unwrapCdata(href.body))) {
      throw new MapOverlayParseError('unsupported', 'network href is not supported');
    }
  }
}

/**
 * Parse a safe KML subset: Document/Folder/Placemark with Point, LineString, Polygon, MultiGeometry.
 * NetworkLink / remote href / GroundOverlay are rejected or ignored per v1 non-goals.
 */
export function parseKmlToGeoJson(text: string): MapOverlayFeatureCollection {
  assertOverlayByteBudget(text);
  assertSafeKmlXml(text);
  assertNoNetworkKml(text);
  const features: MapOverlayFeature[] = [];
  for (const placemark of extractTagBlocks(text, PLACEMARK_TAG_SET)) {
    const geometry = parseKmlGeometry(placemark.body);
    if (!geometry) continue;
    const name = firstNameTagText(placemark.body);
    features.push(
      featureFromGeometry(geometry, name ? { name: sanitizeOverlayName(name, name) } : null),
    );
  }
  if (features.length === 0) {
    throw new MapOverlayParseError('empty', 'No drawable Placemarks found');
  }
  return { type: 'FeatureCollection', features };
}

export function kmlDocumentName(text: string, fallback: string): string {
  try {
    assertSafeKmlXml(text);
  } catch {
    return sanitizeOverlayName(fallback);
  }
  const docName = firstNameTagText(text);
  return sanitizeOverlayName(docName ?? fallback, fallback);
}

export function parseMapOverlayText(
  text: string,
  format: 'geojson' | 'kml',
): MapOverlayFeatureCollection {
  if (format === 'geojson') return parseGeoJsonToFeatureCollection(text);
  return parseKmlToGeoJson(text);
}
