import { useMapOverlayStore } from '@/renderer/stores/mapOverlayStore';
import { sitesFromGeoJson, sitesToGeoJson } from '@/shared/sitePlanner/siteGeoJson';
import type { SitePlannerSite } from '@/shared/sitePlanner/types';
import { SITE_PLANNER_OVERLAY_ID, SITE_PLANNER_OVERLAY_NAME } from '@/shared/sitePlanner/types';

export function persistSitesToMapOverlay(
  sites: readonly SitePlannerSite[],
  overlayName: string = SITE_PLANNER_OVERLAY_NAME,
): void {
  const geojson = sitesToGeoJson(sites);
  const store = useMapOverlayStore.getState();
  const existing = store.layers.find((layer) => layer.id === SITE_PLANNER_OVERLAY_ID);
  if (existing) {
    store.updateLayerGeojson(SITE_PLANNER_OVERLAY_ID, geojson, overlayName);
    if (sites.length === 0) store.removeLayer(SITE_PLANNER_OVERLAY_ID);
    return;
  }
  if (sites.length === 0) return;
  store.addLayer({
    id: SITE_PLANNER_OVERLAY_ID,
    name: overlayName,
    geojson,
    visible: true,
    opacity: 0.85,
  });
}

export function loadSitesFromMapOverlay(): SitePlannerSite[] {
  const layer = useMapOverlayStore
    .getState()
    .layers.find((entry) => entry.id === SITE_PLANNER_OVERLAY_ID);
  return layer ? sitesFromGeoJson(layer.geojson) : [];
}
