import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '@/renderer/lib/a11yTestHelpers';
import type { MeshNode } from '@/renderer/lib/types';
import { useWatchedNodesStore } from '@/renderer/stores/watchedNodesStore';

import { WatchedNodesGlanceChrome } from './WatchedNodesGlanceChrome';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values ? `${key}:${JSON.stringify(values)}` : key,
  }),
}));

function node(id: number): MeshNode {
  return {
    node_id: id,
    long_name: `Radio ${id}`,
    short_name: `R${id}`,
    hw_model: 'Test',
    snr: 1,
    battery: 100,
    last_heard: Date.now(),
    latitude: 40,
    longitude: -105,
  };
}

describe('WatchedNodesGlanceChrome', () => {
  beforeEach(() => {
    useWatchedNodesStore.setState({ watchedNodeIds: new Set([1]) });
  });

  it('lists watched nodes and opens detail on row click', async () => {
    const onNodeClick = vi.fn();
    const { container } = render(
      <WatchedNodesGlanceChrome
        nodes={new Map([[1, node(1)]])}
        observations={[{ nodeId: 1, ts: Date.now() }]}
        onNodeClick={onNodeClick}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /mapPanel\.watchedGlance\.chipAria/ }));
    // Axe while the watched-node panel is expanded (before row click closes it).
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
    fireEvent.click(screen.getByRole('button', { name: /mapPanel\.watchedGlance\.rowAria/ }));
    expect(onNodeClick).toHaveBeenCalledWith(1);
  });
});
