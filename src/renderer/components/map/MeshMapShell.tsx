import 'leaflet/dist/leaflet.css';

import { type ReactNode, useEffect, useRef } from 'react';
import { MapContainer, TileLayer, useMap } from 'react-leaflet';

import { useMapBasemap } from '@/renderer/hooks/useMapBasemap';
import { MAP_MAX_ZOOM, meshTilesAvailable } from '@/renderer/lib/mapBasemapUtils';
import { getRadioCapabilities } from '@/renderer/lib/radio/providerFactory';
import { useInternetWeatherStore } from '@/renderer/stores/internetWeatherStore';
import { useMapLayerStore } from '@/renderer/stores/mapLayerStore';
import { useMapViewportStore } from '@/renderer/stores/mapViewportStore';
import {
  useTemperatureUnitStore,
  weatherTempUnitFromStore,
} from '@/renderer/stores/temperatureUnitStore';
import type { MeshProtocol } from '@/shared/meshProtocol';

import { AlertSectorControls } from './AlertSectorControls';
import { AlertSectorsLayer, type PlottedNodePosition } from './AlertSectorsLayer';
import { AlertSectorWatcherHost } from './AlertSectorWatcherHost';
import { CrisisModeChrome } from './CrisisModeChrome';
import { IncidentMarkersLayer, MeasureControl, MgrsGridLayer } from './emcommMapLayers';
import { ImportedOverlaysLayer } from './ImportedOverlaysLayer';
import {
  ensureMapStyles,
  flyMapToBounds,
  LocateMeControl,
  MapResizeInvalidator,
  MapViewportSaver,
} from './leafletMapControls';
import { MapLayerControl } from './MapLayerControl';
import { MapLeftToolRail } from './MapLeftToolRail';
import { RadarLayer } from './RadarLayer';
import { SitePlannerControls } from './SitePlannerControls';
import { TemperatureLayer } from './TemperatureLayer';
import { TerrainProfileControl } from './TerrainProfileControl';
import { TerrainProfileOverlay } from './TerrainProfileOverlay';
import { WardriveMapControls } from './WardriveMapControls';
import { WeatherForecastLayer } from './WeatherForecastLayer';
import { WeatherLegend } from './WeatherLegend';
import { WeatherOverlayBar } from './WeatherOverlayBar';
import { WeatherPanes } from './WeatherPanes';
import { WeatherPopup } from './WeatherPopup';
import { WindLayer } from './WindLayer';

/**
 * How the map frames its points on first mount when no viewport was saved.
 * - `firstPoint`: center on the first point (else `fallbackPoint`, else `defaultCenter`) at `defaultZoom`.
 * - `bounds`: fit all points (world view when empty).
 */
export interface MeshMapFit {
  mode: 'firstPoint' | 'bounds';
  points: [number, number][];
  fallbackPoint?: [number, number] | null;
  shouldFitOnMount: boolean;
}

function MapFitter({
  fit,
  defaultCenter,
  defaultZoom,
}: {
  fit: MeshMapFit;
  defaultCenter: [number, number];
  defaultZoom: number;
}) {
  const map = useMap();
  const hasPerformedInitialFitRef = useRef(false);
  const { mode, points, fallbackPoint, shouldFitOnMount } = fit;
  useEffect(() => {
    if (!shouldFitOnMount || hasPerformedInitialFitRef.current) return;
    hasPerformedInitialFitRef.current = true;
    if (mode === 'bounds') {
      flyMapToBounds(map, points);
      return;
    }
    map.setView(points[0] ?? fallbackPoint ?? defaultCenter, defaultZoom);
  }, [map, mode, points, fallbackPoint, shouldFitOnMount, defaultCenter, defaultZoom]);
  return null;
}

/** Flies to `mapViewportStore.pendingFocus` ("show on map" requests from other panels). */
export function BasemapZoomLimits({
  basemapKey,
  minZoom,
  bounds,
  skipInitialFit = false,
}: {
  /** Logically selected source id (not its mutable metadata/bounds). */
  basemapKey: string;
  minZoom?: number;
  bounds?: { north: number; south: number; east: number; west: number };
  /** A restored viewport is already in place: do not replace it with the initial archive fit. */
  skipInitialFit?: boolean;
}) {
  const map = useMap();
  const initialSource = useRef<string | null>(null);
  const lastSource = useRef<string | null>(null);
  const fittedSource = useRef<string | null>(null);

  useEffect(() => {
    if (typeof map.setMinZoom === 'function') map.setMinZoom(minZoom ?? 0);
    // Never set max below min: Leaflet clamps every zoom request when min > max.
    if (typeof map.setMaxZoom === 'function') {
      map.setMaxZoom(Math.max(MAP_MAX_ZOOM, minZoom ?? 0));
    }
  }, [map, minZoom]);

  useEffect(() => {
    initialSource.current ??= basemapKey;
    const sourceChanged = lastSource.current !== basemapKey;
    lastSource.current = basemapKey;
    // Bounds load asynchronously for a selected source. Never consume the initial guard until
    // there is something to fit, and never treat metadata arriving for the same source as a change.
    if (!bounds) return;
    if (!sourceChanged && fittedSource.current === basemapKey) return;
    const isInitial = basemapKey === initialSource.current;
    if (isInitial && skipInitialFit) return;
    fittedSource.current = basemapKey;
    if (typeof map.fitBounds !== 'function') return;
    map.fitBounds(
      [
        [bounds.south, bounds.west],
        [bounds.north, bounds.east],
      ],
      { padding: [24, 24] },
    );
  }, [basemapKey, bounds, map, skipInitialFit]);

  return null;
}

