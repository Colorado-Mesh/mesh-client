/**
 * Point-in-polygon / circle tests with hysteresis margin for alert sectors.
 */

export interface LatLon {
  lat: number;
  lon: number;
}

export type AlertSectorShape =
  | { kind: 'circle'; center: LatLon; radiusM: number }
  | { kind: 'polygon'; ring: readonly LatLon[] };

/** Rough meters-per-degree at mid latitudes for margin expansion. */
function metersToDeg(lat: number, meters: number): { dLat: number; dLon: number } {
  const dLat = meters / 111_320;
  const cos = Math.cos((lat * Math.PI) / 180);
  const dLon = meters / (111_320 * Math.max(0.2, Math.abs(cos)));
  return { dLat, dLon };
}

function haversineDistanceM(a: LatLon, b: LatLon): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function pointInCircle(point: LatLon, center: LatLon, radiusM: number): boolean {
  if (!(radiusM > 0)) return false;
  return haversineDistanceM(point, center) <= radiusM;
}

/** Ray-casting; ring may be open or closed. */
export function pointInPolygon(point: LatLon, ring: readonly LatLon[]): boolean {
  if (ring.length < 3) return false;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i].lon;
    const yi = ring[i].lat;
    const xj = ring[j].lon;
    const yj = ring[j].lat;
    const intersect =
      yi > point.lat !== yj > point.lat &&
      point.lon < ((xj - xi) * (point.lat - yi)) / (yj - yi + Number.EPSILON) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function pointInSector(point: LatLon, shape: AlertSectorShape, marginM = 0): boolean {
  if (shape.kind === 'circle') {
    const radius = Math.max(0, shape.radiusM + marginM);
    return pointInCircle(point, shape.center, radius);
  }
  if (marginM === 0) return pointInPolygon(point, shape.ring);
  // Expand polygon vertices radially from centroid by margin (approx).
  if (shape.ring.length < 3) return false;
  let cLat = 0;
  let cLon = 0;
  for (const p of shape.ring) {
    cLat += p.lat;
    cLon += p.lon;
  }
  cLat /= shape.ring.length;
  cLon /= shape.ring.length;
  const { dLat, dLon } = metersToDeg(cLat, marginM);
  const expanded = shape.ring.map((p) => {
    const vLat = p.lat - cLat;
    const vLon = p.lon - cLon;
    const len = Math.hypot(vLat, vLon) || 1;
    return {
      lat: p.lat + (vLat / len) * dLat,
      lon: p.lon + (vLon / len) * dLon,
    };
  });
  return pointInPolygon(point, expanded);
}
