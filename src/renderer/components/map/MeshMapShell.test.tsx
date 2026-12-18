import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { invalidatePlaceLookupCache, usePlaceAt } from '@/renderer/hooks/usePlaceAt';
import { useMapLayerStore } from '@/renderer/stores/mapLayerStore';
import type { GeoLocatedPlace } from '@/shared/geoPlace';

import { BasemapZoomLimits, MeshMapShell, type MeshMapShellProps } from './MeshMapShell';

const { mapInstance, flyMapToBoundsMock } = vi.hoisted(() => ({
  mapInstance: {
    setView: vi.fn(),
    flyTo: vi.fn(),
    setMinZoom: vi.fn(),
    setMaxZoom: vi.fn(),
    fitBounds: vi.fn(),
  },
  flyMapToBoundsMock: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('react-leaflet', () => ({
  MapContainer: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="map-container">{children}</div>
  ),
  TileLayer: ({ url, className }: { url: string; className?: string }) => (
    <div data-testid="basemap-tiles" data-url={url} className={className} />
  ),
  useMap: () => mapInstance,
  GeoJSON: () => null,
}));

vi.mock('./leafletMapControls', () => ({
  ensureMapStyles: vi.fn(),
  flyMapToBounds: flyMapToBoundsMock,
  LocateMeControl: () => null,
  MapResizeInvalidator: () => null,
  MapViewportSaver: () => null,
}));

vi.mock('./WeatherForecastLayer', () => ({
  WeatherForecastLayer: ({
    onSenderClick,
  }: {
    onSenderClick?: (protocol: string, senderId: number) => void;
  }) => (
    <button
      type="button"
      data-testid="weather-layer"
      onClick={() => {
        onSenderClick?.('meshcore', 7);
      }}
    />
  ),
}));

vi.mock('./WeatherPanes', () => ({ WeatherPanes: () => null }));
vi.mock('./WeatherPopup', () => ({ WeatherPopup: () => null }));
vi.mock('./WeatherOverlayBar', () => ({ WeatherOverlayBar: () => null }));
vi.mock('./WeatherLegend', () => ({ WeatherLegend: () => null }));
vi.mock('./RadarLayer', () => ({ RadarLayer: () => null }));
vi.mock('./TemperatureLayer', () => ({ TemperatureLayer: () => null }));
vi.mock('./WindLayer', () => ({ WindLayer: () => null }));

vi.mock('./emcommMapLayers', () => ({
  IncidentMarkersLayer: () => <div data-testid="incident-layer" />,
  MeasureControl: () => null,
  MgrsGridLayer: () => <div data-testid="mgrs-layer" />,
}));
vi.mock('./MapLeftToolRail', () => ({
  MapLeftToolRail: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="map-left-tool-rail">{children}</div>
  ),
  MapLeftToolSlot: ({ chrome }: { chrome: React.ReactNode }) => <>{chrome}</>,
}));
vi.mock('./TerrainProfileControl', () => ({ TerrainProfileControl: () => null }));
vi.mock('./SitePlannerControls', () => ({ SitePlannerControls: () => null }));
vi.mock('./AlertSectorControls', () => ({ AlertSectorControls: () => null }));
vi.mock('./CrisisModeChrome', () => ({ CrisisModeChrome: () => null }));
vi.mock('./WardriveMapControls', () => ({ WardriveMapControls: () => null }));
vi.mock('./TerrainProfileOverlay', () => ({ TerrainProfileOverlay: () => null }));
vi.mock('./ImportedOverlaysLayer', () => ({ ImportedOverlaysLayer: () => null }));

function renderShell(overrides: Partial<MeshMapShellProps> = {}) {
  const props: MeshMapShellProps = {
    ariaLabel: 'Test map',
    frameClassName: 'h-full',
    initialCenter: [0, 0],
    initialZoom: 3,
    defaultCenter: [1, 2],
    defaultZoom: 9,
    fit: { mode: 'firstPoint', points: [], shouldFitOnMount: false },
    hasAnyPositions: false,
    ...overrides,
  };
  return render(<MeshMapShell {...props} />);
}

describe('MeshMapShell', () => {
  beforeEach(() => {
    mapInstance.setView.mockClear();
    mapInstance.setMinZoom.mockClear();
    mapInstance.setMaxZoom.mockClear();
    mapInstance.fitBounds.mockClear();
    flyMapToBoundsMock.mockClear();
    useMapLayerStore.setState({
      basemapId: 'osm',
      showIncidents: true,
      showMgrsGrid: false,
      showWeatherForecasts: true,
      layersPanelOpen: false,
    });
  });

  it('applies the dark OSM tint to tiles without styling map overlays', () => {
    useMapLayerStore.setState({ basemapId: 'dark' });
    renderShell();
    expect(screen.getByTestId('basemap-tiles')).toHaveClass('mesh-basemap-dark');
    expect(screen.getByTestId('basemap-tiles')).toHaveAttribute(
      'data-url',
      'mesh-tiles://dark/{z}/{x}/{y}.png?source=osm-v1',
    );
    expect(screen.getByTestId('map-container')).not.toHaveClass('mesh-basemap-dark');
    expect(screen.getByTestId('incident-layer')).not.toHaveClass('mesh-basemap-dark');
  });

  it('mounts the weather forecast layer behind its toggle and forwards sender clicks', () => {
    const onForecastSenderClick = vi.fn();
    renderShell({ onForecastSenderClick });
    fireEvent.click(screen.getByTestId('weather-layer'));
    expect(onForecastSenderClick).toHaveBeenCalledWith('meshcore', 7);

    fireEvent.click(screen.getByRole('button', { name: 'mapPanel.layerControlsAria' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'mapPanel.layerWeatherForecasts' }));
    expect(useMapLayerStore.getState().showWeatherForecasts).toBe(false);
    expect(screen.queryByTestId('weather-layer')).not.toBeInTheDocument();
  });

  it('keeps the layers panel scrollable so custom XYZ controls stay reachable', () => {
    renderShell();
    fireEvent.click(screen.getByRole('button', { name: 'mapPanel.layerControlsAria' }));
    const addXyz = screen.getByRole('button', { name: 'mapPanel.customSources.addXyzAria' });
    expect(addXyz).toBeInTheDocument();
    const panel = addXyz.closest('.overflow-y-auto');
    expect(panel).not.toBeNull();
    expect(panel!.className).toMatch(/max-h-/);
  });

  it('renders global overlays according to the layer store', () => {
    const { rerender } = renderShell();
    expect(screen.getByTestId('incident-layer')).toBeInTheDocument();
    expect(screen.queryByTestId('mgrs-layer')).not.toBeInTheDocument();

    act(() => {
      useMapLayerStore.setState({ showIncidents: false, showMgrsGrid: true });
    });
    rerender(
      <MeshMapShell
        ariaLabel="Test map"
        frameClassName="h-full"
        initialCenter={[0, 0]}
        initialZoom={3}
        defaultCenter={[1, 2]}
        defaultZoom={9}
        fit={{ mode: 'firstPoint', points: [], shouldFitOnMount: false }}
        hasAnyPositions={false}
      />,
    );
    expect(screen.queryByTestId('incident-layer')).not.toBeInTheDocument();
    expect(screen.getByTestId('mgrs-layer')).toBeInTheDocument();
  });

  it('renders control slots, children, overlay and the labelled frame', () => {
    renderShell({
      controlsBefore: <div data-testid="chip" />,
      controlsAfter: <div data-testid="after" />,
      overlay: <div data-testid="overlay" />,
      children: <div data-testid="own-layer" />,
    });
    expect(screen.getByTestId('chip')).toBeInTheDocument();
    expect(screen.getByTestId('after')).toBeInTheDocument();
    expect(screen.getByTestId('overlay')).toBeInTheDocument();
    expect(screen.getByTestId('own-layer')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'mapPanel.layerControlsAria' })).toBeInTheDocument();
    expect(screen.getByLabelText('Test map')).toHaveClass('isolate', 'h-full');
  });

  it('firstPoint fit centers on the first point at the default zoom', () => {
    renderShell({
      fit: { mode: 'firstPoint', points: [[5, 6]], shouldFitOnMount: true },
    });
    expect(mapInstance.setView).toHaveBeenCalledWith([5, 6], 9);
  });

  it('firstPoint fit falls back to fallbackPoint, then the default center', () => {
    renderShell({
      fit: { mode: 'firstPoint', points: [], fallbackPoint: [7, 8], shouldFitOnMount: true },
    });
    expect(mapInstance.setView).toHaveBeenCalledWith([7, 8], 9);

    mapInstance.setView.mockClear();
    renderShell({ fit: { mode: 'firstPoint', points: [], shouldFitOnMount: true } });
    expect(mapInstance.setView).toHaveBeenCalledWith([1, 2], 9);
  });

  it('bounds fit frames all points', () => {
    const points: [number, number][] = [
      [1, 1],
      [2, 2],
    ];
    renderShell({ fit: { mode: 'bounds', points, shouldFitOnMount: true } });
    expect(flyMapToBoundsMock).toHaveBeenCalledWith(mapInstance, points);
    expect(mapInstance.setView).not.toHaveBeenCalled();
  });

  it('does not fit when shouldFitOnMount is false', () => {
    renderShell({ fit: { mode: 'bounds', points: [[1, 1]], shouldFitOnMount: false } });
    expect(flyMapToBoundsMock).not.toHaveBeenCalled();
    expect(mapInstance.setView).not.toHaveBeenCalled();
  });

  it('keeps the map max zoom at or above the source minimum', () => {
    const { rerender } = render(<BasemapZoomLimits basemapKey="a" minZoom={12} />);
    expect(mapInstance.setMinZoom).toHaveBeenLastCalledWith(12);
    expect(mapInstance.setMaxZoom).toHaveBeenLastCalledWith(18);

    rerender(<BasemapZoomLimits basemapKey="b" minZoom={19} />);
    expect(mapInstance.setMaxZoom).toHaveBeenLastCalledWith(19);
  });

  it('skips the initial archive fit for a restored viewport but fits on a source change', () => {
    const bounds = { north: 1, south: 0, east: 1, west: 0 };
    const { rerender } = render(
      <BasemapZoomLimits basemapKey="a" bounds={bounds} skipInitialFit />,
    );
    expect(mapInstance.fitBounds).not.toHaveBeenCalled();

    rerender(<BasemapZoomLimits basemapKey="b" bounds={bounds} skipInitialFit />);
    expect(mapInstance.fitBounds).toHaveBeenCalledTimes(1);
  });

  it('does not fit when bounds arrive for a restored initial source', () => {
    const bounds = { north: 1, south: 0, east: 1, west: 0 };
    const { rerender } = render(<BasemapZoomLimits basemapKey="a" skipInitialFit />);
    rerender(<BasemapZoomLimits basemapKey="a" bounds={bounds} skipInitialFit />);
    expect(mapInstance.fitBounds).not.toHaveBeenCalled();
  });

  it('fits when bounds arrive for a different selected source', () => {
    const bounds = { north: 1, south: 0, east: 1, west: 0 };
    const { rerender } = render(<BasemapZoomLimits basemapKey="a" skipInitialFit />);
    rerender(<BasemapZoomLimits basemapKey="b" skipInitialFit />);
    rerender(<BasemapZoomLimits basemapKey="b" bounds={bounds} skipInitialFit />);
    expect(mapInstance.fitBounds).toHaveBeenCalledTimes(1);
  });

  it('tracks unbounded transitions so returning to a bounded source fits again', () => {
    const bounds = { north: 1, south: 0, east: 1, west: 0 };
    const { rerender } = render(<BasemapZoomLimits basemapKey="a" />);
    expect(mapInstance.fitBounds).not.toHaveBeenCalled();

    rerender(<BasemapZoomLimits basemapKey="b" bounds={bounds} />);
    expect(mapInstance.fitBounds).toHaveBeenCalledTimes(1);

    rerender(<BasemapZoomLimits basemapKey="c" />);
    rerender(<BasemapZoomLimits basemapKey="d" bounds={bounds} />);
    expect(mapInstance.fitBounds).toHaveBeenCalledTimes(2);
  });
});

