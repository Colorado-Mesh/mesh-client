// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '@/renderer/lib/a11yTestHelpers';
import { loadSitesFromMapOverlay } from '@/renderer/lib/sitePlanner/persistSitesOverlay';
import { useMapOverlayStore } from '@/renderer/stores/mapOverlayStore';
import { useMapToolStore } from '@/renderer/stores/mapToolStore';
import { useSitePlannerStore } from '@/renderer/stores/sitePlannerStore';
import { REGISTERED_MESH_PROTOCOLS } from '@/shared/meshProtocol';
import type { SitePlannerDefaults } from '@/shared/sitePlanner/types';

import { SitePlannerControls } from './SitePlannerControls';

const handlers = new Map<string, (e: unknown) => void>();
const mockMap = {
  on: vi.fn((ev: string, fn: (e: unknown) => void) => handlers.set(ev, fn)),
  off: vi.fn((ev: string) => handlers.delete(ev)),
};

vi.mock('react-leaflet', () => ({
  useMap: () => mockMap,
  Circle: () => <div />,
  CircleMarker: () => <div />,
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: '3rdParty', init: vi.fn() },
}));

vi.mock('@/renderer/lib/i18n', () => ({
  default: { t: (key: string) => key },
}));

vi.mock('@/renderer/lib/sitePlanner/persistSitesOverlay', () => ({
  persistSitesToMapOverlay: vi.fn(),
  loadSitesFromMapOverlay: vi.fn(() => []),
}));

vi.mock('leaflet', () => ({
  DomEvent: { disableClickPropagation: vi.fn(), disableScrollPropagation: vi.fn(), off: vi.fn() },
}));

vi.mock('lucide-react-motion', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...(actual as Record<string, unknown>),
    RadioTower: () => <span aria-hidden />,
  };
});

function emptySitesByProtocol(): Record<(typeof REGISTERED_MESH_PROTOCOLS)[number], never[]> {
  const out = {} as Record<(typeof REGISTERED_MESH_PROTOCOLS)[number], never[]>;
  for (const protocol of REGISTERED_MESH_PROTOCOLS) {
    out[protocol] = [];
  }
  return out;
}

function emptyLinkSelectionByProtocol(): Record<
  (typeof REGISTERED_MESH_PROTOCOLS)[number],
  never[]
> {
  const out = {} as Record<(typeof REGISTERED_MESH_PROTOCOLS)[number], never[]>;
  for (const protocol of REGISTERED_MESH_PROTOCOLS) {
    out[protocol] = [];
  }
  return out;
}

function resetSitePlannerStore() {
  const defaults = {} as Record<(typeof REGISTERED_MESH_PROTOCOLS)[number], SitePlannerDefaults>;
  for (const protocol of REGISTERED_MESH_PROTOCOLS) {
    defaults[protocol] = {
      antennaHeightM: 5,
      frequencyMhz: 915,
      spreadingFactor: 9,
      bandwidthKhz: 125,
      txPowerDbm: 22,
    };
  }
  useSitePlannerStore.setState({
    sitesByProtocol: emptySitesByProtocol(),
    linkSelectionIdsByProtocol: emptyLinkSelectionByProtocol(),
    defaultsByProtocol: defaults,
  });
}

const SAMPLE_SITES = [
  {
    id: 'a',
    name: 'A',
    lat: 40,
    lon: -105,
    antennaHeightM: 5,
    groundElevationM: null,
    frequencyMhz: 915 as const,
    spreadingFactor: 9 as const,
    bandwidthKhz: 125 as const,
    txPowerDbm: 22,
  },
  {
    id: 'b',
    name: 'B',
    lat: 40.1,
    lon: -105.1,
    antennaHeightM: 5,
    groundElevationM: null,
    frequencyMhz: 915 as const,
    spreadingFactor: 9 as const,
    bandwidthKhz: 125 as const,
    txPowerDbm: 22,
  },
];

