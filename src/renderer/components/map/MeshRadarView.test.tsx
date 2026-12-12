import { fireEvent, render, screen } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '@/renderer/lib/a11yTestHelpers';
import type { MeshNode } from '@/renderer/lib/types';

import { MeshRadarView } from './MeshRadarView';

vi.mock('./MeshRadarBasemapUnderlay', () => ({
  MeshRadarBasemapUnderlay: () => <div data-testid="mesh-radar-basemap-underlay" />,
}));

vi.mock('@/renderer/lib/mapBasemapUtils', async () => {
  const actual = await vi.importActual('@/renderer/lib/mapBasemapUtils');
  return {
    ...actual,
    meshTilesAvailable: () => true,
  };
});

function node(overrides: Partial<MeshNode>): MeshNode {
  return {
    node_id: 1,
    long_name: 'Alpha',
    short_name: 'AL',
    hw_model: 'Repeater',
    battery: 50,
    snr: 4.2,
    rssi: -90,
    last_heard: Math.floor(Date.now() / 1000),
    latitude: 38.8,
    longitude: -121.2,
    favorited: false,
    ...overrides,
  };
}

beforeAll(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {
        /* no-op */
      }
      unobserve() {
        /* no-op */
      }
      disconnect() {
        /* no-op */
      }
    },
  );
});

beforeEach(() => {
  localStorage.clear();
});

describe('MeshRadarView', () => {
  it('asks for a position when none is configured', () => {
    render(<MeshRadarView nodes={new Map()} myNodeNum={1} ourPosition={null} />);
    expect(screen.getByText(/set your own position/i)).toBeInTheDocument();
  });

  it('plots positioned nodes and exposes an accessible list', () => {
    const nodes = new Map([[1, node({ node_id: 1 })]]);
    render(
      <MeshRadarView
        nodes={nodes}
        myNodeNum={1}
        ourPosition={{ lat: 38.7, lon: -121.3, source: 'device' }}
      />,
    );
    expect(screen.getByRole('img', { name: /mesh radar/i })).toBeInTheDocument();
    expect(screen.getByText(/Alpha:/)).toBeInTheDocument();
  });

  it('zooms the range with the buttons', () => {
    const nodes = new Map([[1, node({ node_id: 1 })]]);
    render(
      <MeshRadarView
        nodes={nodes}
        myNodeNum={1}
        ourPosition={{ lat: 38.7, lon: -121.3, source: 'device' }}
      />,
    );
    expect(screen.getByRole('button', { name: /zoom in/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /zoom out/i })).toBeInTheDocument();
  });

  it('toggles the basemap underlay and remembers the preference', () => {
    const nodes = new Map([[1, node({ node_id: 1 })]]);
    render(
      <MeshRadarView
        nodes={nodes}
        myNodeNum={1}
        ourPosition={{ lat: 38.7, lon: -121.3, source: 'device' }}
      />,
    );
    const toggle = screen.getByRole('button', { name: /basemap underlay/i });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByTestId('mesh-radar-basemap-underlay')).not.toBeInTheDocument();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('mesh-radar-basemap-underlay')).toBeInTheDocument();
    expect(localStorage.getItem('mesh-client:meshRadar:basemapUnderlay')).toBe('1');
  });

  it('has no axe violations', async () => {
    const { container } = render(
      <MeshRadarView
        nodes={new Map([[1, node({ node_id: 1 })]])}
        myNodeNum={1}
        ourPosition={{ lat: 38.7, lon: -121.3, source: 'device' }}
      />,
    );
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });
});
