import { useMapOverlayStore } from '@/renderer/stores/mapOverlayStore';
import type { MeshProtocol } from '@/shared/meshProtocol';
import { sitesFromGeoJson, sitesToGeoJson } from '@/shared/sitePlanner/siteGeoJson';
import type { SitePlannerSite } from '@/shared/sitePlanner/types';
import {
  SITE_PLANNER_OVERLAY_ID,
  SITE_PLANNER_OVERLAY_NAME,
  sitePlannerOverlayId,
} from '@/shared/sitePlanner/types';

export function persistSitesToMapOverlay(
  sites: readonly SitePlannerSite[],
  protocol: MeshProtocol,
  overlayName: string = SITE_PLANNER_OVERLAY_NAME,
): void {
  const overlayId = sitePlannerOverlayId(protocol);
  const geojson = sitesToGeoJson(sites);
  const store = useMapOverlayStore.getState();
  const existing = store.layers.find((layer) => layer.id === overlayId);
  if (sites.length === 0) {
    if (existing) store.removeLayer(overlayId);
    return;
  }
  if (existing) {
    store.updateLayerGeojson(overlayId, geojson, overlayName);
    return;
  }
  store.addLayer({
    id: overlayId,
    name: overlayName,
    geojson,
    visible: true,
    opacity: 0.85,
  });
}

/**
 * Load sites for one protocol. If that protocol has no overlay yet but the legacy
 * app-wide layer exists, claim it once for this protocol and drop the legacy id.
 */
export function loadSitesFromMapOverlay(protocol: MeshProtocol): SitePlannerSite[] {
  const store = useMapOverlayStore.getState();
  const overlayId = sitePlannerOverlayId(protocol);
  const layer = store.layers.find((entry) => entry.id === overlayId);
  if (layer) return sitesFromGeoJson(layer.geojson);

  const legacy = store.layers.find((entry) => entry.id === SITE_PLANNER_OVERLAY_ID);
  if (!legacy) return [];

  const sites = sitesFromGeoJson(legacy.geojson);
  persistSitesToMapOverlay(sites, protocol, legacy.name || SITE_PLANNER_OVERLAY_NAME);
  store.removeLayer(SITE_PLANNER_OVERLAY_ID);
  return sites;
}
