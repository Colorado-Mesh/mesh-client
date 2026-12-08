// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '@/renderer/lib/a11yTestHelpers';
import { useCustomMapSourcesStore } from '@/renderer/stores/customMapSourcesStore';
import { useMapLayerStore } from '@/renderer/stores/mapLayerStore';

import { MapBasemapControl } from './MapBasemapControl';
import { MapLayerControl } from './MapLayerControl';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

vi.mock('./OfflineMapsSection', () => ({
  OfflineMapsSection: () => null,
}));

describe('MapBasemapControl consistency with MapLayerControl', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useMapLayerStore.setState({ basemapId: 'osm', layersPanelOpen: false });
    useCustomMapSourcesStore.setState({ sources: null, loadError: false });
    vi.mocked(window.electronAPI.offlineMaps.custom.list).mockResolvedValue([
      {
        id: 'mbtiles-abcdef012345',
        kind: 'mbtiles',
        name: 'Colorado Topo',
        attribution: 'Local',
        addedAt: 1,
      },
    ]);
  });

  it('exposes identical Layers trigger, Basemap selector options, and shared store state', async () => {
    const overview = render(<MapLayerControl />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'mapPanel.layerControlsAria' }));
      await Promise.resolve();
    });
    const overviewSelect = screen.getByRole('combobox', { name: 'mapPanel.basemapSelectAria' });
    const overviewOptions = within(overviewSelect)
      .getAllByRole('option')
      .map((option) => [option.getAttribute('value'), option.textContent]);
    overview.unmount();

    useCustomMapSourcesStore.setState({ sources: null, loadError: false });
    const live = render(<MapBasemapControl />);
    const liveTrigger = screen.getByRole('button', { name: 'mapPanel.layerControlsAria' });
    expect(liveTrigger).toHaveTextContent('mapPanel.layerControls');
    expect(liveTrigger).toHaveAttribute('aria-expanded', 'false');

    await act(async () => {
      fireEvent.click(liveTrigger);
      await Promise.resolve();
    });
    expect(liveTrigger).toHaveAttribute('aria-expanded', 'true');
    const liveSelect = screen.getByRole('combobox', { name: 'mapPanel.basemapSelectAria' });
    const liveOptions = within(liveSelect)
      .getAllByRole('option')
      .map((option) => [option.getAttribute('value'), option.textContent]);

    expect(liveOptions).toEqual(overviewOptions);

    fireEvent.change(liveSelect, { target: { value: 'mbtiles-abcdef012345' } });
    expect(useMapLayerStore.getState().basemapId).toBe('mbtiles-abcdef012345');

    hydrateAxeThemeColors(live.container);
    expect(await axe(live.container)).toHaveNoViolations();
  });

  it('limits choices to dark and osm when local mesh-tiles are unavailable', () => {
    useMapLayerStore.setState({ basemapId: 'opentopo' });
    render(<MapBasemapControl includeLocalOnlyTiles={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'mapPanel.layerControlsAria' }));
    const select = screen.getByRole('combobox', { name: 'mapPanel.basemapSelectAria' });
    expect(select).toHaveValue('osm');
    expect(
      within(select)
        .getAllByRole('option')
        .map((option) => option.getAttribute('value')),
    ).toEqual(['dark', 'osm']);
  });

  it('toggles auto day/night without changing basemapId', async () => {
    useMapLayerStore.setState({ basemapId: 'dark', basemapAutoDayNight: false });
    render(<MapBasemapControl />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'mapPanel.layerControlsAria' }));
      await Promise.resolve();
    });
    const auto = screen.getByRole('checkbox', { name: 'mapPanel.basemapAutoDayNight' });
    expect(auto).not.toBeChecked();
    fireEvent.click(auto);
    expect(useMapLayerStore.getState().basemapAutoDayNight).toBe(true);
    expect(useMapLayerStore.getState().basemapId).toBe('dark');
  });
});