describe('SitePlannerControls', () => {
  beforeEach(() => {
    handlers.clear();
    useMapToolStore.setState({
      sitePlannerActive: false,
      measureActive: false,
      profileActive: false,
      wardrivePanelOpen: false,
      profileEndpoints: [],
    });
    resetSitePlannerStore();
    useMapOverlayStore.setState({ layers: [] });
    vi.mocked(loadSitesFromMapOverlay).mockReturnValue([]);
  });

  it('has no serious axe violations when the panel is open', async () => {
    const { container } = render(<SitePlannerControls protocol="meshcore" />);
    hydrateAxeThemeColors(document.documentElement);
    fireEvent.click(screen.getByRole('button', { name: 'sitePlanner.startAria' }));
    await expect(axe(container)).resolves.toHaveNoViolations();
  });

  it.each([
    {
      protocol: 'meshtastic' as const,
      expectSfBw: false,
    },
    {
      protocol: 'meshcore' as const,
      expectSfBw: true,
    },
    {
      protocol: 'meshcom' as const,
      expectSfBw: false,
    },
    {
      protocol: 'reticulum' as const,
      expectSfBw: false,
    },
  ])('SF/BW controls for $protocol (visible=$expectSfBw)', ({ protocol, expectSfBw }) => {
    render(<SitePlannerControls protocol={protocol} />);
    fireEvent.click(screen.getByRole('button', { name: 'sitePlanner.startAria' }));
    const sf = screen.queryByLabelText('sitePlanner.spreadingFactorAria');
    const bw = screen.queryByLabelText('sitePlanner.bandwidthAria');
    if (expectSfBw) {
      expect(sf).toBeTruthy();
      expect(bw).toBeTruthy();
    } else {
      expect(sf).toBeNull();
      expect(bw).toBeNull();
    }
  });

  it('uses MeshCom country-fixed RF instead of free SF/BW/freq', () => {
    render(<SitePlannerControls protocol="meshcom" />);
    fireEvent.click(screen.getByRole('button', { name: 'sitePlanner.startAria' }));
    expect(screen.getByLabelText('sitePlanner.meshcomCountryAria')).toBeTruthy();
    expect(screen.queryByLabelText('sitePlanner.frequencyAria')).toBeNull();
    expect(screen.queryByLabelText('sitePlanner.spreadingFactorAria')).toBeNull();
    expect(screen.queryByLabelText('sitePlanner.bandwidthAria')).toBeNull();
    expect(useSitePlannerStore.getState().defaultsByProtocol.meshcom).toMatchObject({
      frequencyMhz: 433,
      spreadingFactor: 11,
      bandwidthKhz: 250,
    });
    fireEvent.change(screen.getByLabelText('sitePlanner.meshcomCountryAria'), {
      target: { value: 'UK' },
    });
    expect(useSitePlannerStore.getState().defaultsByProtocol.meshcom).toMatchObject({
      frequencyMhz: 433,
      spreadingFactor: 10,
      bandwidthKhz: 125,
    });
  });

  it('does not overwrite another protocol defaults when MeshCom mounts', () => {
    const meshtasticBefore = useSitePlannerStore.getState().defaultsByProtocol.meshtastic;
    render(<SitePlannerControls protocol="meshcom" />);
    expect(useSitePlannerStore.getState().defaultsByProtocol.meshtastic).toEqual(meshtasticBefore);
    expect(useSitePlannerStore.getState().defaultsByProtocol.meshtastic.frequencyMhz).toBe(915);
    expect(useSitePlannerStore.getState().defaultsByProtocol.meshcom.frequencyMhz).toBe(433);
  });

  it('registers map clicks to place sites while active', () => {
    render(<SitePlannerControls />);
    expect(handlers.has('click')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'sitePlanner.startAria' }));
    expect(useMapToolStore.getState().sitePlannerActive).toBe(true);
    expect(handlers.has('click')).toBe(true);
    act(() => {
      handlers.get('click')?.({ latlng: { lat: 40.01, lng: -105.27 } });
    });
    expect(useSitePlannerStore.getState().sitesByProtocol.meshtastic).toHaveLength(1);
    expect(useSitePlannerStore.getState().sitesByProtocol.meshtastic[0]).toMatchObject({
      lat: 40.01,
      lon: -105.27,
    });
  });

  it('places sites while mounted inside MapLeftToolRail', async () => {
    const { MapLeftToolRail } = await import('./MapLeftToolRail');
    render(
      <MapLeftToolRail>
        <SitePlannerControls />
      </MapLeftToolRail>,
    );
    const start = await screen.findByRole('button', { name: 'sitePlanner.startAria' });
    fireEvent.click(start);
    expect(useMapToolStore.getState().sitePlannerActive).toBe(true);
    act(() => {
      handlers.get('click')?.({ latlng: { lat: 39.7, lng: -104.9 } });
    });
    expect(useSitePlannerStore.getState().sitesByProtocol.meshtastic).toHaveLength(1);
    expect(screen.getByTestId('map-left-tool-rail').contains(start)).toBe(true);
  });

  it('removes a saved site when the × button is pressed', () => {
    vi.mocked(loadSitesFromMapOverlay).mockReturnValue([SAMPLE_SITES[0]]);
    render(<SitePlannerControls protocol="meshcore" />);
    fireEvent.click(screen.getByRole('button', { name: 'sitePlanner.startAria' }));
    expect(useSitePlannerStore.getState().sitesByProtocol.meshcore).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'sitePlanner.removeSiteAria' }));
    expect(useSitePlannerStore.getState().sitesByProtocol.meshcore).toEqual([]);
  });

  it('keeps sites isolated when switching protocols', () => {
    vi.mocked(loadSitesFromMapOverlay).mockImplementation((protocol) =>
      protocol === 'meshcore'
        ? [SAMPLE_SITES[0]]
        : protocol === 'meshtastic'
          ? [SAMPLE_SITES[1]]
          : [],
    );
    const { rerender } = render(<SitePlannerControls protocol="meshcore" />);
    expect(useSitePlannerStore.getState().sitesByProtocol.meshcore.map((s) => s.id)).toEqual(['a']);
    rerender(<SitePlannerControls protocol="meshtastic" />);
    expect(useSitePlannerStore.getState().sitesByProtocol.meshtastic.map((s) => s.id)).toEqual([
      'b',
    ]);
    expect(useSitePlannerStore.getState().sitesByProtocol.meshcore.map((s) => s.id)).toEqual(['a']);
  });

  it('starts terrain profile when plan link is used', () => {
    vi.mocked(loadSitesFromMapOverlay).mockReturnValue(SAMPLE_SITES);
    useSitePlannerStore.setState({
      sitesByProtocol: { ...emptySitesByProtocol(), meshtastic: SAMPLE_SITES },
      linkSelectionIdsByProtocol: { ...emptyLinkSelectionByProtocol(), meshtastic: ['a', 'b'] },
    });
    render(<SitePlannerControls />);
    fireEvent.click(screen.getByRole('button', { name: 'sitePlanner.startAria' }));
    fireEvent.click(screen.getByRole('button', { name: 'sitePlanner.planLinkAria' }));
    expect(useMapToolStore.getState().profileActive).toBe(true);
  });

  it('plans a link with exactly two sites without selecting them in the list', () => {
    vi.mocked(loadSitesFromMapOverlay).mockReturnValue(SAMPLE_SITES);
    useSitePlannerStore.setState({
      sitesByProtocol: { ...emptySitesByProtocol(), meshtastic: SAMPLE_SITES },
      linkSelectionIdsByProtocol: emptyLinkSelectionByProtocol(),
    });
    render(<SitePlannerControls />);
    fireEvent.click(screen.getByRole('button', { name: 'sitePlanner.startAria' }));
    const plan = screen.getByRole('button', { name: 'sitePlanner.planLinkAria' });
    expect(plan).not.toBeDisabled();
    fireEvent.click(plan);
    expect(useMapToolStore.getState().profileActive).toBe(true);
    expect(useMapToolStore.getState().profileEndpoints).toEqual([
      { lat: 40, lon: -105, antennaHeightM: 5, groundAltitudeM: undefined },
      { lat: 40.1, lon: -105.1, antennaHeightM: 5, groundAltitudeM: undefined },
    ]);
  });

  it('keeps the planned pair when a leftover map click arrives after Plan link', () => {
    vi.mocked(loadSitesFromMapOverlay).mockReturnValue(SAMPLE_SITES);
    useSitePlannerStore.setState({
      sitesByProtocol: { ...emptySitesByProtocol(), meshtastic: SAMPLE_SITES },
      linkSelectionIdsByProtocol: emptyLinkSelectionByProtocol(),
    });
    render(<SitePlannerControls />);
    fireEvent.click(screen.getByRole('button', { name: 'sitePlanner.startAria' }));
    fireEvent.click(screen.getByRole('button', { name: 'sitePlanner.planLinkAria' }));
    act(() => {
      useMapToolStore.getState().addProfileEndpoint({ lat: 39, lon: -104 });
    });
    expect(useMapToolStore.getState().profileEndpoints).toEqual([
      { lat: 40, lon: -105, antennaHeightM: 5, groundAltitudeM: undefined },
      { lat: 40.1, lon: -105.1, antennaHeightM: 5, groundAltitudeM: undefined },
    ]);
  });
});
