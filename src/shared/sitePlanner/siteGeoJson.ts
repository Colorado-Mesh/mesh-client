import type { MapOverlayFeature, MapOverlayFeatureCollection } from '@/shared/mapOverlays/types';
import { sanitizeOverlayName } from '@/shared/mapOverlays/types';

import {
  clampBandwidthKhz,
  clampSpreadingFactor,
  type SitePlannerFrequencyMhz,
} from './linkBudget';
import type { SitePlannerSite } from './types';
import { SITE_PLANNER_GEOJSON_KIND } from './types';

const FREQUENCIES: readonly SitePlannerFrequencyMhz[] = [433, 868, 915];

function isFrequencyMhz(value: unknown): value is SitePlannerFrequencyMhz {
  return typeof value === 'number' && (FREQUENCIES as readonly number[]).includes(value);
}

function readNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function siteFromFeature(feature: MapOverlayFeature): SitePlannerSite | null {
  if (feature.geometry?.type !== 'Point') return null;
  const coords = feature.geometry.coordinates;
  if (!Array.isArray(coords) || coords.length < 2) return null;
  const lon = coords[0];
  const lat = coords[1];
  if (typeof lat !== 'number' || typeof lon !== 'number') return null;
  const props = feature.properties;
  if (props?.kind !== SITE_PLANNER_GEOJSON_KIND) return null;
  const id =
    typeof props.siteId === 'string' && props.siteId
      ? props.siteId
      : `site-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  return {
    id,
    name: sanitizeOverlayName(props.name, `Site ${lat.toFixed(3)}`),
    lat,
    lon,
    antennaHeightM: readNumber(props.antennaHeightM, 5),
    groundElevationM:
      typeof props.groundElevationM === 'number' && Number.isFinite(props.groundElevationM)
        ? props.groundElevationM
        : null,
    frequencyMhz: isFrequencyMhz(props.frequencyMhz) ? props.frequencyMhz : 915,
    spreadingFactor: clampSpreadingFactor(readNumber(props.spreadingFactor, 9)),
    bandwidthKhz: clampBandwidthKhz(readNumber(props.bandwidthKhz, 125)),
    txPowerDbm: readNumber(props.txPowerDbm, 22),
  };
}

export function sitesToGeoJson(sites: readonly SitePlannerSite[]): MapOverlayFeatureCollection {
  return {
    type: 'FeatureCollection',
    features: sites.map((site) => ({
      type: 'Feature',
      properties: {
        kind: SITE_PLANNER_GEOJSON_KIND,
        siteId: site.id,
        name: site.name,
        antennaHeightM: site.antennaHeightM,
        groundElevationM: site.groundElevationM,
        frequencyMhz: site.frequencyMhz,
        spreadingFactor: site.spreadingFactor,
        bandwidthKhz: site.bandwidthKhz,
        txPowerDbm: site.txPowerDbm,
      },
      geometry: { type: 'Point', coordinates: [site.lon, site.lat] },
    })),
  };
}

export function sitesFromGeoJson(geojson: MapOverlayFeatureCollection): SitePlannerSite[] {
  const out: SitePlannerSite[] = [];
  for (const feature of geojson.features) {
    const site = siteFromFeature(feature);
    if (site) out.push(site);
  }
  return out;
}
