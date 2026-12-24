import { findNearestMeshcoreIata, type MeshcoreIataAirport } from './meshcoreMqttIataCatalog';
import { parseMeshcoreIataTopicPrefix } from './meshcoreMqttTopicPrefix';
import { haversineDistanceKm } from './nodeStatus';

/**
 * Colorado Mesh's broker (`mqtt.meshcore.coloradomesh.org`) restricts publishes via
 * `ABUSE_ALLOWED_IATA_CODES` to these 16 regional airport codes (plus `test`) and closes the
 * connection on any other IATA (such as local Front Range fields like `WBU`, `BJC`, `APA`, `GXY`).
 */
export const COLORADO_MESH_ALLOWED_IATAS = [
  'ALS',
  'ASE',
  'CEZ',
  'COS',
  'DEN',
  'DRO',
  'EGE',
  'FNL',
  'GJT',
  'GUC',
  'HDN',
  'LAA',
  'MTJ',
  'PUB',
  'STK',
  'TEX',
] as const;

const COLORADO_MESH_ALLOWED_IATA_SET: ReadonlySet<string> = new Set(COLORADO_MESH_ALLOWED_IATAS);

/** Comma-separated display list for warnings. */
export const COLORADO_MESH_ALLOWED_IATA_LIST = COLORADO_MESH_ALLOWED_IATAS.join(', ');

/** Only offer a one-click Colorado replacement when the picked airport is near Colorado. */
const COLORADO_MESH_SUGGEST_MAX_KM = 300;

/**
 * Returns the uppercase IATA segment when `topicPrefix` is a valid non-`test` area code that
 * Colorado Mesh's broker rejects; returns `null` when empty, invalid, `test`, or allowed.
 */
export function unsupportedColoradoMeshIata(topicPrefix: string): string | null {
  const parsed = parseMeshcoreIataTopicPrefix(topicPrefix);
  if (!parsed.ok || parsed.segment === 'test') return null;
  return COLORADO_MESH_ALLOWED_IATA_SET.has(parsed.segment) ? null : parsed.segment;
}

/**
 * Suggest the nearest Colorado Mesh–accepted IATA for a nearby unsupported airport (e.g. `WBU` →
 * `DEN`, `GXY` → `FNL`). Returns `null` when the airport is unknown or far outside Colorado.
 */
export function suggestColoradoMeshIata(
  iata: string,
  airports: readonly MeshcoreIataAirport[],
): string | null {
  const code = iata.trim().toUpperCase();
  if (!code || COLORADO_MESH_ALLOWED_IATA_SET.has(code)) return null;
  const chosen = airports.find((airport) => airport.code === code);
  if (!chosen) return null;
  const allowedAirports = airports.filter((airport) =>
    COLORADO_MESH_ALLOWED_IATA_SET.has(airport.code),
  );
  const nearest = findNearestMeshcoreIata(allowedAirports, chosen.lat, chosen.lon);
  if (!nearest) return null;
  const km = haversineDistanceKm(chosen.lat, chosen.lon, nearest.lat, nearest.lon);
  return Number.isFinite(km) && km <= COLORADO_MESH_SUGGEST_MAX_KM ? nearest.code : null;
}
