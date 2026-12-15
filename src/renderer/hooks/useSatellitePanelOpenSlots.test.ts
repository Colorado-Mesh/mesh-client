import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { SatellitePanelState } from '@/shared/satellitePanel';

import { useSatellitePanelOpenSlots } from './useSatellitePanelOpenSlots';

const api = window.electronAPI.satellitePanel;

let emitState: ((state: SatellitePanelState) => void) | undefined;

beforeEach(() => {
  vi.clearAllMocks();
  emitState = undefined;
  Object.defineProperty(api, 'available', { configurable: true, value: true });
  vi.mocked(api.onState).mockImplementation((callback) => {
    emitState = callback;
    return () => {};
  });
});

describe('useSatellitePanelOpenSlots', () => {
  it('initializes from getOpen and follows open/close state events', async () => {
    vi.mocked(api.getOpen).mockResolvedValue(['mapOverview:meshtastic']);
    const { result } = renderHook(() => useSatellitePanelOpenSlots());
    await waitFor(() => {
      expect(result.current.has('mapOverview:meshtastic')).toBe(true);
    });

    act(() => {
      emitState?.({ slot: 'mapRadar:meshtastic', open: true, ready: true });
    });
    expect(result.current.has('mapRadar:meshtastic')).toBe(true);

    act(() => {
      emitState?.({ slot: 'mapOverview:meshtastic', open: false, ready: false });
    });
    expect(result.current.has('mapOverview:meshtastic')).toBe(false);
  });
});
