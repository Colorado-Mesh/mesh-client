// @vitest-environment jsdom
import { render, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useWardriveStore } from '@/renderer/stores/wardriveStore';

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
