/**
 * DEM-shadowed coverage polygon from radial terrain clearance samples.
 * Uses existing Fresnel/LOS math; elevation grid is injected (tests / IPC).
 */

import {
  computeTerrainClearance,
  interpolateLatLon,
  type TerrainFrequencyMhz,
} from '@/shared/elevation/profileMath';

const TERRAIN_COVERAGE_DEFAULT_RAYS = 36;
const TERRAIN_COVERAGE_SAMPLES_PER_RAY = 16;

export interface TerrainCoverageSiteInput {
  lat: number;
  lon: number;
  antennaHeightM: number;
  frequencyMhz: TerrainFrequencyMhz;
  /** Free-space / horizon max range (meters) used as ray search ceiling. */
  maxRangeM: number;
}

export interface TerrainCoveragePolygonResult {
  ring: { lat: number; lon: number }[];
  approximate: boolean;
  rayCount: number;
}

export type ElevationAtFn = (lat: number, lon: number) => number | null;

function destinationPoint(
  lat: number,
  lon: number,
  bearingDeg: number,
  distanceM: number,
): {
  lat: number;
  lon: number;
} {
  const R = 6371000;
  const δ = distanceM / R;
  const θ = (bearingDeg * Math.PI) / 180;
  const φ1 = (lat * Math.PI) / 180;
  const λ1 = (lon * Math.PI) / 180;
  const sinφ1 = Math.sin(φ1);
  const cosφ1 = Math.cos(φ1);
  const sinδ = Math.sin(δ);
  const cosδ = Math.cos(δ);
  const sinφ2 = sinφ1 * cosδ + cosφ1 * sinδ * Math.cos(θ);
  const φ2 = Math.asin(sinφ2);
  const λ2 = λ1 + Math.atan2(Math.sin(θ) * sinδ * cosφ1, cosδ - sinφ1 * sinφ2);
  return { lat: (φ2 * 180) / Math.PI, lon: (((λ2 * 180) / Math.PI + 540) % 360) - 180 };
}

function rayClearAtDistance(
  site: TerrainCoverageSiteInput,
  bearingDeg: number,
  distanceM: number,
  elevationAt: ElevationAtFn,
): { clear: boolean; missing: boolean } {
  if (!(distanceM > 1)) return { clear: true, missing: false };
  const end = destinationPoint(site.lat, site.lon, bearingDeg, distanceM);
  const n = TERRAIN_COVERAGE_SAMPLES_PER_RAY;
  const distancesM: number[] = [];
  const elevationsM: (number | null)[] = [];
  let missing = false;
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    const [lat, lon] = interpolateLatLon([site.lat, site.lon], [end.lat, end.lon], t);
    const elev = elevationAt(lat, lon);
    if (elev == null) missing = true;
    distancesM.push(distanceM * t);
    elevationsM.push(elev);
  }
  const startElev = elevationsM[0];
  const endElev = elevationsM[n - 1];
  if (startElev == null || endElev == null) return { clear: false, missing: true };
  const summary = computeTerrainClearance({
    distancesM,
    elevationsM,
    frequencyMhz: site.frequencyMhz,
    antennaHeightStartM: site.antennaHeightM,
    antennaHeightEndM: site.antennaHeightM,
  });
  return { clear: summary.clearance === 'clear', missing };
}

/**
 * Binary-search max clear range along one bearing, then emit a closed ring.
 */
export function computeTerrainCoveragePolygon(
  site: TerrainCoverageSiteInput,
  elevationAt: ElevationAtFn,
  opts?: { rayCount?: number; signal?: { aborted?: boolean } },
): TerrainCoveragePolygonResult {
  const rayCount = Math.max(8, Math.min(72, opts?.rayCount ?? TERRAIN_COVERAGE_DEFAULT_RAYS));
  const maxRange = Math.max(0, site.maxRangeM);
  const ring: { lat: number; lon: number }[] = [];
  let approximate = false;

  for (let i = 0; i < rayCount; i++) {
    if (opts?.signal?.aborted) break;
    const bearing = (360 * i) / rayCount;
    let lo = 0;
    let hi = maxRange;
    if (maxRange <= 1) {
      ring.push({ lat: site.lat, lon: site.lon });
      continue;
    }
    const far = rayClearAtDistance(site, bearing, maxRange, elevationAt);
    let missingOnRay = far.missing;
    if (far.clear && !far.missing) {
      ring.push(destinationPoint(site.lat, site.lon, bearing, maxRange));
      continue;
    }
    for (let iter = 0; iter < 12; iter++) {
      if (opts?.signal?.aborted) break;
      const mid = (lo + hi) / 2;
      const midRes = rayClearAtDistance(site, bearing, mid, elevationAt);
      missingOnRay = missingOnRay || midRes.missing;
      if (midRes.clear && !midRes.missing) lo = mid;
      else hi = mid;
    }
    if (missingOnRay) approximate = true;
    ring.push(destinationPoint(site.lat, site.lon, bearing, lo));
  }

  if (ring.length > 0) {
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion -- strict-shared requires non-null on indexed access
    const first = ring[0]!;
    ring.push({ lat: first.lat, lon: first.lon });
  }

  return { ring, approximate, rayCount };
}
