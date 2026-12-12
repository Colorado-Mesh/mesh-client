import { normalizeLastHeardMs } from '@/renderer/lib/nodeStatus';
import type { MeshNode } from '@/renderer/lib/types';

const EARTH_RADIUS_KM = 6371.0088;

export function distanceKm(fromLat: number, fromLon: number, toLat: number, toLon: number): number {
  const dLat = ((toLat - fromLat) * Math.PI) / 180;
  const dLon = ((toLon - fromLon) * Math.PI) / 180;
  const lat1 = (fromLat * Math.PI) / 180;
  const lat2 = (toLat * Math.PI) / 180;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Initial great-circle bearing in degrees, 0 = true north, clockwise. */
export function initialBearingDeg(
  fromLat: number,
  fromLon: number,
  toLat: number,
  toLon: number,
): number {
  const lat1 = (fromLat * Math.PI) / 180;
  const lat2 = (toLat * Math.PI) / 180;
  const dLon = ((toLon - fromLon) * Math.PI) / 180;
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

export type RadarNodeKind = 'companion' | 'repeater' | 'room' | 'sensor';

export interface RadarNode {
  id: number;
  name: string;
  kind: RadarNodeKind;
  bearing: number;
  distanceKm: number;
  /** 0 (centre) … 1 (outer ring), clamped. */
  radius: number;
  /** True when the node is farther than the selected range. */
  clamped: boolean;
  level: 0 | 1 | 2 | 3;
  hops?: number;
  snr?: number;
  lastHeard?: number;
}

export interface RadarNodeOptions {
  rangeKm: number;
  maxNodes: number;
  nowMs?: number;
}

function kindFor(node: MeshNode): RadarNodeKind {
  const model = node.hw_model.toLowerCase();
  if (model.includes('repeater')) return 'repeater';
  if (model.includes('room')) return 'room';
  if (model.includes('sensor')) return 'sensor';
  // Meshtastic stores hardware and role separately; role 2 is a repeater regardless of model.
  if (node.role === 2) return 'repeater';
  return 'companion';
}

/** MeshCore stores epoch seconds while Meshtastic stores milliseconds; normalize to seconds. */
function lastHeardSeconds(lastHeard: number): number {
  const ms = normalizeLastHeardMs(lastHeard);
  return ms > 0 ? Math.floor(ms / 1000) : 0;
}

/** Recency band: 3 = <10 min, 2 = <1 h, 1 = <6 h, 0 = older/unknown. */
function levelFor(lastHeardSec: number, nowSec: number): 0 | 1 | 2 | 3 {
  if (!Number.isFinite(lastHeardSec) || lastHeardSec <= 0) return 0;
  const age = Math.max(0, nowSec - lastHeardSec);
  if (age < 600) return 3;
  if (age < 3600) return 2;
  if (age < 6 * 3600) return 1;
  return 0;
}

export function buildRadarNodes(
  nodes: Iterable<MeshNode>,
  center: { lat: number; lon: number },
  options: RadarNodeOptions,
): RadarNode[] {
  const nowSec = Math.floor((options.nowMs ?? Date.now()) / 1000);
  const range = Math.max(0.1, options.rangeKm);
  const out: RadarNode[] = [];
  for (const node of nodes) {
    if (node.latitude == null || node.longitude == null) continue;
    if (node.latitude === 0 && node.longitude === 0) continue;
    const km = distanceKm(center.lat, center.lon, node.latitude, node.longitude);
    const clamped = km > range;
    const lastHeardSec = lastHeardSeconds(node.last_heard);
    out.push({
      id: node.node_id,
      name:
        node.long_name ||
        node.short_name ||
        `!${(node.node_id >>> 0).toString(16).padStart(8, '0')}`,
      kind: kindFor(node),
      bearing: initialBearingDeg(center.lat, center.lon, node.latitude, node.longitude),
      distanceKm: km,
      radius: Math.min(0.98, km / range),
      clamped,
      level: levelFor(lastHeardSec, nowSec),
      ...(typeof node.hops_away === 'number' ? { hops: node.hops_away } : {}),
      ...(typeof node.snr === 'number' ? { snr: node.snr } : {}),
      ...(lastHeardSec > 0 ? { lastHeard: lastHeardSec } : {}),
    });
  }
  out.sort((a, b) => a.distanceKm - b.distanceKm);
  return out.slice(0, Math.max(1, options.maxNodes));
}

/** Convert a radar node to canvas coordinates; bearing 0 is up. */
export function radarPoint(
  node: RadarNode,
  cx: number,
  cy: number,
  radiusPx: number,
): {
  x: number;
  y: number;
} {
  const angle = ((node.bearing - 90) * Math.PI) / 180;
  return {
    x: cx + Math.cos(angle) * node.radius * radiusPx,
    y: cy + Math.sin(angle) * node.radius * radiusPx,
  };
}

/** Zoom ladder for the radar (smaller = zoomed in). */
export const RADAR_RANGE_STEPS_KM = [1, 2, 5, 10, 20, 50, 100, 200, 500] as const;

/** Next range when zooming: `direction` 1 = in (closer), -1 = out (wider). */
export function nextRadarRange(currentKm: number, direction: 1 | -1): number {
  const steps = RADAR_RANGE_STEPS_KM;
  if (direction === 1) {
    for (const step of [...steps].reverse()) {
      if (step < currentKm) return step;
    }
    return steps[0];
  }
  for (const step of steps) {
    if (step > currentKm) return step;
  }
  return steps[steps.length - 1];
}

/** Pick a round range that contains most nodes, or a fixed user range. */
export function autoRangeKm(nodes: Iterable<{ distanceKm: number }>, fallback = 20): number {
  let max = 0;
  for (const node of nodes) max = Math.max(max, node.distanceKm);
  if (!Number.isFinite(max) || max <= 0) return fallback;
  const targets = [5, 10, 20, 50, 100, 200, 500];
  return targets.find((value) => value >= max) ?? 500;
}

/** Canvas / underlay circle radius for a radar frame (matches MeshRadarView draw). */
export function radarCircleRadiusPx(width: number, height: number): number {
  return Math.max(10, Math.min(width, height) / 2 - 24);
}

/**
 * Web Mercator meters-per-pixel at zoom 0 / equator (256 px tiles).
 * @see https://wiki.openstreetmap.org/wiki/Zoom_levels
 */
const WEB_MERCATOR_MPP_Z0 = 156_543.033_92;

/**
 * Leaflet zoom so `rangeKm` spans `radiusPx` from centre (approximate; Mercator ≠ polar).
 * Clamped to `[0, maxZoom]`.
 */
export function radarRangeToLeafletZoom(
  latitudeDeg: number,
  rangeKm: number,
  radiusPx: number,
  maxZoom = 18,
): number {
  const radius = Math.max(1, radiusPx);
  const rangeM = Math.max(100, rangeKm * 1000);
  const metersPerPixel = rangeM / radius;
  const latRad = (Math.max(-85, Math.min(85, latitudeDeg)) * Math.PI) / 180;
  const cosLat = Math.max(1e-6, Math.cos(latRad));
  const zoom = Math.log2((WEB_MERCATOR_MPP_Z0 * cosLat) / metersPerPixel);
  if (!Number.isFinite(zoom)) return 0;
  return Math.max(0, Math.min(maxZoom, zoom));
}
