// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { useAlertSectorStore } from '@/renderer/stores/alertSectorStore';

import { useAlertSectorWatcher } from './useAlertSectorWatcher';

describe('useAlertSectorWatcher', () => {
  beforeEach(() => {
    useAlertSectorStore.setState({ sectors: [], log: [], drawActive: false });
  });

  it('appends exit when a watched node leaves the sector', async () => {
    useAlertSectorStore.getState().addSector({
      name: 'A',
      shape: {
        kind: 'circle',
        center: { lat: 40, lon: -105 },
        radiusM: 500,
      },
      nodeIds: [1],
    });

    const inside = { nodeId: 1, lat: 40, lon: -105 };
    const outside = { nodeId: 1, lat: 41, lon: -105 };

    const { rerender } = renderHook(
      ({ nodes }: { nodes: (typeof inside)[] }) => {
        useAlertSectorWatcher(nodes);
      },
      {
        initialProps: {
          nodes: [inside],
        },
      },
    );

    // Debounce requires consecutive outside samples before exit.
    act(() => {
      rerender({ nodes: [outside] });
    });
    act(() => {
      rerender({ nodes: [outside] });
    });
    act(() => {
      rerender({ nodes: [outside] });
    });

    await waitFor(() => {
      expect(useAlertSectorStore.getState().log.some((e) => e.kind === 'exit')).toBe(true);
    });
  });
});