function placeFor(lat: number, lon: number): GeoLocatedPlace {
  return {
    label: `${lat},${lon}`,
    name: `${lat},${lon}`,
    kind: 'place',
    source: 'boundaries',
  };
}

describe('usePlaceAt', () => {
  const locate = vi.mocked(window.electronAPI.geo.locatePoint);

  beforeEach(() => {
    invalidatePlaceLookupCache();
    locate.mockReset();
    locate.mockImplementation(({ lat, lon }) => Promise.resolve(placeFor(lat, lon)));
  });

  it('does not share a result between coordinates inside the same rounded cell', async () => {
    const { result, rerender } = renderHook(
      ({ lat, lon }: { lat: number; lon: number }) => usePlaceAt(lat, lon),
      { initialProps: { lat: 38.7501, lon: -121.2801 } },
    );
    await waitFor(() => {
      expect(result.current?.label).toBe('38.7501,-121.2801');
    });

    rerender({ lat: 38.7549, lon: -121.2801 });
    await waitFor(() => {
      expect(result.current?.label).toBe('38.7549,-121.2801');
    });

    expect(locate).toHaveBeenCalledWith({ lat: 38.7501, lon: -121.2801 });
    expect(locate).toHaveBeenCalledWith({ lat: 38.7549, lon: -121.2801 });
  });

  it('refetches mounted lookups after a boundary-pack change', async () => {
    const { result } = renderHook(() => usePlaceAt(39.3, -104.7));
    await waitFor(() => {
      expect(result.current?.label).toBe('39.3,-104.7');
    });
    expect(locate).toHaveBeenCalledTimes(1);

    act(() => {
      invalidatePlaceLookupCache();
    });

    await waitFor(() => {
      expect(locate).toHaveBeenCalledTimes(2);
      expect(result.current?.label).toBe('39.3,-104.7');
    });
  });

  it('returns null without throwing when the place-lookup API is unavailable', async () => {
    const originalGeo = window.electronAPI.geo;
    Object.defineProperty(window.electronAPI, 'geo', { value: undefined, configurable: true });
    try {
      const { result } = renderHook(() => usePlaceAt(39.3, -104.7));
      await waitFor(() => {
        expect(result.current).toBeNull();
      });
    } finally {
      Object.defineProperty(window.electronAPI, 'geo', {
        value: originalGeo,
        configurable: true,
      });
    }
  });

  it('returns null while the current coordinates have no result yet', async () => {
    let resolveSecond: (value: GeoLocatedPlace | null) => void = () => {};
    locate.mockResolvedValueOnce(placeFor(1, 2)).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSecond = resolve;
        }),
    );
    const { result, rerender } = renderHook(
      ({ lat, lon }: { lat: number; lon: number }) => usePlaceAt(lat, lon),
      { initialProps: { lat: 1, lon: 2 } },
    );
    await waitFor(() => {
      expect(result.current?.label).toBe('1,2');
    });

    rerender({ lat: 3, lon: 4 });
    expect(result.current).toBeNull();

    act(() => {
      resolveSecond(placeFor(3, 4));
    });
    await waitFor(() => {
      expect(result.current?.label).toBe('3,4');
    });
  });
});
