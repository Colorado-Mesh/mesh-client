// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useCustomMapSourcesStore } from '@/renderer/stores/customMapSourcesStore';

import { useMapBasemap } from './useMapBasemap';

describe('useMapBasemap', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useCustomMapSourcesStore.setState({ sources: null, loadError: false });
  });

  it('refreshes custom sources once when an active custom id is missing from a loaded list', async () => {
    const added = {
      id: 'xyz-112233445566' as const,
      kind: 'xyz' as const,
      name: 'New Source',
      attribution: 'Example',
      addedAt: 2,
    };
    useCustomMapSourcesStore.setState({ sources: [], loadError: false });
    vi.mocked(window.electronAPI.offlineMaps.custom.list).mockResolvedValueOnce([added]);

    const { result } = renderHook(({ id }) => useMapBasemap(id), {
      initialProps: { id: 'xyz-112233445566' as const },
    });

    await act(async () => {
      await Promise.resolve();
    });

    expect(window.electronAPI.offlineMaps.custom.list).toHaveBeenCalledTimes(1);
    expect(result.current.id).toBe('xyz-112233445566');
    expect(result.current.attribution).toBe('Example');
  });

  it('does not loop refreshes when a deleted custom id stays absent', async () => {
    useCustomMapSourcesStore.setState({ sources: [], loadError: false });
    vi.mocked(window.electronAPI.offlineMaps.custom.list).mockResolvedValue([]);

    const { result } = renderHook(({ id }) => useMapBasemap(id), {
      initialProps: { id: 'xyz-deadbeef0001' as const },
    });

    await act(async () => {
      await Promise.resolve();
    });

    expect(window.electronAPI.offlineMaps.custom.list).toHaveBeenCalledTimes(1);
    expect(result.current.id).toBe('osm');
  });
});
