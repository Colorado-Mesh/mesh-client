// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useMapToolStore } from '@/renderer/stores/mapToolStore';
import { useWardriveStore } from '@/renderer/stores/wardriveStore';
import type { WardriveSessionSummary } from '@/shared/hobbyistGapsContracts';
import type { WardriveTrackPoint } from '@/shared/wardriveTypes';

import { WardriveMapControls } from './WardriveMapControls';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('leaflet', () => ({
  DomEvent: {
    disableClickPropagation: vi.fn(),
    disableScrollPropagation: vi.fn(),
    off: vi.fn(),
  },
}));

vi.mock('lucide-react-motion', async (importOriginal) => {
  const actual = await importOriginal<object>();
  return {
    ...actual,
    CarFront: () => <span aria-hidden />,
  };
});

vi.mock('./WardriveTrackLayer', () => ({
  WardriveTrackLayer: () => null,
}));

describe('WardriveMapControls', () => {
  beforeEach(() => {
    useWardriveStore.setState({
      activeSession: null,
      sessions: [],
      previewSessionId: null,
      showTrack: true,
      trackPoints: [],
    });
    vi.mocked(window.electronAPI.wardrive.list).mockReset();
    vi.mocked(window.electronAPI.wardrive.getActive).mockReset();
    vi.mocked(window.electronAPI.wardrive.getTrack).mockReset();
    vi.mocked(window.electronAPI.wardrive.list).mockResolvedValue([]);
    vi.mocked(window.electronAPI.wardrive.getActive).mockResolvedValue(null);
    vi.mocked(window.electronAPI.wardrive.getTrack).mockResolvedValue({ points: [] });
    useMapToolStore.setState({ wardrivePanelOpen: true });
  });

  it('keeps the active track refreshing while that recording is previewed', async () => {
    vi.useFakeTimers();
    try {
      const active = { id: 's-active', label: 'Live' } as WardriveSessionSummary;
      useWardriveStore.setState({ activeSession: active, previewSessionId: 's-active' });
      vi.mocked(window.electronAPI.wardrive.getActive).mockResolvedValue(active);
      render(<WardriveMapControls identityId="id-1" />);
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      const before = vi.mocked(window.electronAPI.wardrive.getTrack).mock.calls.length;

      await act(async () => {
        await vi.advanceTimersByTimeAsync(8_000);
      });

      expect(vi.mocked(window.electronAPI.wardrive.getTrack).mock.calls.length).toBeGreaterThan(
        before,
      );
      expect(window.electronAPI.wardrive.getTrack).toHaveBeenLastCalledWith('s-active');
    } finally {
      vi.useRealTimers();
    }
  });

  it('pauses live refresh while a past session is previewed', async () => {
    vi.useFakeTimers();
    try {
      const active = { id: 's-active', label: 'Live' } as WardriveSessionSummary;
      useWardriveStore.setState({ activeSession: active, previewSessionId: 's-past' });
      vi.mocked(window.electronAPI.wardrive.getActive).mockResolvedValue(active);
      render(<WardriveMapControls identityId="id-1" />);
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      const before = vi.mocked(window.electronAPI.wardrive.getTrack).mock.calls.length;

      await act(async () => {
        await vi.advanceTimersByTimeAsync(8_000);
      });

      expect(vi.mocked(window.electronAPI.wardrive.getTrack).mock.calls.length).toBe(before);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the latest selected track when responses resolve out of order', async () => {
    const alpha = {
      id: 's-a',
      label: 'Alpha',
      packetCount: 1,
      nodeCount: 1,
      startedAt: 1,
      endedAt: 2,
    } as unknown as WardriveSessionSummary;
    const beta = {
      id: 's-b',
      label: 'Beta',
      packetCount: 2,
      nodeCount: 2,
      startedAt: 2,
      endedAt: 3,
    } as unknown as WardriveSessionSummary;
    let resolveAlpha: (value: { points: WardriveTrackPoint[] }) => void = () => undefined;
    const alphaTrack = new Promise<{ points: WardriveTrackPoint[] }>((resolve) => {
      resolveAlpha = resolve;
    });
    const betaPoints: WardriveTrackPoint[] = [{ recordedAt: 2, lat: 2, lon: 2 }];

    vi.mocked(window.electronAPI.wardrive.list).mockResolvedValue([alpha, beta]);
    vi.mocked(window.electronAPI.wardrive.getActive).mockResolvedValue(null);
    vi.mocked(window.electronAPI.wardrive.getTrack).mockImplementation((sessionId) =>
      sessionId === 's-a' ? alphaTrack : Promise.resolve({ points: betaPoints }),
    );

    render(<WardriveMapControls identityId="id-1" />);
    fireEvent.click(await screen.findByText('Alpha'));
    fireEvent.click(await screen.findByText('Beta'));
    await waitFor(() => {
      expect(useWardriveStore.getState().trackPoints).toEqual(betaPoints);
    });

    await act(async () => {
      resolveAlpha({ points: [{ recordedAt: 1, lat: 1, lon: 1 }] });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(useWardriveStore.getState().trackPoints).toEqual(betaPoints);
  });

  it('accepts the response when the previewed session is still selected', async () => {
    const alpha = {
      id: 's-a',
      label: 'Alpha',
      packetCount: 1,
      nodeCount: 1,
      startedAt: 1,
      endedAt: 2,
    } as unknown as WardriveSessionSummary;
    const alphaPoints: WardriveTrackPoint[] = [{ recordedAt: 1, lat: 1, lon: 1 }];

    vi.mocked(window.electronAPI.wardrive.list).mockResolvedValue([alpha]);
    vi.mocked(window.electronAPI.wardrive.getActive).mockResolvedValue(null);
    vi.mocked(window.electronAPI.wardrive.getTrack).mockResolvedValue({ points: alphaPoints });

    render(<WardriveMapControls identityId="id-1" />);
    fireEvent.click(await screen.findByText('Alpha'));

    await waitFor(() => {
      expect(useWardriveStore.getState().trackPoints).toEqual(alphaPoints);
    });
  });

  it('does not leave an unhandled rejection when wardrive:list fails on mount', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    vi.mocked(window.electronAPI.wardrive.list).mockRejectedValue(
      new Error('Wardrive unavailable'),
    );

    try {
      render(<WardriveMapControls identityId="id-1" />);
      await waitFor(() => {
        expect(window.electronAPI.wardrive.list).toHaveBeenCalled();
      });
      // Flush microtasks from the soft-caught loadSessions promise.
      await Promise.resolve();
      await Promise.resolve();
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});