function MapFocusController() {
  const map = useMap();
  const pendingFocus = useMapViewportStore((s) => s.pendingFocus);
  const clearPendingFocus = useMapViewportStore((s) => s.clearPendingFocus);

  useEffect(() => {
    if (!pendingFocus) return;
    const { lat, lon, zoom = 14 } = pendingFocus;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      clearPendingFocus();
      return;
    }
    map.flyTo([lat, lon], zoom, { duration: 0.5 });
    clearPendingFocus();
  }, [pendingFocus, map, clearPendingFocus]);

  return null;
}

export interface MeshMapShellProps {
  ariaLabel: string;
  /** Sizing classes for the outer frame (e.g. `h-full min-h-[500px]`). */
  frameClassName: string;
  initialCenter: [number, number];
  initialZoom: number;
  defaultCenter: [number, number];
  defaultZoom: number;
  fit: MeshMapFit;
  hasAnyPositions: boolean;
  /** A saved viewport was restored, so the initial basemap bounds fit must not override it. */
  hasRestoredViewport?: boolean;
  onLocateMe?: () => Promise<{ lat: number; lon: number } | null>;
  /** Top-right controls rendered above the layers button (status chip). */
  controlsBefore?: ReactNode;
  /** Top-right controls rendered below the layers button. */
  controlsAfter?: ReactNode;
  /** The map's own layer toggles, shown above the global rows in the layers panel. */
  layerRows?: ReactNode;
  /** Leaflet children mounted before the tiles (custom panes, fly controllers). */
  beforeTiles?: ReactNode;
  /** Overlay rendered over the map, outside Leaflet (empty states). */
  overlay?: ReactNode;
  /** Opens the sender of a forecast area (node detail); unset where senders cannot be shown. */
  onForecastSenderClick?: (protocol: MeshProtocol, senderId: number) => void;
  /** The map's own Leaflet layers. */
  children?: ReactNode;
  /** E2E-only `data-panel-anchor` marker for the tab slot this shell renders as its root. */
  panelAnchor?: string;
  /** When set, enables the wardrive map tool for this identity. */
  wardriveIdentityId?: string | null;
  /** Active map protocol — gates site-planner SF/BW controls. */
  protocol?: MeshProtocol;
  /** Nodes with GPS on the map — default alert-sector watch list. */
  monitoredNodeIds?: readonly number[];
  selectedNodeId?: number | null;
  plottedNodePositions?: readonly PlottedNodePosition[];
}

/**
 * Map frame shared by the LoRa and Reticulum maps: container, basemap tiles, viewport persistence,
 * locate / measure / focus controls, the layers panel, and global overlays (incidents, MGRS, weather forecasts).
 */
