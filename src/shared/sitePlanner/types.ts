import type { MapOverlayFeatureCollection } from '@/shared/mapOverlays/types';
import type { MeshProtocol } from '@/shared/meshProtocol';
import { isMeshProtocol } from '@/shared/meshProtocol';

import type {
  SitePlannerBandwidthKhz,
  SitePlannerFrequencyMhz,
  SitePlannerSpreadingFactor,
} from './linkBudget';

/** Legacy app-wide overlay id (pre per-protocol). Migrated on first hydrate. */
export const SITE_PLANNER_OVERLAY_ID = 'site-planner-sites';
const SITE_PLANNER_OVERLAY_ID_PREFIX = 'site-planner-sites-';
export const SITE_PLANNER_GEOJSON_KIND = 'meshClientSitePlanner';
export const SITE_PLANNER_OVERLAY_NAME = 'Site plan';

export function sitePlannerOverlayId(protocol: MeshProtocol): string {
  return `${SITE_PLANNER_OVERLAY_ID_PREFIX}${protocol}`;
}

export function isSitePlannerOverlayId(id: string): boolean {
  if (id === SITE_PLANNER_OVERLAY_ID) return true;
  if (!id.startsWith(SITE_PLANNER_OVERLAY_ID_PREFIX)) return false;
  return isMeshProtocol(id.slice(SITE_PLANNER_OVERLAY_ID_PREFIX.length));
}
export interface SitePlannerSite {
  id: string;
  name: string;
  lat: number;
  lon: number;
  antennaHeightM: number;
  groundElevationM: number | null;
  frequencyMhz: SitePlannerFrequencyMhz;
  spreadingFactor: SitePlannerSpreadingFactor;
  bandwidthKhz: SitePlannerBandwidthKhz;
  txPowerDbm: number;
}
export interface SitePlannerDefaults {
  antennaHeightM: number;
  frequencyMhz: SitePlannerFrequencyMhz;
  spreadingFactor: SitePlannerSpreadingFactor;
  bandwidthKhz: SitePlannerBandwidthKhz;
  txPowerDbm: number;
}
export type SitePlannerSitesGeoJson = MapOverlayFeatureCollection;
