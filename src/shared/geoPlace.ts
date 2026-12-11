/** IPC contract for `geo:resolvePlace` (weather forecast place lookup). */

const GEO_PLACE_NAME_MAX_LENGTH = 80;
const GEO_PLACE_QUALIFIER_MAX_LENGTH = 64;
const GEO_PLACE_MAX_QUALIFIERS = 4;

export interface GeoResolvePlaceRequest {
  name: string;
  /** Region / state / country parts after the name, e.g. `['CO']` or `['BC', 'Canada']`. */
  qualifiers?: string[];
  /** Disambiguation hint: the candidate nearest this point wins. */
  nearLat?: number;
  nearLon?: number;
  /** Allow the Open-Meteo geocoding fallback when the offline table has no match. */
  allowOnline: boolean;
}

export type GeoResolvedPlaceSource = 'cache' | 'gazetteer' | 'online';

export interface GeoResolvedPlace {
  lat: number;
  lon: number;
  population?: number;
  /** Display label, e.g. `Aurora, Colorado, US`. */
  label: string;
  source: GeoResolvedPlaceSource;
}

// ── Offline place naming (boundary packs + nearest fallback) ─────────────────

export type GeoPlaceKind = 'place' | 'admin2' | 'admin1' | 'nearby';

export interface GeoLocatedPlace {
  /** Display label, e.g. `Roseville, California, US` or `Aurora, Colorado, US`. */
  label: string;
  name: string;
  kind: GeoPlaceKind;
  source: 'boundaries' | 'gazetteer';
  country?: string;
  admin1?: string;
  admin2?: string;
  /** Pack-provided label for admin2 ("County", "Regional district", …). */
  admin2Label?: string;
  /** Boundary hits: representative point of the matched feature when known. */
  lat?: number;
  lon?: number;
  /** Nearest fallback distance in kilometres. */
  distanceKm?: number;
  packId?: string;
}

export interface BoundaryPackInfo {
  id: string;
  name: string;
  country?: string;
  region?: string;
  datasetYear?: number;
  adminLevel?: number;
  featureCount: number;
  fileBytes: number;
  license?: string;
  attribution?: string;
  priority: number;
}

export interface BoundaryPackInspection {
  name: string;
  country?: string;
  region?: string;
  datasetYear?: number;
  adminLevel?: number;
  featureCount: number;
  fileBytes: number;
  license?: string;
  attribution?: string;
  /** Pack-declared ordering weight; higher wins when several packs cover one point. */
  priority?: number;
}

export type BoundaryPackPickResult =
  | {
      ok: true;
      inspectId: string;
      name: string;
      country?: string;
      region?: string;
      datasetYear?: number;
      adminLevel?: number;
      featureCount: number;
      fileBytes: number;
      license?: string;
      attribution?: string;
    }
  | { ok: false; code: 'cancelled' | 'invalid' | 'io' };

export interface ImportBoundaryPackRequest {
  inspectId: string;
  confirmed: boolean;
}

export interface GeoLocatePointRequest {
  lat: number;
  lon: number;
}

function isFiniteInRange(v: unknown, min: number, max: number): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
}

export function parseGeoLocatePointRequest(raw: unknown): GeoLocatePointRequest | null {
  if (raw == null || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (!isFiniteInRange(r.lat, -90, 90) || !isFiniteInRange(r.lon, -180, 180)) return null;
  return { lat: r.lat, lon: r.lon };
}

export function parseImportBoundaryPackRequest(raw: unknown): ImportBoundaryPackRequest | null {
  if (raw == null || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.inspectId !== 'string' || !r.inspectId) return null;
  return { inspectId: r.inspectId, confirmed: r.confirmed === true };
}

/** Validate an untrusted `geo:resolvePlace` payload. Returns null when malformed. */
export function parseGeoResolvePlaceRequest(raw: unknown): GeoResolvePlaceRequest | null {
  if (raw == null || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.name !== 'string') return null;
  const name = r.name.trim();
  if (!name || name.length > GEO_PLACE_NAME_MAX_LENGTH) return null;
  let qualifiers: string[] = [];
  if (r.qualifiers !== undefined) {
    if (!Array.isArray(r.qualifiers) || r.qualifiers.length > GEO_PLACE_MAX_QUALIFIERS) return null;
    for (const q of r.qualifiers) {
      if (typeof q !== 'string' || q.length > GEO_PLACE_QUALIFIER_MAX_LENGTH) return null;
    }
    qualifiers = (r.qualifiers as string[]).map((q) => q.trim()).filter(Boolean);
  }
  const hasNear = isFiniteInRange(r.nearLat, -90, 90) && isFiniteInRange(r.nearLon, -180, 180);
  return {
    name,
    qualifiers,
    ...(hasNear ? { nearLat: r.nearLat as number, nearLon: r.nearLon as number } : {}),
    allowOnline: r.allowOnline === true,
  };
}
