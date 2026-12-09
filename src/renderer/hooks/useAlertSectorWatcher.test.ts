// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useAlertSectorStore } from '@/renderer/stores/alertSectorStore';

import { resetAlertSectorWatchersForTests, useAlertSectorWatcher } from './useAlertSectorWatcher';

describe('useAlertSectorWatcher', () => {
  beforeEach(() => {
    resetAlertSectorWatchersForTests();
    useAlertSectorStore.setState({ sectors: [], log: [], drawActive: false });
  });

  afterEach(() => {
    vi.useRealTimers();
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

  it('keeps a loss latch when the same timestamp-less position is re-fed', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    useAlertSectorStore.getState().addSector({
      name: 'A',
      shape: {
        kind: 'circle',
        center: { lat: 40, lon: -105 },
        radiusM: 500,
      },
      nodeIds: [1],
    });
    const node = { nodeId: 1, lat: 40, lon: -105 };
    const { rerender, unmount } = renderHook(
      ({ nodes }: { nodes: (typeof node)[] }) => {
        useAlertSectorWatcher(nodes);
      },
      { initialProps: { nodes: [node] } },
    );
    const losses = () => useAlertSectorStore.getState().log.filter((e) => e.kind === 'loss');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10 * 60_000);
    });
    expect(losses()).toHaveLength(1);

    act(() => {
      rerender({ nodes: [{ ...node }] });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10 * 60_000);
    });
    expect(losses()).toHaveLength(1);

    act(() => {
      rerender({ nodes: [{ nodeId: 1, lat: 40.02, lon: -105 }] });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10 * 60_000);
    });
    expect(losses()).toHaveLength(2);
    unmount();
    vi.useRealTimers();
  });

  it('does not starve loss-of-contact checks when other mesh nodes report packets every 5s (MAP-03)', async () => {
    vi.useFakeTimers();
    const start = Date.parse('2026-01-01T00:00:00Z');
    vi.setSystemTime(start);
    useAlertSectorStore.getState().addSector({
      name: 'Watch',
      shape: { kind: 'circle', center: { lat: 40, lon: -105 }, radiusM: 500 },
      nodeIds: [1],
      protocol: 'meshtastic',
    });

    const watched = { nodeId: 1, lat: 40, lon: -105, observedAtMs: start };
    const { rerender, unmount } = renderHook(
      ({
        nodes,
      }: {
        nodes: { nodeId: number; lat: number; lon: number; observedAtMs: number }[];
      }) => {
        useAlertSectorWatcher(nodes, 'meshtastic');
      },
      {
        initialProps: {
          nodes: [watched, { nodeId: 2, lat: 40.5, lon: -105.5, observedAtMs: start }],
        },
      },
    );

    // Simulate an unrelated node sending a packet every 5s for 11 minutes.
    for (let elapsed = 5_000; elapsed <= 11 * 60_000; elapsed += 5_000) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000);
        rerender({
          nodes: [watched, { nodeId: 2, lat: 40.5, lon: -105.5, observedAtMs: start + elapsed }],
        });
      });
    }

    expect(useAlertSectorStore.getState().log.filter((e) => e.kind === 'loss')).toHaveLength(1);
    unmount();
    vi.useRealTimers();
  });
});
