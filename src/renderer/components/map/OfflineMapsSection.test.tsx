import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '@/renderer/lib/a11yTestHelpers';
import { useMapLayerStore } from '@/renderer/stores/mapLayerStore';
import { useMapViewportStore } from '@/renderer/stores/mapViewportStore';

import { boundsFromViewport, OfflineMapsSection } from './OfflineMapsSection';

describe('boundsFromViewport', () => {
  it('returns a box around the center', () => {
    const b = boundsFromViewport([40, -105], 10);
    expect(b.north).toBeGreaterThan(40);
    expect(b.south).toBeLessThan(40);
    expect(b.east).toBeGreaterThan(-105);
    expect(b.west).toBeLessThan(-105);
  });
});

describe('OfflineMapsSection', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    useMapLayerStore.setState({ basemapId: 'usgs-topo' });
    useMapViewportStore.setState({
      viewport: { center: [40.0, -105.0], zoom: 14 },
      pendingFocus: null,
    });
    vi.mocked(window.electronAPI.offlineMaps.estimate).mockResolvedValue({
      tileCount: 4,
      sizeEstimateBytes: 40960,
      withinCaps: true,
    });
    vi.mocked(window.electronAPI.offlineMaps.download).mockResolvedValue({ jobId: 'job-1' });
    vi.mocked(window.electronAPI.offlineMaps.status).mockResolvedValue({
      activeJobs: [],
      stats: { tileCount: 2, diskBytes: 2048 },
      regions: [],
      sources: {},
    });
  });

  it('estimates, confirms, and starts a download', async () => {
    const user = userEvent.setup();
    render(<OfflineMapsSection />);
    await user.click(
      screen.getByRole('button', {
        name: 'Estimate and download current map view for offline use',
      }),
    );
    await waitFor(() => {
      expect(screen.getByText(/4 tiles/)).toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: 'Confirm offline map download' }));
    expect(window.electronAPI.offlineMaps.download).toHaveBeenCalled();
  });

  it.each(['osm', 'dark'] as const)(
    'disables prefetch controls for %s but leaves cached tiles manageable',
    (basemapId) => {
      useMapLayerStore.setState({ basemapId });
      localStorage.setItem('mesh-client:offlineMapsAutoCache', '1');
      render(<OfflineMapsSection />);
      expect(
        screen.getByRole('button', {
          name: 'Estimate and download current map view for offline use',
        }),
      ).toBeDisabled();
      expect(screen.getByRole('checkbox')).toBeDisabled();
      expect(screen.getByRole('checkbox')).not.toBeChecked();
      expect(
        screen.getByText(
          /Built-in region download is USGS Topo only[\s\S]*MBTiles or PMTiles[\s\S]*custom XYZ/i,
        ),
      ).toBeInTheDocument();
      expect(window.electronAPI.offlineMaps.estimate).not.toHaveBeenCalled();
      expect(window.electronAPI.offlineMaps.download).not.toHaveBeenCalled();
    },
  );

  it('enables download for attested custom XYZ sources', async () => {
    const { useCustomMapSourcesStore } = await import('@/renderer/stores/customMapSourcesStore');
    const attested = {
      id: 'xyz-0123456789ab' as const,
      kind: 'xyz' as const,
      name: 'Trail',
      attribution: 'Trail maps',
      addedAt: 1,
      host: 'tiles.example.com',
      allowOfflineDownload: true,
    };
    // CustomMapSourcesSection refresh() will overwrite the store from this list mock.
    vi.mocked(window.electronAPI.offlineMaps.custom.list).mockResolvedValue([attested]);
    useCustomMapSourcesStore.setState({ sources: [attested], loadError: false });
    useMapLayerStore.setState({ basemapId: 'xyz-0123456789ab' });
    const user = userEvent.setup();
    render(<OfflineMapsSection />);
    const downloadBtn = await screen.findByRole('button', {
      name: 'Estimate and download current map view for offline use',
    });
    await waitFor(() => {
      expect(downloadBtn).not.toBeDisabled();
    });
    await user.click(downloadBtn);
    await waitFor(() => {
      expect(window.electronAPI.offlineMaps.estimate).toHaveBeenCalledWith(
        expect.objectContaining({ basemapId: 'xyz-0123456789ab' }),
      );
    });
  });

  it('downloads USGS at its rendered native zoom when the viewport is zoomed further in', async () => {
    useMapViewportStore.setState({
      viewport: { center: [40.0, -105.0], zoom: 18 },
      pendingFocus: null,
    });
    const user = userEvent.setup();
    render(<OfflineMapsSection />);
    await user.click(
      screen.getByRole('button', {
        name: 'Estimate and download current map view for offline use',
      }),
    );
    await waitFor(() => {
      expect(window.electronAPI.offlineMaps.estimate).toHaveBeenCalledWith(
        expect.objectContaining({ minZoom: 16, maxZoom: 16 }),
      );
    });
    expect(screen.getByText(/zoom 16–16/)).toBeInTheDocument();
  });

  it('downloads an attested custom XYZ source at its rendered zoom', async () => {
    const { useCustomMapSourcesStore } = await import('@/renderer/stores/customMapSourcesStore');
    const attested = {
      id: 'xyz-0123456789ab' as const,
      kind: 'xyz' as const,
      name: 'Trail',
      attribution: 'Trail maps',
      addedAt: 1,
      host: 'tiles.example.com',
      maxNativeZoom: 18,
      allowOfflineDownload: true,
    };
    vi.mocked(window.electronAPI.offlineMaps.custom.list).mockResolvedValue([attested]);
    useCustomMapSourcesStore.setState({ sources: [attested], loadError: false });
    useMapLayerStore.setState({ basemapId: 'xyz-0123456789ab' });
    useMapViewportStore.setState({
      viewport: { center: [40.0, -105.0], zoom: 18 },
      pendingFocus: null,
    });
    const user = userEvent.setup();
    render(<OfflineMapsSection />);
    const downloadBtn = await screen.findByRole('button', {
      name: 'Estimate and download current map view for offline use',
    });
    await waitFor(() => {
      expect(downloadBtn).not.toBeDisabled();
    });
    await user.click(downloadBtn);
    await waitFor(() => {
      expect(window.electronAPI.offlineMaps.estimate).toHaveBeenCalledWith(
        expect.objectContaining({
          basemapId: 'xyz-0123456789ab',
          minZoom: 18,
          maxZoom: 18,
        }),
      );
    });
    expect(screen.getByText(/zoom 18–18/)).toBeInTheDocument();
  });

  it('auto-caches again when zooming out at the same center', async () => {
    vi.useFakeTimers();
    try {
      localStorage.setItem('mesh-client:offlineMapsAutoCache', '1');
      useMapViewportStore.setState({
        viewport: { center: [40.0, -105.0], zoom: 18 },
        pendingFocus: null,
      });
      render(<OfflineMapsSection />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2100);
      });
      expect(window.electronAPI.offlineMaps.estimate).toHaveBeenCalledTimes(1);
      expect(window.electronAPI.offlineMaps.estimate).toHaveBeenLastCalledWith(
        expect.objectContaining({ minZoom: 16, maxZoom: 16 }),
      );

      act(() => {
        useMapViewportStore.setState({
          viewport: { center: [40.0, -105.0], zoom: 17 },
          pendingFocus: null,
        });
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2100);
      });
      expect(window.electronAPI.offlineMaps.estimate).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('has no axe violations', async () => {
    const { container } = render(<OfflineMapsSection />);
    await waitFor(() => {
      expect(screen.getByText(/Cache:/)).toBeInTheDocument();
    });
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });
});
