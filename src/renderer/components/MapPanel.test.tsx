import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '../lib/a11yTestHelpers';
import { installDevElectronApiStubIfNeeded } from '../lib/devElectronApiStub';
import type { OurPosition } from '../lib/gpsSource';
import { MAP_BASEMAPS } from '../lib/mapBasemapUtils';
import type { PathRecord } from '../lib/pathHistoryTypes';
import type { MeshNode } from '../lib/types';
import { useMapLayerStore } from '../stores/mapLayerStore';
import { usePathHistoryStore } from '../stores/pathHistoryStore';
import { usePositionHistoryStore } from '../stores/positionHistoryStore';
import { useWeatherForecastStore } from '../stores/weatherForecastStore';
import MapPanel from './MapPanel';

vi.mock('./map/LiveTrafficPanel', () => ({
  default: ({
    active = true,
    ourPosition,
  }: {
    active?: boolean;
    ourPosition?: OurPosition | null;
  }) =>
    active ? (
      <div data-testid="live-traffic-panel" data-position={JSON.stringify(ourPosition)} />
    ) : null,
}));

const {
  leafletIconMock,
  mapContainerMock,
  markerMock,
  circleMock,
  polylineMock,
  tileLayerMock,
  diagnosticsStoreState,
} = vi.hoisted(() => ({
  leafletIconMock: vi.fn().mockReturnValue({}),
  mapContainerMock: vi.fn(({ children }: { children: React.ReactNode }) => (
    <div data-testid="map-container">{children}</div>
  )),
  markerMock: vi.fn(() => null),
  circleMock: vi.fn(() => null),
  polylineMock: vi.fn(() => null),
  tileLayerMock: vi.fn(() => null),
  diagnosticsStoreState: {
    diagnosticRows: [] as unknown[],
    anomalyHalosEnabled: false,
    congestionHalosEnabled: false,
  },
}));

vi.mock('../stores/diagnosticsStore', () => ({
  useDiagnosticsStore: (selector: (s: unknown) => unknown) => selector(diagnosticsStoreState),
}));

const mapViewportStoreState = {
  viewport: null,
  setViewport: vi.fn(),
  pendingFocus: null as null | { nodeId: number; lat: number; lon: number; zoom?: number },
  requestFocus: vi.fn(),
  clearPendingFocus: vi.fn(() => {
    mapViewportStoreState.pendingFocus = null;
  }),
  pendingMapMode: null as null | 'overview' | 'traffic' | 'radar',
  requestMapMode: vi.fn((mode: 'overview' | 'traffic' | 'radar') => {
    mapViewportStoreState.pendingMapMode = mode;
  }),
  clearPendingMapMode: vi.fn(() => {
    mapViewportStoreState.pendingMapMode = null;
  }),
};
type MapViewportSnapshot = typeof mapViewportStoreState;
const mapViewportSubscribers = new Set<
  (next: MapViewportSnapshot, previous: MapViewportSnapshot) => void
>();

vi.mock('../stores/mapViewportStore', () => ({
  useMapViewportStore: Object.assign(
    (selector: (s: unknown) => unknown) => selector(mapViewportStoreState),
    {
      getState: () => mapViewportStoreState,
      subscribe: (listener: (next: MapViewportSnapshot, previous: MapViewportSnapshot) => void) => {
        mapViewportSubscribers.add(listener);
        return () => mapViewportSubscribers.delete(listener);
      },
    },
  ),
}));

vi.mock('./map/MeshRadarView', () => ({
  MeshRadarView: () => <div data-testid="mesh-radar-view" />,
}));

// Leaflet doesn't work in jsdom — mock react-leaflet
const mockMapInstance = {
  fitBounds: vi.fn(),
  flyTo: vi.fn(),
  setView: vi.fn(),
  getZoom: vi.fn().mockReturnValue(10),
  on: vi.fn(),
  off: vi.fn(),
  getPane: vi.fn().mockReturnValue(null),
  // MapResizeInvalidator: re-measure on activation and container resize.
  invalidateSize: vi.fn(),
  getContainer: vi.fn(() => document.createElement('div')),
  createPane: vi.fn().mockReturnValue({ style: {} }),
  getBounds: vi.fn().mockReturnValue({
    isValid: () => false,
    getNorth: () => 1,
    getSouth: () => 0,
    getEast: () => 1,
    getWest: () => 0,
  }),
  attributionControl: { addAttribution: vi.fn(), removeAttribution: vi.fn() },
};

vi.mock('react-leaflet', () => ({
  MapContainer: mapContainerMock,
  TileLayer: tileLayerMock,
  Marker: markerMock,
  Popup: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Polyline: polylineMock,
  CircleMarker: () => null,
  Circle: circleMock,
  Rectangle: () => null,
  Tooltip: () => null,
  useMap: () => mockMapInstance,
  useMapEvents: () => mockMapInstance,
}));

