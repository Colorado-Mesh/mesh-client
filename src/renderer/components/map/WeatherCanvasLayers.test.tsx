// @vitest-environment jsdom
import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const view = { zoom: 10 };
  const overlay = { addTo: vi.fn() };
  overlay.addTo.mockReturnValue(overlay);
  const handlers: Record<string, (() => void) | undefined> = {};
  const map = {
    getZoom: vi.fn(() => view.zoom),
    getCenter: vi.fn(() => ({ lat: 40, lng: -105 })),
    getSize: vi.fn(() => ({ x: 100, y: 80 })),
    getBounds: vi.fn(() => ({
      getSouth: () => 39,
      getNorth: () => 41,
      getWest: () => -106,
      getEast: () => -104,
    })),
    latLngToContainerPoint: vi.fn(([lat, lon]: [number, number]) => ({
      x: (lon + 106) * 50,
      y: (41 - lat) * 40,
    })),
    containerPointToLatLng: vi.fn(([x, y]: [number, number]) => ({
      lat: 41 - y / 40,
      lng: -106 + x / 50,
    })),
    removeLayer: vi.fn(),
  };
  return {
    view,
    overlay,
    handlers,
    map,
    imageOverlay: vi.fn((...args: unknown[]) => {
      expect(args.length).toBeGreaterThanOrEqual(2);
      return overlay;
    }),
    divIcon: vi.fn((opts: { html: string }) => ({ options: opts })),
    markerProps: [] as Record<string, unknown>[],
  };
});

vi.mock('react-leaflet', () => ({
  useMap: () => mocks.map,
  useMapEvents: (handlers: Record<string, () => void>) => {
    Object.assign(mocks.handlers, handlers);
    return mocks.map;
  },
  Marker: (props: Record<string, unknown>) => {
    mocks.markerProps.push(props);
    return (
      <div
        data-testid="weather-marker"
        data-title={typeof props.title === 'string' ? props.title : ''}
        data-html={(props.icon as { options: { html: string } }).options.html}
        data-pane={typeof props.pane === 'string' ? props.pane : ''}
      />
    );
  },
}));

vi.mock('leaflet', () => ({
  default: {
    imageOverlay: (...args: unknown[]) => mocks.imageOverlay(...args),
    divIcon: (opts: { html: string }) => mocks.divIcon(opts),
  },
}));

import { TemperatureLayer } from './TemperatureLayer';
import { WindLayer } from './WindLayer';

function contextStub() {
  return {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    globalAlpha: 1,
    imageSmoothingEnabled: true,
    scale: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    fill: vi.fn(),
    closePath: vi.fn(),
    setLineDash: vi.fn(),
    fillRect: vi.fn(),
    drawImage: vi.fn(),
    createImageData: vi.fn((w: number, h: number) => ({
      data: new Uint8ClampedArray(w * h * 4),
    })),
    putImageData: vi.fn(),
  };
}

function weatherGrid(points: Record<string, unknown>[]) {
  return {
    provider: 'open-meteo' as const,
    fetchedAtMs: 1,
    stepDeg: 0.5,
    partial: false,
    points: points as never,
  };
}

const windPoints = [
  {
    latitude: 40,
    longitude: -105,
    temperatureC: 10,
    windSpeedMs: 1,
    windDirectionDeg: 90,
    windGustMs: 20,
    precipitationMm: null,
    weatherCode: null,
  },
  {
    latitude: 40.2,
    longitude: -104.9,
    temperatureC: null,
    windSpeedMs: 6,
    windDirectionDeg: 180,
    windGustMs: null,
    precipitationMm: null,
    weatherCode: null,
  },
  {
    latitude: 40.3,
    longitude: -104.8,
    temperatureC: null,
    windSpeedMs: 12,
    windDirectionDeg: 0,
    windGustMs: null,
    precipitationMm: null,
    weatherCode: null,
  },
  {
    latitude: 40.4,
    longitude: -104.7,
    temperatureC: null,
    windSpeedMs: 20,
    windDirectionDeg: 45,
    windGustMs: null,
    precipitationMm: null,
    weatherCode: null,
  },
  {
    latitude: 40.5,
    longitude: -104.6,
    temperatureC: null,
    windSpeedMs: null,
    windDirectionDeg: 45,
    windGustMs: null,
    precipitationMm: null,
    weatherCode: null,
  },
  {
    latitude: 40.6,
    longitude: -104.5,
    temperatureC: null,
    windSpeedMs: 5,
    windDirectionDeg: null,
    windGustMs: null,
    precipitationMm: null,
    weatherCode: null,
  },
];

const tempPoints = windPoints.map((point) => ({
  ...point,
  temperatureC: point.temperatureC ?? 15,
}));

let getContextSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.view.zoom = 10;
  mocks.markerProps.length = 0;
  mocks.handlers.moveend = undefined;
  mocks.handlers.zoomend = undefined;
  const ctx = contextStub();
  getContextSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as never);
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(
    'data:image/png;base64,canvas',
  );
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('WindLayer', () => {
  it('draws arrows, gusts, colors, and nearest labels; redraws on view events and cleans up', () => {
    const { container, unmount } = render(<WindLayer grid={weatherGrid(windPoints)} unit="kmh" />);
    expect(container.querySelectorAll('[data-testid="weather-marker"]')).toHaveLength(4);
    expect(mocks.imageOverlay).toHaveBeenCalledWith(
      'data:image/png;base64,canvas',
      expect.anything(),
      expect.objectContaining({ pane: 'weather-wind', interactive: false }),
    );
    expect(mocks.overlay.addTo).toHaveBeenCalledWith(mocks.map);
    expect(mocks.divIcon).toHaveBeenCalled();

    act(() => {
      mocks.handlers.moveend?.();
    });
    expect(mocks.map.getZoom).toHaveBeenCalled();
    act(() => {
      mocks.handlers.zoomend?.();
    });
    expect(mocks.overlay.addTo).toHaveBeenCalledTimes(3);
    expect(mocks.map.removeLayer).toHaveBeenCalled();

    mocks.map.removeLayer.mockClear();
    unmount();
    expect(mocks.map.removeLayer).toHaveBeenCalledTimes(1);
    expect(mocks.map.removeLayer).toHaveBeenCalledWith(mocks.overlay);
  });

  it('renders no markers below zoom 9, skips drawing when context is unavailable, and handles no points', () => {
    mocks.view.zoom = 8;
    const first = render(<WindLayer grid={weatherGrid(windPoints)} unit="kmh" />);
    expect(first.container.querySelectorAll('[data-testid="weather-marker"]')).toHaveLength(0);
    expect(mocks.imageOverlay).toHaveBeenCalledTimes(1);
    first.unmount();

    mocks.view.zoom = 10;
    getContextSpy.mockReturnValue(null);
    const second = render(<WindLayer grid={weatherGrid(windPoints)} unit="kmh" />);
    expect(second.container.querySelectorAll('[data-testid="weather-marker"]')).toHaveLength(4);
    expect(mocks.imageOverlay).toHaveBeenCalledTimes(1);
    second.unmount();

    mocks.imageOverlay.mockClear();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(contextStub() as never);
    render(<WindLayer grid={weatherGrid([])} unit="kmh" />);
    expect(mocks.imageOverlay).not.toHaveBeenCalled();
  });

  it('limits labels to the 20 nearest points and tolerates null converted values', () => {
    const many = Array.from({ length: 25 }, (_, index) => ({
      ...windPoints[0],
      latitude: 40 + index * 0.01,
      longitude: -105 + index * 0.01,
    }));
    render(<WindLayer grid={weatherGrid(many)} unit="kmh" />);
    expect(mocks.markerProps.length).toBe(20);
    expect(mocks.imageOverlay).toHaveBeenCalled();
  });
});

describe('TemperatureLayer', () => {
  it('rasterizes interpolated colors, labels nearest points, and handles redraw events', () => {
    const { container, unmount } = render(
      <TemperatureLayer grid={weatherGrid(tempPoints)} unit="f" />,
    );
    expect(container.querySelectorAll('[data-testid="weather-marker"]')).toHaveLength(6);
    expect(mocks.imageOverlay).toHaveBeenCalledWith(
      'data:image/png;base64,canvas',
      expect.anything(),
      expect.objectContaining({ pane: 'weather-temp', interactive: false }),
    );
    expect(mocks.markerProps[0]).toMatchObject({ pane: 'weather-temp', interactive: false });
    act(() => {
      mocks.handlers.moveend?.();
    });
    expect(mocks.map.getZoom).toHaveBeenCalled();
    mocks.map.removeLayer.mockClear();
    unmount();
    expect(mocks.map.removeLayer).toHaveBeenCalledTimes(1);
    expect(mocks.map.removeLayer).toHaveBeenCalledWith(mocks.overlay);
  });

  it('returns null below zoom 8 or with fewer than two valid points and tolerates missing context', () => {
    mocks.view.zoom = 7;
    const lowZoom = render(<TemperatureLayer grid={weatherGrid(tempPoints)} unit="c" />);
    expect(lowZoom.container.querySelectorAll('[data-testid="weather-marker"]')).toHaveLength(0);
    lowZoom.unmount();

    mocks.view.zoom = 10;
    mocks.imageOverlay.mockClear();
    const onePoint = render(
      <TemperatureLayer grid={weatherGrid([{ ...tempPoints[0], temperatureC: 10 }])} unit="c" />,
    );
    expect(onePoint.container.querySelectorAll('[data-testid="weather-marker"]')).toHaveLength(1);
    expect(mocks.imageOverlay).not.toHaveBeenCalled();
    onePoint.unmount();

    mocks.imageOverlay.mockClear();
    getContextSpy.mockReturnValue(null);
    const noContext = render(<TemperatureLayer grid={weatherGrid(tempPoints)} unit="c" />);
    expect(noContext.container.querySelectorAll('[data-testid="weather-marker"]')).toHaveLength(6);
    expect(mocks.imageOverlay).not.toHaveBeenCalled();
  });

  it('limits labels to the 20 nearest points and skips color when interpolation is null', () => {
    const many = Array.from({ length: 25 }, (_, index) => ({
      ...tempPoints[0],
      latitude: 40 + index * 0.05,
      longitude: -105 + index * 0.05,
      temperatureC: 20,
    }));
    mocks.map.containerPointToLatLng.mockReturnValue({ lat: 0, lng: 0 });
    render(<TemperatureLayer grid={weatherGrid(many)} unit="f" />);
    expect(mocks.markerProps).toHaveLength(20);
    expect(mocks.imageOverlay).toHaveBeenCalled();
  });
});
