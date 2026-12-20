// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts ? `${key}:${JSON.stringify(opts)}` : key,
  }),
}));

import ReticulumMapPanel from '@/renderer/components/ReticulumMapPanel';
import { hydrateAxeThemeColors } from '@/renderer/lib/a11yTestHelpers';
import { useIncidentStore } from '@/renderer/stores/incidentStore';
import { useMapLayerStore } from '@/renderer/stores/mapLayerStore';
import { useReticulumDiscoveryMapStore } from '@/renderer/stores/reticulumDiscoveryMapStore';

const flyToMock = vi.fn();

const {
  mapContainerMock,
  markerMock,
  fetchReticulumRmapDiscoveredMock,
  isReticulumSidecarRunningMock,
  peerStoreState,
  markerLastPropsRef,
} = vi.hoisted(() => {
  const markerLastPropsRef = {
    current: undefined as { eventHandlers?: { click?: () => void } } | undefined,
  };
  return {
    mapContainerMock: vi.fn(({ children }: { children: React.ReactNode }) => (
      <div data-testid="map-container">{children}</div>
    )),
    markerMock: vi.fn((props: { eventHandlers?: { click?: () => void } }) => {
      markerLastPropsRef.current = props;
      return null;
    }),
    fetchReticulumRmapDiscoveredMock: vi.fn().mockResolvedValue([]),
    isReticulumSidecarRunningMock: vi.fn().mockResolvedValue(true),
    peerStoreState: { peers: new Map<string, unknown>() },
    markerLastPropsRef,
  };
});

const reticulumMapInstance = {
  setView: vi.fn(),
  fitBounds: vi.fn(),
  flyTo: flyToMock,
  getPane: vi.fn().mockReturnValue(null),
  createPane: vi.fn().mockReturnValue({ style: {} }),
  getBounds: vi.fn().mockReturnValue({
    getNorth: () => 1,
    getSouth: () => 0,
    getEast: () => 1,
    getWest: () => 0,
  }),
  getZoom: vi.fn().mockReturnValue(3),
  attributionControl: { addAttribution: vi.fn(), removeAttribution: vi.fn() },
};

vi.mock('react-leaflet', () => ({
  MapContainer: mapContainerMock,
  TileLayer: () => null,
  Marker: markerMock,
  Popup: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  useMap: () => reticulumMapInstance,
  useMapEvents: () => reticulumMapInstance,
}));

vi.mock('@/renderer/lib/reticulum/reticulumSidecarReads', () => ({
  fetchReticulumRmapDiscovered: fetchReticulumRmapDiscoveredMock,
  isReticulumSidecarRunning: isReticulumSidecarRunningMock,
}));

vi.mock('@/renderer/components/map/leafletMapControls', () => ({
  ensureMapStyles: vi.fn(),
  LocateMeControl: () => null,
  MapResizeInvalidator: () => null,
  MapViewportSaver: () => null,
  flyMapToBounds: vi.fn(),
}));

vi.mock('@/renderer/components/map/emcommMapLayers', () => ({
  IncidentMarkersLayer: () => <div data-testid="incident-markers-layer" />,
  MeasureControl: () => null,
  MgrsGridLayer: () => <div data-testid="mgrs-grid-layer" />,
  incidentMarkersFrom: (
    incidents: Record<string, { status: string; lat?: number; lon?: number }>,
  ) =>
    Object.values(incidents).filter(
      (inc) =>
        inc.status !== 'resolved' &&
        typeof inc.lat === 'number' &&
        typeof inc.lon === 'number' &&
        Number.isFinite(inc.lat) &&
        Number.isFinite(inc.lon),
    ),
}));

vi.mock('@/renderer/stores/reticulumPeerStore', () => ({
  useReticulumPeerStore: (selector: (s: { peers: Map<string, unknown> }) => unknown) =>
    selector(peerStoreState),
}));

