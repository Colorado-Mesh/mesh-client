import 'leaflet/dist/leaflet.css';

import { useEffect } from 'react';
import { MapContainer, TileLayer, useMap } from 'react-leaflet';

import { useMapBasemap } from '@/renderer/hooks/useMapBasemap';
import { MAP_MAX_ZOOM, meshTilesAvailable } from '@/renderer/lib/mapBasemapUtils';
import { radarCircleRadiusPx, radarRangeToLeafletZoom } from '@/renderer/lib/meshRadar/geometry';
import { useMapLayerStore } from '@/renderer/stores/mapLayerStore';

import { MapResizeInvalidator } from './leafletMapControls';

/** Semi-opaque basemap tiles so polar rings and nodes stay readable. */
const MESH_RADAR_BASEMAP_TILE_OPACITY = 0.4;

/** Flatten Leaflet attribution HTML to plain text for safe display outside the map. */
export function plainBasemapAttribution(html: string): string {
  // Unescape &amp; last so sequences like &amp;copy; stay as &copy; (not ©).
  return html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&copy;/gi, '©')
    .replace(/&#169;/g, '©')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface MeshRadarBasemapUnderlayProps {
  lat: number;
  lon: number;
  rangeKm: number;
  width: number;
  height: number;
}

function RadarBasemapViewSync({ lat, lon, zoom }: { lat: number; lon: number; zoom: number }) {
  const map = useMap();
  useEffect(() => {
    map.setView([lat, lon], zoom, { animate: false });
  }, [lat, lon, map, zoom]);
  return null;
}

/**
 * Non-interactive Leaflet basemap clipped to the radar circle. Uses the Map panel's
 * selected basemap; Web Mercator is approximate vs polar equidistant node layout.
 */
export function MeshRadarBasemapUnderlay({
  lat,
  lon,
  rangeKm,
  width,
  height,
}: MeshRadarBasemapUnderlayProps) {
  const basemapId = useMapLayerStore((s) => s.basemapId);
  const basemap = useMapBasemap(basemapId);
  const radiusPx = radarCircleRadiusPx(width, height);
  const zoom = radarRangeToLeafletZoom(lat, rangeKm, radiusPx, MAP_MAX_ZOOM);
  const tiles = meshTilesAvailable();
  const attributionText = plainBasemapAttribution(basemap.attribution);

  if (width <= 0 || height <= 0) return null;

  return (
    <>
      <div
        className="pointer-events-none absolute inset-0 z-0 overflow-hidden"
        style={{
          clipPath: `circle(${radiusPx}px at 50% 50%)`,
        }}
        aria-hidden
        data-testid="mesh-radar-basemap-underlay"
      >
        <MapContainer
          center={[lat, lon]}
          zoom={zoom}
          maxZoom={MAP_MAX_ZOOM}
          minZoom={basemap.minZoom}
          zoomSnap={0}
          className="absolute inset-0 h-full w-full"
          preferCanvas
          zoomControl={false}
          attributionControl={false}
          dragging={false}
          touchZoom={false}
          doubleClickZoom={false}
          scrollWheelZoom={false}
          boxZoom={false}
          keyboard={false}
        >
          <MapResizeInvalidator active />
          <RadarBasemapViewSync lat={lat} lon={lon} zoom={zoom} />
          {tiles ? (
            <TileLayer
              key={`${basemap.id}:${basemap.tileClassName ?? ''}`}
              url={basemap.url}
              attribution={basemap.attribution}
              className={basemap.tileClassName}
              maxNativeZoom={basemap.maxNativeZoom}
              opacity={MESH_RADAR_BASEMAP_TILE_OPACITY}
              keepBuffer={1}
              updateWhenIdle
            />
          ) : null}
        </MapContainer>
      </div>
      {attributionText ? (
        <div
          className="text-muted text-2xs pointer-events-none absolute right-2 bottom-8 z-[400] max-w-[55%] truncate leading-tight"
          data-testid="mesh-radar-basemap-attribution"
        >
          {attributionText}
        </div>
      ) : null}
    </>
  );
}