vi.mock('react-leaflet-cluster', () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock('leaflet', () => ({
  default: {
    divIcon: vi.fn().mockReturnValue({}),
    icon: leafletIconMock,
    latLngBounds: vi.fn().mockReturnValue({ isValid: () => false }),
  },
  divIcon: vi.fn().mockReturnValue({}),
  icon: leafletIconMock,
  latLngBounds: vi.fn().mockReturnValue({ isValid: () => false }),
  DomEvent: {
    disableClickPropagation: vi.fn(),
    disableScrollPropagation: vi.fn(),
    off: vi.fn(),
  },
}));

const defaultFilter = {
  enabled: false,
  maxDistance: 500,
  unit: 'miles' as const,
  hideMqttOnly: false,
};

describe('MapPanel accessibility', () => {
  beforeEach(() => {
    diagnosticsStoreState.diagnosticRows = [];
    diagnosticsStoreState.anomalyHalosEnabled = false;
    diagnosticsStoreState.congestionHalosEnabled = false;
    usePositionHistoryStore.setState({ history: new Map(), showPaths: true });
    markerMock.mockClear();
    circleMock.mockClear();
    polylineMock.mockClear();
    tileLayerMock.mockClear();
    mockMapInstance.flyTo.mockClear();
  });

  it.each(['meshcore', 'meshtastic', 'meshcom'] as const)(
    'opens traffic mode for %s and returns to the overview',
    async (protocol) => {
      const user = userEvent.setup();
      render(
        <MapPanel
          nodes={new Map()}
          myNodeNum={1}
          locationFilter={defaultFilter}
          protocol={protocol}
          meshcorePackets={protocol === 'meshcore' ? [] : undefined}
          meshtasticPackets={protocol === 'meshtastic' ? [] : undefined}
          meshcomPackets={protocol === 'meshcom' ? [] : undefined}
        />,
      );
      expect(screen.queryByTestId('live-traffic-panel')).toBeNull();
      await user.click(screen.getByRole('button', { name: 'Live traffic' }));
      expect(await screen.findByTestId('live-traffic-panel')).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Overview' }));
      expect(screen.queryByTestId('live-traffic-panel')).toBeNull();
      expect(screen.getByTestId('map-container')).toBeInTheDocument();
    },
  );

  it('links Docs to the maps guide when live traffic modes are available', () => {
    render(
      <MapPanel
        nodes={new Map()}
        myNodeNum={1}
        locationFilter={defaultFilter}
        protocol="meshtastic"
        meshtasticPackets={[]}
      />,
    );
    expect(screen.getByRole('link', { name: /docs/i })).toHaveAttribute(
      'href',
      'https://colorado-mesh.github.io/mesh-client/maps/',
    );
  });

  it('links MeshMap on MeshCom overview and exposes Send POS when wired', async () => {
    const user = userEvent.setup();
    const onSendPositionOnAir = vi.fn().mockResolvedValue(undefined);
    render(
      <MapPanel
        nodes={new Map()}
        myNodeNum={1}
        locationFilter={defaultFilter}
        protocol="meshcom"
        onSendPositionOnAir={onSendPositionOnAir}
      />,
    );
    expect(screen.getByRole('link', { name: /Open MeshCom MeshMap/i })).toHaveAttribute(
      'href',
      'https://meshmap.oevsv.at/',
    );
    await user.click(screen.getByRole('button', { name: /Send MeshCom position on the air/i }));
    expect(onSendPositionOnAir).toHaveBeenCalled();
  });

  it('does not show MeshMap link on MeshCore overview', () => {
    render(
      <MapPanel
        nodes={new Map()}
        myNodeNum={1}
        locationFilter={defaultFilter}
        protocol="meshcore"
        meshcorePackets={[]}
      />,
    );
    expect(screen.queryByRole('link', { name: /Open MeshCom MeshMap/i })).toBeNull();
  });

  it.each(['meshcore', 'meshtastic', 'meshcom'] as const)(
    'restores %s traffic mode after leaving the map without keeping its map DOM alive',
    async (protocol) => {
      const user = userEvent.setup();
      const props = {
        nodes: new Map<number, MeshNode>(),
        myNodeNum: 1,
        locationFilter: defaultFilter,
        protocol,
        meshcorePackets: protocol === 'meshcore' ? [] : undefined,
        meshtasticPackets: protocol === 'meshtastic' ? [] : undefined,
        meshcomPackets: protocol === 'meshcom' ? [] : undefined,
      };
      const view = render(<MapPanel {...props} />);
      await user.click(screen.getByRole('button', { name: 'Live traffic' }));
      expect(await screen.findByTestId('live-traffic-panel')).toBeInTheDocument();
      view.rerender(<MapPanel {...props} active={false} />);
      expect(screen.queryByTestId('live-traffic-panel')).toBeNull();
      expect(screen.queryByTestId('map-container')).toBeNull();
      view.rerender(<MapPanel {...props} active />);
      expect(screen.getByRole('button', { name: 'Live traffic' })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      expect(screen.getByTestId('live-traffic-panel')).toBeInTheDocument();
    },
  );

  it('keeps traffic controls absent when packet inputs are unsupported', () => {
    render(
      <MapPanel
        nodes={new Map()}
        myNodeNum={1}
        locationFilter={defaultFilter}
        protocol="reticulum"
      />,
    );
    expect(screen.queryByRole('button', { name: 'Live traffic' })).toBeNull();
  });

  it('draws no basemap on the plain-browser dev bridge, where every tile would fail', () => {
    const renderMap = () =>
      render(
        <MapPanel
          nodes={new Map()}
          myNodeNum={1}
          locationFilter={defaultFilter}
          ourPosition={null}
          onLocateMe={vi.fn().mockResolvedValue(null)}
        />,
      );
    const { unmount } = renderMap();
    expect(tileLayerMock).toHaveBeenCalled();
    unmount();
    tileLayerMock.mockClear();

    const realApi = window.electronAPI;
    // @ts-expect-error test setup: no preload, as in a plain browser tab
    delete window.electronAPI;
    vi.stubEnv('DEV', true);
    try {
      expect(installDevElectronApiStubIfNeeded()).toBe(true);
      renderMap();
      expect(tileLayerMock).not.toHaveBeenCalled();
      // With no tile layer to inherit it from, the map states its own max zoom; marker clustering
      // throws without one.
      expect(mapContainerMock.mock.lastCall?.[0]).toMatchObject({ maxZoom: 18 });
    } finally {
      vi.unstubAllEnvs();
      window.electronAPI = realApi;
    }
  });

  it('adds wifi icon badge to repeater map markers', () => {
    leafletIconMock.mockClear();
    const nowSec = Math.floor(Date.now() / 1000);
    const nodes = new Map([
      [
        1,
        {
          node_id: 1,
          long_name: 'Repeater Alpha',
          short_name: 'RPTA',
          hw_model: 'Repeater',
          snr: 0,
          battery: 0,
          last_heard: nowSec,
          latitude: 40.185,
          longitude: -105.073,
        },
      ],
      [
        2,
        {
          node_id: 2,
          long_name: 'User Node',
          short_name: 'USER',
          hw_model: 'T-Echo',
          snr: 0,
          battery: 0,
          last_heard: nowSec,
          latitude: 40.186,
          longitude: -105.074,
        },
      ],
    ]);

    render(
      <MapPanel
        nodes={nodes}
        myNodeNum={2}
        locationFilter={defaultFilter}
        ourPosition={null}
        onLocateMe={vi.fn().mockResolvedValue(null)}
        protocol="meshcore"
      />,
    );

    const iconCalls = leafletIconMock.mock.calls.map((call) => call[0] as { iconUrl?: string });
    const markerIcons = iconCalls.filter((call) => typeof call.iconUrl === 'string');
    expect(markerIcons.length).toBeGreaterThan(0);

    const decodedSvgs = markerIcons.map((call) => decodeURIComponent(call.iconUrl!));
    // Repeater marker should include the wifi icon path inside a badge circle
    expect(
      decodedSvgs.some((svg) => svg.includes('scale(0.4167)') && svg.includes('M1 9l2 2c4.97')),
    ).toBe(true);
    // Non-repeater marker should not have the badge
    expect(decodedSvgs.some((svg) => !svg.includes('scale(0.4167)'))).toBe(true);
  });

  it('filters meshcore repeater contacts from meshtastic map view', () => {
    leafletIconMock.mockClear();
    const nowSec = Math.floor(Date.now() / 1000);
    const nodes = new Map([
      [
        101,
        {
          node_id: 101,
          long_name: 'MeshCore Repeater',
          short_name: 'MCRP',
          hw_model: 'Repeater',
          snr: 0,
          battery: 0,
          last_heard: nowSec,
          latitude: 40.2,
          longitude: -105.1,
        },
      ],
      [
        202,
        {
          node_id: 202,
          long_name: 'Meshtastic Node',
          short_name: 'MTST',
          hw_model: 'T-Echo',
          snr: 0,
          battery: 0,
          last_heard: nowSec,
          latitude: 40.21,
          longitude: -105.11,
        },
      ],
    ]);

    render(
      <MapPanel
        nodes={nodes}
        myNodeNum={202}
        locationFilter={defaultFilter}
        ourPosition={null}
        onLocateMe={vi.fn().mockResolvedValue(null)}
        protocol="meshtastic"
      />,
    );

    const iconCalls = leafletIconMock.mock.calls.map((call) => call[0] as { iconUrl?: string });
    const markerIcons = iconCalls.filter((call) => typeof call.iconUrl === 'string');
    const decodedSvgs = markerIcons.map((call) => decodeURIComponent(call.iconUrl!));
    expect(decodedSvgs.some((svg) => svg.includes('M1 9l2 2c4.97'))).toBe(false);
  });

  it('filters meshcore room contacts from meshtastic map view', () => {
    leafletIconMock.mockClear();
    const nowSec = Math.floor(Date.now() / 1000);
    const nodes = new Map([
      [
        301,
        {
          node_id: 301,
          long_name: 'MeshCore Room',
          short_name: 'ROOM',
          hw_model: 'Room',
          snr: 0,
          battery: 0,
          last_heard: nowSec,
          latitude: 40.22,
          longitude: -105.12,
        },
      ],
      [
        404,
        {
          node_id: 404,
          long_name: 'Meshtastic Node',
          short_name: 'MTST',
          hw_model: 'T-Echo',
          snr: 0,
          battery: 0,
          last_heard: nowSec,
          latitude: 40.23,
          longitude: -105.13,
        },
      ],
    ]);

    render(
      <MapPanel
        nodes={nodes}
        myNodeNum={404}
        locationFilter={defaultFilter}
        ourPosition={null}
        onLocateMe={vi.fn().mockResolvedValue(null)}
        protocol="meshtastic"
      />,
    );

    const iconCalls = leafletIconMock.mock.calls.map((call) => call[0] as { iconUrl?: string });
    const markerIcons = iconCalls.filter((call) => typeof call.iconUrl === 'string');
    const decodedSvgs = markerIcons.map((call) => decodeURIComponent(call.iconUrl!));
    // Room badge path fragment from NODE_BADGE_PATHS.room — must not appear when MeshCore room is filtered out.
    expect(decodedSvgs.some((svg) => svg.includes('M8,2H16A2,2'))).toBe(false);
  });

  it('renders circle overlays when enabled regardless of node count', () => {
    diagnosticsStoreState.congestionHalosEnabled = true;
    const nowSec = Math.floor(Date.now() / 1000);
    const nodes = new Map(
      Array.from({ length: 1000 }, (_, i) => [
        i + 1,
        {
          node_id: i + 1,
          long_name: `Node-${i + 1}`,
          short_name: `N${i + 1}`,
          hw_model: 'T-Echo',
          snr: 0,
          battery: 0,
          last_heard: nowSec,
          latitude: 40 + i * 0.0001,
          longitude: -105 - i * 0.0001,
          channel_utilization: 18,
        },
      ]),
    );

    render(
      <MapPanel
        nodes={nodes}
        myNodeNum={1}
        locationFilter={defaultFilter}
        ourPosition={null}
        onLocateMe={vi.fn().mockResolvedValue(null)}
      />,
    );

    expect(circleMock).toHaveBeenCalled();
  });

  it('root element has h-full so Leaflet container receives a non-zero height', () => {
    // Leaflet resolves height:100% on MapContainer against its parent's explicit height.
    // If the root div loses h-full, MapContainer collapses to 0px and the map goes blank.
    const { container } = render(
      <MapPanel
        nodes={new Map()}
        myNodeNum={0}
        locationFilter={defaultFilter}
        ourPosition={null}
        onLocateMe={vi.fn().mockResolvedValue(null)}
      />,
    );
    const root = container.firstElementChild as HTMLElement;
    expect(root.className).toMatch(/\bh-full\b/);
    // Leaflet's panes and the z-[1000] controls stay inside the map, under any z-50 dialog.
    expect(root.className).toMatch(/\bisolate\b/);
  });

  it('has no axe violations with empty nodes', async () => {
    const { container } = render(
      <MapPanel
        nodes={new Map()}
        myNodeNum={0}
        locationFilter={defaultFilter}
        ourPosition={null}
        onLocateMe={vi.fn().mockResolvedValue(null)}
      />,
    );
    // Exclude the mocked leaflet map container from axe scope
    // (third-party DOM with potentially non-standard attributes)
    hydrateAxeThemeColors(container);
    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });

  it('does not re-render MapContainer when path history updates', () => {
    mapContainerMock.mockClear();
    usePathHistoryStore.setState({ records: new Map(), lruOrder: [] });

    const nowSec = Math.floor(Date.now() / 1000);
    const nodes = new Map([
      [
        2,
        {
          node_id: 2,
          long_name: 'User Node',
          short_name: 'USER',
          hw_model: 'T-Echo',
          snr: 0,
          battery: 0,
          last_heard: nowSec,
          latitude: 40.186,
          longitude: -105.074,
        },
      ],
      [
        3,
        {
          node_id: 3,
          long_name: 'Peer Node',
          short_name: 'PEER',
          hw_model: 'T-Echo',
          snr: 0,
          battery: 0,
          last_heard: nowSec,
          latitude: 40.19,
          longitude: -105.08,
        },
      ],
    ]);

    render(
      <MapPanel
        nodes={nodes}
        myNodeNum={2}
        locationFilter={defaultFilter}
        ourPosition={null}
        onLocateMe={vi.fn().mockResolvedValue(null)}
      />,
    );

    const initialMapContainerRenders = mapContainerMock.mock.calls.length;
    expect(initialMapContainerRenders).toBe(1);

    const pathRecord: PathRecord = {
      nodeId: 3,
      pathHash: '00ff',
      hopCount: 1,
      pathBytes: [0x00, 0xff],
      wasFloodDiscovery: false,
      successCount: 0,
      failureCount: 0,
      tripTimeMs: 0,
      routeWeight: 1.2,
      lastSuccessTs: null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };

    act(() => {
      usePathHistoryStore.setState({ records: new Map([[3, [pathRecord]]]), lruOrder: [3] });
    });

    expect(mapContainerMock.mock.calls.length).toBe(initialMapContainerRenders);
  });

  it('routes marker click to node detail modal via onNodeClick', () => {
    const onNodeClick = vi.fn();
    const nowSec = Math.floor(Date.now() / 1000);
    const nodes = new Map([
      [
        2,
        {
          node_id: 2,
          long_name: 'User Node',
          short_name: 'USER',
          hw_model: 'T-Echo',
          snr: 0,
          battery: 0,
          last_heard: nowSec,
          latitude: 40.186,
          longitude: -105.074,
        },
      ],
    ]);

    render(
      <MapPanel
        nodes={nodes}
        myNodeNum={2}
        locationFilter={defaultFilter}
        ourPosition={null}
        onLocateMe={vi.fn().mockResolvedValue(null)}
        onNodeClick={onNodeClick}
      />,
    );

    const markerCalls = markerMock.mock.calls as any[];
    const markerProps = markerCalls[0]?.[0] as {
      eventHandlers?: { click?: () => void };
    };
    expect(markerProps?.eventHandlers?.click).toBeDefined();
    markerProps.eventHandlers?.click?.();
    expect(onNodeClick).toHaveBeenCalledWith(2);
  });

  it('routes path click to node detail modal via onNodeClick', () => {
    const onNodeClick = vi.fn();
    const nowSec = Math.floor(Date.now() / 1000);
    const nodes = new Map([
      [
        7,
        {
          node_id: 7,
          long_name: 'Moving Node',
          short_name: 'MOVE',
          hw_model: 'T-Echo',
          snr: 0,
          battery: 0,
          last_heard: nowSec,
          latitude: 40.1,
          longitude: -105.1,
        },
      ],
    ]);
    usePositionHistoryStore.setState({
      history: new Map([
        [
          7,
          [
            { t: Date.now() - 2000, lat: 40.1, lon: -105.1 },
            { t: Date.now(), lat: 40.1005, lon: -105.1005 },
          ],
        ],
      ]),
      showPaths: true,
    });

    render(
      <MapPanel
        nodes={nodes}
        myNodeNum={7}
        locationFilter={defaultFilter}
        ourPosition={null}
        onLocateMe={vi.fn().mockResolvedValue(null)}
        onNodeClick={onNodeClick}
      />,
    );

    const polylineCalls = polylineMock.mock.calls as any[];
    const pathPolylineCall = polylineCalls.find(
      (call) =>
        (call[0] as { eventHandlers?: { click?: () => void } })?.eventHandlers?.click != null,
    );
    const pathProps = pathPolylineCall?.[0] as {
      eventHandlers?: { click?: () => void };
    };
    expect(pathProps?.eventHandlers?.click).toBeDefined();
    pathProps.eventHandlers?.click?.();
    expect(mockMapInstance.flyTo).toHaveBeenCalledWith([40.1005, -105.1005], 13, {
      duration: 0.35,
    });
    expect(onNodeClick).toHaveBeenCalledWith(7);
  });
});

describe('MapPanel launcher map modes', () => {
  beforeEach(() => {
    mapViewportStoreState.pendingFocus = null;
    mapViewportStoreState.pendingMapMode = null;
    mapViewportStoreState.clearPendingMapMode.mockClear();
  });

  it('switches to live traffic when the launcher requests that map mode', async () => {
    render(
      <MapPanel
        nodes={new Map()}
        myNodeNum={1}
        locationFilter={defaultFilter}
        protocol="meshtastic"
        meshtasticPackets={[]}
      />,
    );
    act(() => {
      const previous = { ...mapViewportStoreState };
      mapViewportStoreState.pendingMapMode = 'traffic';
      for (const subscriber of mapViewportSubscribers) {
        subscriber(mapViewportStoreState, previous);
      }
    });
    expect(screen.getByRole('button', { name: 'Live traffic' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(await screen.findByTestId('live-traffic-panel')).toBeInTheDocument();
    expect(mapViewportStoreState.clearPendingMapMode).toHaveBeenCalled();
    expect(mapViewportStoreState.pendingMapMode).toBeNull();
  });

  it('switches to mesh radar when the launcher requests that map mode', () => {
    render(
      <MapPanel
        nodes={new Map()}
        myNodeNum={1}
        locationFilter={defaultFilter}
        protocol="meshcore"
        meshcorePackets={[]}
        hasMeshRadar
      />,
    );
    act(() => {
      const previous = { ...mapViewportStoreState };
      mapViewportStoreState.pendingMapMode = 'radar';
      for (const subscriber of mapViewportSubscribers) {
        subscriber(mapViewportStoreState, previous);
      }
    });
    expect(screen.getByRole('button', { name: 'Mesh radar' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByTestId('mesh-radar-view')).toBeInTheDocument();
    expect(mapViewportStoreState.pendingMapMode).toBeNull();
  });

  it('returns to overview when the route action requests that map mode', () => {
    render(
      <MapPanel
        nodes={new Map()}
        myNodeNum={1}
        locationFilter={defaultFilter}
        protocol="meshtastic"
        meshtasticPackets={[]}
      />,
    );
    act(() => {
      const previous = { ...mapViewportStoreState };
      mapViewportStoreState.pendingMapMode = 'traffic';
      for (const subscriber of mapViewportSubscribers) {
        subscriber(mapViewportStoreState, previous);
      }
    });
    expect(screen.getByRole('button', { name: 'Live traffic' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    act(() => {
      const previous = { ...mapViewportStoreState };
      mapViewportStoreState.pendingMapMode = 'overview';
      for (const subscriber of mapViewportSubscribers) {
        subscriber(mapViewportStoreState, previous);
      }
    });
    expect(screen.getByRole('button', { name: 'Overview' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.queryByTestId('live-traffic-panel')).not.toBeInTheDocument();
  });

  it('falls back to overview when radar is requested but unavailable', () => {
    render(
      <MapPanel
        nodes={new Map()}
        myNodeNum={1}
        locationFilter={defaultFilter}
        protocol="reticulum"
        meshtasticPackets={[]}
        hasMeshRadar={false}
      />,
    );
    act(() => {
      const previous = { ...mapViewportStoreState };
      mapViewportStoreState.pendingMapMode = 'radar';
      for (const subscriber of mapViewportSubscribers) {
        subscriber(mapViewportStoreState, previous);
      }
    });
    expect(screen.getByRole('button', { name: 'Overview' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.queryByTestId('mesh-radar-view')).toBeNull();
    expect(mapViewportStoreState.pendingMapMode).toBeNull();
  });
});

describe('MapFocusController', () => {
  beforeEach(() => {
    mapViewportStoreState.pendingFocus = null;
    mapViewportStoreState.pendingMapMode = null;
    mockMapInstance.flyTo.mockClear();
  });

  it.each(['meshcore', 'meshtastic'] as const)(
    'returns %s live traffic to the overview for an existing Show on map request',
    async (protocol) => {
      const user = userEvent.setup();
      const ourPosition: OurPosition = { lat: 39.7, lon: -105, source: 'static' };
      render(
        <MapPanel
          nodes={new Map()}
          myNodeNum={1}
          locationFilter={defaultFilter}
          protocol={protocol}
          ourPosition={ourPosition}
          meshcorePackets={protocol === 'meshcore' ? [] : undefined}
          meshtasticPackets={protocol === 'meshtastic' ? [] : undefined}
        />,
      );
      await user.click(screen.getByRole('button', { name: 'Live traffic' }));
      expect(await screen.findByTestId('live-traffic-panel')).toHaveAttribute(
        'data-position',
        JSON.stringify(ourPosition),
      );
      act(() => {
        const previous = { ...mapViewportStoreState };
        mapViewportStoreState.pendingFocus = {
          nodeId: 9,
          lat: 40.12,
          lon: -105.34,
          zoom: 14,
        };
        for (const subscriber of mapViewportSubscribers) {
          subscriber(mapViewportStoreState, previous);
        }
      });
      expect(screen.queryByTestId('live-traffic-panel')).toBeNull();
      expect(screen.getByRole('button', { name: 'Overview' })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      expect(mockMapInstance.flyTo).toHaveBeenCalledWith([40.12, -105.34], 14, {
        duration: 0.5,
      });
      expect(mapViewportStoreState.pendingFocus).toBeNull();
    },
  );

  it('flies to pending focus coordinates', () => {
    mapViewportStoreState.pendingFocus = { nodeId: 9, lat: 40.12, lon: -105.34, zoom: 14 };
    const nowSec = Math.floor(Date.now() / 1000);
    const nodes = new Map([
      [
        9,
        {
          node_id: 9,
          long_name: 'Focus',
          short_name: 'F',
          hw_model: 'T-Echo',
          snr: 0,
          battery: 0,
          last_heard: nowSec,
          latitude: 40.12,
          longitude: -105.34,
        },
      ],
    ]);
    render(
      <MapPanel
        nodes={nodes}
        myNodeNum={9}
        locationFilter={defaultFilter}
        ourPosition={null}
        onLocateMe={vi.fn().mockResolvedValue(null)}
        protocol="meshtastic"
      />,
    );
    expect(mockMapInstance.flyTo).toHaveBeenCalledWith([40.12, -105.34], 14, { duration: 0.5 });
  });

  it('clears invalid pending focus without flying', () => {
    mapViewportStoreState.pendingFocus = { nodeId: 1, lat: Number.NaN, lon: 0 };
    render(
      <MapPanel
        nodes={new Map()}
        myNodeNum={0}
        locationFilter={defaultFilter}
        ourPosition={null}
        onLocateMe={vi.fn().mockResolvedValue(null)}
        protocol="meshtastic"
      />,
    );
    expect(mockMapInstance.flyTo).not.toHaveBeenCalled();
    expect(mapViewportStoreState.pendingFocus).toBeNull();
  });
});

describe('MapPanel layer controls', () => {
  beforeEach(() => {
    mapViewportStoreState.pendingFocus = null;
    markerMock.mockClear();
    useMapLayerStore.setState({
      basemapId: 'osm',
      showNodes: true,
      showWaypoints: true,
      layersPanelOpen: false,
    });
  });

  it('shows layers control and switches basemap in store', async () => {
    const user = userEvent.setup();
    const nowSec = Math.floor(Date.now() / 1000);
    const nodes = new Map([
      [
        1,
        {
          node_id: 1,
          long_name: 'A',
          short_name: 'A',
          hw_model: 'T-Echo',
          snr: 0,
          battery: 0,
          last_heard: nowSec,
          latitude: 40.185,
          longitude: -105.073,
        },
      ],
    ]);

    render(
      <MapPanel
        nodes={nodes}
        myNodeNum={1}
        locationFilter={defaultFilter}
        ourPosition={null}
        onLocateMe={vi.fn().mockResolvedValue(null)}
        protocol="meshtastic"
      />,
    );

    expect(screen.getByRole('button', { name: 'Toggle map layer controls' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Toggle map layer controls' }));
    const select = screen.getByRole('combobox', { name: 'Select map basemap' });
    await user.selectOptions(select, 'dark');
    expect(useMapLayerStore.getState().basemapId).toBe('dark');
    expect(MAP_BASEMAPS.dark.isDark).toBe(true);
  });

  it('leaves no unhandled rejection when a waypoint delete gets no answer', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    const deleted: number[] = [];
    // Not a mock function: that would handle the rejection itself.
    const onDeleteWaypoint = (id: number) => {
      deleted.push(id);
      return Promise.reject(new Error('no answer'));
    };
    markerMock.mockImplementation(
      ((props: { children: React.ReactNode }) => props.children) as never,
    );
    const user = userEvent.setup();
    render(
      <MapPanel
        nodes={new Map()}
        myNodeNum={1}
        locationFilter={defaultFilter}
        ourPosition={null}
        onLocateMe={vi.fn().mockResolvedValue(null)}
        protocol="meshtastic"
        waypoints={
          new Map([
            [7, { id: 7, latitude: 40, longitude: -105, name: 'Camp', from: 1, timestamp: 0 }],
          ])
        }
        onDeleteWaypoint={onDeleteWaypoint}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Delete Waypoint' }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    process.off('unhandledRejection', unhandled);
    markerMock.mockImplementation(() => null);

    expect(deleted).toEqual([7]);
    expect(unhandled).not.toHaveBeenCalled();
  });

  it('draws weather forecasts from any protocol and forwards sender clicks', () => {
    useMapLayerStore.setState({ showWeatherForecasts: true });
    useWeatherForecastStore.getState().upsertForecast({
      key: 'place:aurora|co',
      placeLabel: 'Aurora, CO 80013',
      lat: 39.73,
      lon: -104.83,
      population: 359407,
      positionSource: 'gazetteer',
      profileId: 'nwsPipe',
      period: 'Tonight',
      tempValue: 59,
      tempUnit: 'F',
      summary: 'Tonight: 59°F Mostly Clear',
      segments: ['Tonight: 59°F Mostly Clear'],
      hasAlerts: false,
      receivedAt: Date.now() - 1000,
      protocol: 'meshcore',
      senderId: 77,
      messageId: 'wx1',
    });
    const onForecastSenderClick = vi.fn();
    render(
      <MapPanel
        nodes={new Map()}
        myNodeNum={1}
        locationFilter={defaultFilter}
        ourPosition={null}
        protocol="meshtastic"
        onForecastSenderClick={onForecastSenderClick}
      />,
    );
    const calls = circleMock.mock.calls as unknown as [
      { center: [number, number]; eventHandlers?: { click?: () => void } },
    ][];
    const forecastCircle = calls.find(([props]) => props.center[0] === 39.73)?.[0];
    expect(forecastCircle).toBeDefined();
    act(() => {
      forecastCircle?.eventHandlers?.click?.();
    });
    expect(onForecastSenderClick).toHaveBeenCalledWith('meshcore', 77);
    useWeatherForecastStore.getState().clearForecasts();
  });

  it('hides node markers when showNodes is false', () => {
    useMapLayerStore.setState({ showNodes: false, showWaypoints: false });
    const nowSec = Math.floor(Date.now() / 1000);
    const nodes = new Map([
      [
        1,
        {
          node_id: 1,
          long_name: 'A',
          short_name: 'A',
          hw_model: 'T-Echo',
          snr: 0,
          battery: 0,
          last_heard: nowSec,
          latitude: 40.185,
          longitude: -105.073,
        },
      ],
    ]);
    render(
      <MapPanel
        nodes={nodes}
        myNodeNum={1}
        locationFilter={defaultFilter}
        ourPosition={null}
        onLocateMe={vi.fn().mockResolvedValue(null)}
        protocol="meshtastic"
      />,
    );
    expect(markerMock).not.toHaveBeenCalled();
  });

  it('does not synthesize a Node-0 self marker when myNodeNum is 0', () => {
    markerMock.mockClear();
    const nowSec = Math.floor(Date.now() / 1000);
    const peerId = 0xabc;
    const nodes = new Map<number, MeshNode>([
      [
        peerId,
        {
          node_id: peerId,
          long_name: 'SP2ONG-1',
          short_name: 'SP2O',
          hw_model: 'HELTEC-E290',
          snr: 0,
          battery: 91,
          last_heard: nowSec,
          latitude: 53.056,
          longitude: 18.5616,
        },
      ],
    ]);
    const ourPosition: OurPosition = { lat: 53.056, lon: 18.5616, source: 'device' };
    render(
      <MapPanel
        nodes={nodes}
        myNodeNum={0}
        locationFilter={defaultFilter}
        ourPosition={ourPosition}
        onLocateMe={vi.fn().mockResolvedValue(null)}
        protocol="meshcom"
      />,
    );
    // Only the real peer contact — no ghost selfFallback at node_id 0.
    expect(markerMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/Node-0/i)).toBeNull();
  });

  it.each(['meshtastic', 'meshcore'] as const)(
    'toggles the sensor layer and picks its metric (%s)',
    async (protocol) => {
      const user = userEvent.setup();
      useMapLayerStore.setState({ showSensors: false, sensorMetric: 'temperature' });
      render(
        <MapPanel
          nodes={new Map()}
          myNodeNum={1}
          locationFilter={defaultFilter}
          ourPosition={null}
          onLocateMe={vi.fn().mockResolvedValue(null)}
          protocol={protocol}
        />,
      );
      await user.click(screen.getByRole('button', { name: 'Toggle map layer controls' }));
      expect(screen.queryByRole('combobox', { name: 'Sensor value shown on the map' })).toBeNull();
      await user.click(screen.getByRole('checkbox', { name: 'Sensors' }));
      expect(useMapLayerStore.getState().showSensors).toBe(true);
      await user.selectOptions(
        screen.getByRole('combobox', { name: 'Sensor value shown on the map' }),
        'relativeHumidity',
      );
      expect(useMapLayerStore.getState().sensorMetric).toBe('relativeHumidity');
    },
  );

  it('hides the sensor toggle when the protocol has no environment telemetry', async () => {
    const user = userEvent.setup();
    render(
      <MapPanel
        nodes={new Map()}
        myNodeNum={1}
        locationFilter={defaultFilter}
        ourPosition={null}
        onLocateMe={vi.fn().mockResolvedValue(null)}
        protocol="reticulum"
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Toggle map layer controls' }));
    expect(screen.queryByRole('checkbox', { name: 'Sensors' })).toBeNull();
  });
});
