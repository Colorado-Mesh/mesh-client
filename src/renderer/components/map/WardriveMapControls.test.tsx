// @vitest-environment jsdom
import { act, render, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useWardriveStore } from '@/renderer/stores/wardriveStore';
import type { WardriveSessionSummary } from '@/shared/hobbyistGapsContracts';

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

vi.mock('lucide-react-motion', () => ({
  CarFront: () => <span aria-hidden />,
}));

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
