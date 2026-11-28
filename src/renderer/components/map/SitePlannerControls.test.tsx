// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '@/renderer/lib/a11yTestHelpers';
import { loadSitesFromMapOverlay } from '@/renderer/lib/sitePlanner/persistSitesOverlay';
import { useMapOverlayStore } from '@/renderer/stores/mapOverlayStore';
import { useMapToolStore } from '@/renderer/stores/mapToolStore';
import { useSitePlannerStore } from '@/renderer/stores/sitePlannerStore';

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

vi.mock('lucide-react-motion', () => ({ RadioTower: () => <span aria-hidden /> }));

describe('SitePlannerControls', () => {
  beforeEach(() => {
    handlers.clear();
    useMapToolStore.setState({
      sitePlannerActive: false,
      measureActive: false,
      profileActive: false,
      profileEndpoints: [],
    });
    useSitePlannerStore.setState({
      sites: [],
      linkSelectionIds: [],
      defaults: {
        antennaHeightM: 5,
        frequencyMhz: 915,
        spreadingFactor: 9,
        bandwidthKhz: 125,
        txPowerDbm: 22,
      },
    });
    useMapOverlayStore.setState({ layers: [] });
  });

  it('has no serious axe violations when the panel is open', async () => {
    const { container } = render(<SitePlannerControls />);
    hydrateAxeThemeColors(document.documentElement);
    fireEvent.click(screen.getByRole('button', { name: 'sitePlanner.startAria' }));
    await expect(axe(container)).resolves.toHaveNoViolations();
  });

  it('starts terrain profile when plan link is used', () => {
    const planned = [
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
    vi.mocked(loadSitesFromMapOverlay).mockReturnValue(planned);
    useSitePlannerStore.setState({ sites: planned, linkSelectionIds: ['a', 'b'] });
    render(<SitePlannerControls />);
    fireEvent.click(screen.getByRole('button', { name: 'sitePlanner.startAria' }));
    fireEvent.click(screen.getByRole('button', { name: 'sitePlanner.planLinkAria' }));
    expect(useMapToolStore.getState().profileActive).toBe(true);
  });
});
