import L, { type PathOptions } from 'leaflet';
import { GeoJSON as LeafletGeoJson } from 'react-leaflet';

import { type MapOverlayLayer, useMapOverlayStore } from '@/renderer/stores/mapOverlayStore';
import { isSitePlannerOverlayId } from '@/shared/sitePlanner/types';

function styleForLayer(layer: MapOverlayLayer): PathOptions {
  const opacity = layer.opacity;
  return {
    color: '#38bdf8',
    weight: 2,
    opacity,
    fillColor: '#38bdf8',
    fillOpacity: Math.max(0, opacity * 0.35),
  };
}

/** Renders imported local vector overlays inside MeshMapShell (LoRa + Reticulum). */
export function ImportedOverlaysLayer() {
  const layers = useMapOverlayStore((s) => s.layers);
  // Site-planner overlays are drawn by SitePlannerLayer (rings + markers). Rendering them
  // here too left stale Leaflet GeoJSON markers after remove (key ignored feature changes).
  const imported = layers.filter((layer) => layer.visible && !isSitePlannerOverlayId(layer.id));
  if (imported.length === 0) return null;
  return (
    <>
      {imported.map((layer) => (
        <LeafletGeoJson
          key={`${layer.id}:${layer.opacity}:${layer.geojson.features.length}`}
          data={layer.geojson as GeoJSON.GeoJsonObject}
          style={() => styleForLayer(layer)}
          pointToLayer={(_feature, latlng) =>
            L.circleMarker(latlng, {
              radius: 5,
              color: '#38bdf8',
              weight: 2,
              opacity: layer.opacity,
              fillColor: '#38bdf8',
              fillOpacity: Math.max(0, layer.opacity * 0.55),
            })
          }
        />
      ))}
    </>
  );
}