export function MeshMapShell({
  ariaLabel,
  frameClassName,
  initialCenter,
  initialZoom,
  defaultCenter,
  defaultZoom,
  fit,
  hasAnyPositions,
  hasRestoredViewport = false,
  onLocateMe,
  controlsBefore,
  controlsAfter,
  layerRows,
  beforeTiles,
  overlay,
  onForecastSenderClick,
  children,
  panelAnchor,
  wardriveIdentityId = null,
  protocol = 'meshtastic',
  monitoredNodeIds = [],
  selectedNodeId = null,
  plottedNodePositions = [],
}: MeshMapShellProps) {
  const basemapId = useMapLayerStore((s) => s.basemapId);
  const showAlertSectors = useMapLayerStore((s) => s.showAlertSectors);
  const showIncidents = useMapLayerStore((s) => s.showIncidents);
  const showMgrsGrid = useMapLayerStore((s) => s.showMgrsGrid);
  const showWeatherForecasts = useMapLayerStore((s) => s.showWeatherForecasts);
  const showRadar = useMapLayerStore((s) => s.showRadar);
  const showWeatherTemperature = useMapLayerStore((s) => s.showWeatherTemperature);
  const showWeatherWind = useMapLayerStore((s) => s.showWeatherWind);
  const crisisMode = useMapLayerStore((s) => s.crisisMode);
  const internetWeatherEnabled = useInternetWeatherStore((s) => s.enabled);
  const radarFrames = useInternetWeatherStore((s) => s.radarFrames);
  const weatherGrid = useInternetWeatherStore((s) => s.grid);
  const useFahrenheit = useTemperatureUnitStore((s) => s.useFahrenheit);
  const tempUnit = weatherTempUnitFromStore(useFahrenheit);
  const windUnit = useInternetWeatherStore((s) => s.windUnit);
  const basemap = useMapBasemap(basemapId);
  const alertSectorsSupported = !getRadioCapabilities(protocol).hasReticulumDiscoveryMap;

  useEffect(() => {
    ensureMapStyles();
  }, []);

  // `isolate` keeps Leaflet's panes (z 400 to 1000) and the z-[1000] controls inside the map, so a
  // dialog opened over this tab draws above them.
  return (
    <div
      data-panel-anchor={panelAnchor}
      className={`border-ink-700/50 relative isolate overflow-hidden rounded-lg border ${frameClassName}`}
      aria-label={ariaLabel}
    >
      <div className="absolute top-3 right-3 z-[1000] flex flex-col items-end gap-2">
        {controlsBefore}
        <MapLayerControl extraRows={layerRows} />
        {controlsAfter}
      </div>

      <MapContainer
        center={initialCenter}
        zoom={initialZoom}
        maxZoom={MAP_MAX_ZOOM}
        className="absolute inset-0"
        preferCanvas
      >
        <MapResizeInvalidator active />
        <BasemapZoomLimits
          basemapKey={basemap.id}
          minZoom={basemap.minZoom}
          bounds={basemap.bounds}
          skipInitialFit={hasRestoredViewport}
        />
        {beforeTiles}
        <WeatherPanes />
        <MapViewportSaver hasAnyPositions={hasAnyPositions} />
        <MapFocusController />
        <MapFitter fit={fit} defaultCenter={defaultCenter} defaultZoom={defaultZoom} />
        <LocateMeControl onLocateMe={onLocateMe} />
        <MapLeftToolRail>
          <MeasureControl />
          <TerrainProfileControl />
          <SitePlannerControls protocol={protocol} />
          {alertSectorsSupported ? (
            <AlertSectorControls
              protocol={protocol}
              monitoredNodeIds={monitoredNodeIds}
              selectedNodeId={selectedNodeId}
            />
          ) : null}
          {wardriveIdentityId ? (
            <WardriveMapControls identityId={wardriveIdentityId} protocol={protocol} />
          ) : null}
        </MapLeftToolRail>
        {meshTilesAvailable() && (
          <TileLayer
            key={`${basemap.id}:${basemap.tileClassName ?? ''}`}
            url={basemap.url}
            attribution={basemap.attribution}
            className={basemap.tileClassName}
            maxNativeZoom={basemap.maxNativeZoom}
            keepBuffer={1}
            updateWhenIdle
          />
        )}
        {!crisisMode && internetWeatherEnabled && showRadar && radarFrames ? (
          <RadarLayer frames={radarFrames} />
        ) : null}
        {!crisisMode && internetWeatherEnabled && showWeatherTemperature && weatherGrid ? (
          <TemperatureLayer grid={weatherGrid} unit={tempUnit} />
        ) : null}
        {!crisisMode && internetWeatherEnabled && showWeatherWind && weatherGrid ? (
          <WindLayer grid={weatherGrid} unit={windUnit} />
        ) : null}
        {!crisisMode && internetWeatherEnabled ? <WeatherPopup /> : null}
        {showMgrsGrid || crisisMode ? <MgrsGridLayer /> : null}
        {!crisisMode && showWeatherForecasts ? (
          <WeatherForecastLayer onSenderClick={onForecastSenderClick} />
        ) : null}
        <ImportedOverlaysLayer />
        {alertSectorsSupported && plottedNodePositions.length > 0 ? (
          <AlertSectorWatcherHost plottedNodes={plottedNodePositions} protocol={protocol} />
        ) : null}
        {alertSectorsSupported && showAlertSectors ? (
          <AlertSectorsLayer protocol={protocol} />
        ) : null}
        {children}
        {showIncidents || crisisMode ? <IncidentMarkersLayer /> : null}
      </MapContainer>

      {!crisisMode && internetWeatherEnabled ? (
        <div className="absolute bottom-8 left-3 z-[500] flex max-w-sm flex-col items-stretch gap-2">
          <WeatherLegend />
          {showRadar ? <WeatherOverlayBar /> : null}
        </div>
      ) : null}
      <TerrainProfileOverlay />
      {crisisMode ? <CrisisModeChrome /> : null}
      {overlay}
    </div>
  );
}
