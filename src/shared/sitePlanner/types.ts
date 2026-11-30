import type { MapOverlayFeatureCollection } from '@/shared/mapOverlays/types';

import type {
  SitePlannerBandwidthKhz,
  SitePlannerFrequencyMhz,
  SitePlannerSpreadingFactor,
} from './linkBudget';

export const SITE_PLANNER_OVERLAY_ID = 'site-planner-sites';
export const SITE_PLANNER_GEOJSON_KIND = 'meshClientSitePlanner';
export const SITE_PLANNER_OVERLAY_NAME = 'Site plan';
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