describe('ReticulumMapPanel', () => {
  beforeEach(() => {
    useReticulumDiscoveryMapStore.getState().clear();
    useIncidentStore.getState().clearAll();
    useMapLayerStore.setState({ showIncidents: true });
    peerStoreState.peers = new Map();
    flyToMock.mockClear();
    markerMock.mockClear();
    markerLastPropsRef.current = undefined;
    fetchReticulumRmapDiscoveredMock.mockReset();
    fetchReticulumRmapDiscoveredMock.mockResolvedValue([]);
    isReticulumSidecarRunningMock.mockReset();
    isReticulumSidecarRunningMock.mockResolvedValue(true);
  });

  it('shows empty state when stack is off', () => {
    render(<ReticulumMapPanel stackConfigured={false} />);
    expect(screen.getByText('reticulumMap.empty.stackOff')).toBeInTheDocument();
    expect(screen.getByTestId('map-container')).toBeInTheDocument();
  });

  it('keeps the map and its z-[1000] controls in their own layer, under any dialog', () => {
    render(<ReticulumMapPanel stackConfigured={false} />);
    const map = screen.getByTestId('map-container').parentElement;
    expect(map).toHaveAttribute('aria-label', 'reticulumMap.title');
    expect(map?.className).toMatch(/\bisolate\b/);
  });

  it('renders MECP incident markers even when RMAP discovery is empty', () => {
    useIncidentStore.setState({
      incidents: {
        'inc-1': {
          id: 'inc-1',
          protocol: 'reticulum',
          protocolsSeen: ['reticulum'],
          severity: 0,
          codes: ['M01'],
          freetext: '40.0,-105.0 help',
          senderId: 'peer-a',
          senderName: 'Alice',
          channel: null,
          receivedAt: 1,
          lastSeenAt: 1,
          lat: 40,
          lon: -105,
          coordsSource: 'message',
          messageIds: [],
          ackCount: 0,
          ackPeerIds: [],
          beaconActive: false,
          beaconAcked: false,
          isDrill: false,
          status: 'open',
        },
      },
    });
    render(<ReticulumMapPanel stackConfigured={true} />);
    expect(screen.getByTestId('incident-markers-layer')).toBeInTheDocument();
    expect(screen.queryByText('reticulumMap.empty.noDiscoveries')).not.toBeInTheDocument();
  });

  it('renders global map link', () => {
    render(<ReticulumMapPanel stackConfigured={false} />);
    const link = screen.getByRole('link', { name: 'reticulumMap.openGlobalMapAria' });
    expect(link).toHaveAttribute('href', 'https://rmap.world/');
  });

  it('links Docs to the maps guide', () => {
    render(<ReticulumMapPanel stackConfigured={false} />);
    expect(screen.getByRole('link', { name: 'common.docsLink' })).toHaveAttribute(
      'href',
      'https://colorado-mesh.github.io/mesh-client/maps/',
    );
  });

  it('renders the shared layers panel with global layer toggles', () => {
    useMapLayerStore.setState({ layersPanelOpen: false, showMgrsGrid: false });
    render(<ReticulumMapPanel stackConfigured={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'mapPanel.layerControlsAria' }));
    expect(
      screen.getByRole('combobox', { name: 'mapPanel.basemapSelectAria' }),
    ).toBeInTheDocument();
    expect(screen.queryByTestId('mgrs-grid-layer')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: 'mapPanel.layerMgrsGrid' }));
    expect(useMapLayerStore.getState().showMgrsGrid).toBe(true);
    expect(screen.getByTestId('mgrs-grid-layer')).toBeInTheDocument();
    expect(
      screen.getByRole('checkbox', { name: 'mapPanel.layerWeatherForecasts' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: 'mapPanel.layerNodes' })).not.toBeInTheDocument();
  });

  it('has no axe violations with the layers panel open', async () => {
    useMapLayerStore.setState({ layersPanelOpen: true });
    const { container } = render(<ReticulumMapPanel stackConfigured={false} />);
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
    useMapLayerStore.setState({ layersPanelOpen: false });
  });

  it('renders markers when discoveries exist', () => {
    useReticulumDiscoveryMapStore.getState().setDiscovered([
      {
        discovery_hash: 'abc',
        transport_id: 'aa'.repeat(16),
        discovery_name: 'LoRa Node',
        interface_type: 'RNodeInterface',
        latitude: 40,
        longitude: -105,
        height: 0,
        transport_enabled: true,
        hops: 1,
        stamp_value: 14,
        discovered: 1,
        last_heard: Math.floor(Date.now() / 1000),
        heard_count: 1,
        status: 'available',
        has_coordinates: true,
      },
    ]);
    render(<ReticulumMapPanel stackConfigured={true} />);
    expect(screen.getByTestId('map-container')).toBeInTheDocument();
    expect(screen.getByText('LoRa Node')).toBeInTheDocument();
  });

  it('flies the map when a coord-known list row is clicked', () => {
    useReticulumDiscoveryMapStore.getState().setDiscovered([
      {
        discovery_hash: 'abc',
        transport_id: 'aa'.repeat(16),
        discovery_name: 'LoRa Node',
        interface_type: 'RNodeInterface',
        latitude: 40,
        longitude: -105,
        height: 0,
        transport_enabled: true,
        hops: 1,
        stamp_value: 14,
        discovered: 1,
        last_heard: Math.floor(Date.now() / 1000),
        heard_count: 1,
        status: 'available',
        has_coordinates: true,
      },
    ]);
    render(<ReticulumMapPanel stackConfigured={true} />);
    fireEvent.click(
      screen.getByRole('button', {
        name: 'reticulumMap.openNodeAria:{"name":"LoRa Node"}',
      }),
    );
    expect(flyToMock).toHaveBeenCalledWith([40, -105], 14, { duration: 0.5 });
  });

  it('shows scroll-to-top after the discovery list scrolls down', () => {
    useReticulumDiscoveryMapStore.getState().setDiscovered(
      Array.from({ length: 40 }, (_, index) => ({
        discovery_hash: `hash-${index}`,
        transport_id: index.toString(16).padStart(2, '0').repeat(16),
        discovery_name: `Node ${index}`,
        interface_type: 'RNodeInterface',
        latitude: 40 + index * 0.01,
        longitude: -105,
        height: 0,
        transport_enabled: true,
        hops: 1,
        stamp_value: 14,
        discovered: 1,
        last_heard: Math.floor(Date.now() / 1000),
        heard_count: 1,
        status: 'available',
        has_coordinates: true,
      })),
    );
    render(<ReticulumMapPanel stackConfigured={true} />);
    const list = screen.getByRole('list');
    for (const scrollTop of [3, 200]) {
      Object.defineProperty(list, 'scrollTop', { value: scrollTop, configurable: true });
      fireEvent.scroll(list);
      expect(screen.queryByRole('button', { name: 'aria.backToTop' })).not.toBeInTheDocument();
    }
    Object.defineProperty(list, 'scrollTop', { value: 201, configurable: true });
    fireEvent.scroll(list);
    expect(screen.getByRole('button', { name: 'aria.backToTop' })).toBeInTheDocument();
  });

  it('shows refresh error without clearing existing discoveries', async () => {
    useReticulumDiscoveryMapStore.getState().setDiscovered([
      {
        discovery_hash: 'abc',
        transport_id: 'aa'.repeat(16),
        discovery_name: 'LoRa Node',
        interface_type: 'RNodeInterface',
        latitude: 40,
        longitude: -105,
        height: 0,
        transport_enabled: true,
        hops: 1,
        stamp_value: 14,
        discovered: 1,
        last_heard: Math.floor(Date.now() / 1000),
        heard_count: 1,
        status: 'available',
        has_coordinates: true,
      },
    ]);
    fetchReticulumRmapDiscoveredMock.mockRejectedValue(new Error('sidecar timeout'));
    render(<ReticulumMapPanel stackConfigured={true} />);
    expect(await screen.findByText(/reticulumMap\.refreshFailed/)).toBeInTheDocument();
    expect(screen.getByText('LoRa Node')).toBeInTheDocument();
  });

  it('calls onPeerClick with peerDetailHash when marker is clicked', () => {
    const onPeerClick = vi.fn();
    const transportId = 'deadbeef'.repeat(4);
    peerStoreState.peers = new Map([
      [transportId, { destination_hash: transportId, hops: 1, last_seen: 1 }],
    ]);
    useReticulumDiscoveryMapStore.getState().setDiscovered([
      {
        discovery_hash: 'abc',
        transport_id: transportId,
        discovery_name: 'LoRa Node',
        interface_type: 'RNodeInterface',
        latitude: 40,
        longitude: -105,
        height: 0,
        transport_enabled: true,
        hops: 1,
        stamp_value: 14,
        discovered: 1,
        last_heard: Math.floor(Date.now() / 1000),
        heard_count: 1,
        status: 'available',
        has_coordinates: true,
      },
    ]);
    render(<ReticulumMapPanel stackConfigured={true} onPeerClick={onPeerClick} />);
    markerLastPropsRef.current?.eventHandlers?.click?.();
    expect(onPeerClick).toHaveBeenCalledWith(transportId);
  });

  it('has no serious axe violations on filter pills', async () => {
    useReticulumDiscoveryMapStore.getState().setDiscovered([
      {
        discovery_hash: 'abc',
        transport_id: 'aa'.repeat(16),
        discovery_name: 'LoRa Node',
        interface_type: 'RNodeInterface',
        latitude: 40,
        longitude: -105,
        height: 0,
        transport_enabled: true,
        hops: 1,
        stamp_value: 14,
        discovered: 1,
        last_heard: Math.floor(Date.now() / 1000),
        heard_count: 1,
        status: 'available',
        has_coordinates: true,
      },
    ]);
    const { container } = render(<ReticulumMapPanel stackConfigured={true} />);
    hydrateAxeThemeColors(container);
    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });

  it('invalidates an in-flight refresh when the stack turns off', async () => {
    let resolveRunning: ((running: boolean) => void) | undefined;
    isReticulumSidecarRunningMock.mockReturnValueOnce(
      new Promise<boolean>((resolve) => {
        resolveRunning = resolve;
      }),
    );
    fetchReticulumRmapDiscoveredMock.mockResolvedValue([
      {
        discovery_hash: 'abc',
        transport_id: 'aa'.repeat(16),
        discovery_name: 'Stale Node',
        interface_type: 'RNodeInterface',
        latitude: 40,
        longitude: -105,
        height: 0,
        transport_enabled: true,
        hops: 1,
        stamp_value: 14,
        discovered: 1,
        last_heard: Math.floor(Date.now() / 1000),
        heard_count: 1,
        status: 'available',
        has_coordinates: true,
      },
    ]);

    const { rerender } = render(<ReticulumMapPanel stackConfigured={true} />);
    await waitFor(() => {
      expect(isReticulumSidecarRunningMock).toHaveBeenCalled();
    });
    expect(useReticulumDiscoveryMapStore.getState().loading).toBe(true);

    rerender(<ReticulumMapPanel stackConfigured={false} />);
    expect(useReticulumDiscoveryMapStore.getState().loading).toBe(false);
    expect(useReticulumDiscoveryMapStore.getState().discovered).toEqual([]);

    await act(async () => {
      resolveRunning?.(true);
      await Promise.resolve();
    });
    expect(fetchReticulumRmapDiscoveredMock).not.toHaveBeenCalled();
    expect(useReticulumDiscoveryMapStore.getState().discovered).toEqual([]);
  });

  it('LIVE-07: wraps RMAP publish settings and App GPS settings links in a flex gap container above map controls', () => {
    render(
      <ReticulumMapPanel
        stackConfigured={false}
        onOpenRmapSettings={vi.fn()}
        onOpenAppGpsSettings={vi.fn()}
      />,
    );
    const publishBtn = screen.getByRole('button', { name: 'reticulumMap.openPublishSettings' });
    const gpsBtn = screen.getByRole('button', { name: 'reticulumRmapDiscovery.openAppGps' });
    expect(publishBtn.parentElement).toBe(gpsBtn.parentElement);
    expect(publishBtn.parentElement?.className).toContain('flex');
    expect(publishBtn.parentElement?.className).toContain('gap-x-4');

    // Empty-state overlay container uses z-[1005] and narrow-viewport bottom alignment so top-right/left controls do not obscure it.
    const overlay = publishBtn.closest('.absolute.inset-0');
    expect(overlay?.className).toContain('z-[1005]');
    expect(overlay?.className).toContain('items-end');
    expect(overlay?.className).toContain('sm:items-center');
  });
});
