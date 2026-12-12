import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useMapLayerStore } from '@/renderer/stores/mapLayerStore';

import { MeshRadarBasemapUnderlay, plainBasemapAttribution } from './MeshRadarBasemapUnderlay';

const { mapInstance } = vi.hoisted(() => ({
  mapInstance: {
    setView: vi.fn(),
    invalidateSize: vi.fn(),
    getContainer: () => document.createElement('div'),
  },
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('react-leaflet', () => ({
  MapContainer: ({ children, zoomSnap }: { children: React.ReactNode; zoomSnap?: number }) => (
    <div data-testid="map-container" data-zoom-snap={zoomSnap == null ? '' : String(zoomSnap)}>
      {children}
    </div>
  ),
  TileLayer: ({
    url,
    opacity,
    className,
  }: {
    url: string;
    opacity?: number;
    className?: string;
  }) => (
    <div
      data-testid="basemap-tiles"
      data-url={url}
      data-opacity={String(opacity ?? '')}
      className={className}
    />
  ),
  useMap: () => mapInstance,
}));

vi.mock('./leafletMapControls', () => ({
  MapResizeInvalidator: () => null,
}));

describe('MeshRadarBasemapUnderlay', () => {
  beforeEach(() => {
    mapInstance.setView.mockClear();
    useMapLayerStore.setState({ basemapId: 'osm', basemapAutoDayNight: false });
  });

  it('renders a clipped map and attribution for the selected basemap', () => {
    render(
      <MeshRadarBasemapUnderlay lat={38.7} lon={-121.3} rangeKm={20} width={400} height={300} />,
    );
    expect(screen.getByTestId('mesh-radar-basemap-underlay')).toBeInTheDocument();
    expect(screen.getByTestId('basemap-tiles')).toHaveAttribute('data-opacity', '0.4');
    expect(screen.getByTestId('mesh-radar-basemap-attribution')).toBeInTheDocument();
    expect(screen.getByTestId('map-container')).toHaveAttribute('data-zoom-snap', '0');
  });

  it('skips rendering when the frame has no size', () => {
    const { container } = render(
      <MeshRadarBasemapUnderlay lat={38.7} lon={-121.3} rangeKm={20} width={0} height={0} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('flattens attribution HTML to plain text', () => {
    expect(
      plainBasemapAttribution(
        '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
      ),
    ).toBe('© OpenStreetMap');
  });

  it('does not double-unescape ampersand-prefixed entities', () => {
    expect(plainBasemapAttribution('&amp;copy; Example')).toBe('&copy; Example');
  });
});
