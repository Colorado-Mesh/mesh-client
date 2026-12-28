import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ReticulumLocalDiscoverySection } from './ReticulumLocalDiscoverySection';

const startMock = vi.fn();
const cancelMock = vi.fn();
let scanState: Record<string, unknown>;

vi.mock('@/renderer/hooks/useReticulumProfileScan', () => ({
  useReticulumProfileScan: () => ({ ...scanState, start: startMock, cancel: cancelMock }),
}));

beforeEach(() => {
  startMock.mockReset().mockResolvedValue(null);
  cancelMock.mockReset();
  scanState = { running: false, progress: null, result: null, error: null };
  window.electronAPI.reticulum.proxyGet = vi.fn().mockResolvedValue({
    interfaces: [
      {
        id: 'rnode-1',
        name: 'Test RNode',
        type: 'rnode',
        enabled: true,
        frequency: 914_875_000,
        bandwidth: 125_000,
        spreading_factor: 8,
        coding_rate: 5,
        txpower: 14,
      },
    ],
  });
});

describe('ReticulumLocalDiscoverySection', () => {
  it('loads enabled RNode interfaces and allows starting a scan', async () => {
    render(<ReticulumLocalDiscoverySection sidecarApiReady sidecarRunning />);
    expect(screen.getByTestId('local-mesh-discovery-reticulum')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByLabelText('RNode interface')).toHaveValue('rnode-1');
    });
    expect(screen.getAllByRole('checkbox').length).toBeGreaterThan(20);
    expect(screen.getByRole('button', { name: 'Discover local mesh' })).toBeEnabled();
  });

  it('shows stack stopped and no-interface guidance', async () => {
    const { rerender } = render(
      <ReticulumLocalDiscoverySection sidecarApiReady={false} sidecarRunning={false} />,
    );
    expect(
      screen.getByText('Start the Reticulum stack to discover local RNode profiles.'),
    ).toBeInTheDocument();
    window.electronAPI.reticulum.proxyGet = vi.fn().mockResolvedValue({ interfaces: [] });
    rerender(<ReticulumLocalDiscoverySection sidecarApiReady sidecarRunning />);
    await waitFor(() => {
      expect(
        screen.getByText(
          'No enabled RNode interface found. Enable an RNode in Connection → Interfaces first.',
        ),
      ).toBeInTheDocument();
    });
  });

  it('renders restored-scan results and restore errors', async () => {
    scanState = {
      running: false,
      progress: null,
      error: null,
      result: {
        cancelled: false,
        stoppedOnError: false,
        restoreError: 'patch failed',
        startedAtMs: 1,
        finishedAtMs: 2,
        results: [
          {
            profile: {
              id: 'rnode_us',
              protocol: 'reticulum',
              label: 'United States',
              frequencyHz: 914_875_000,
              bandwidthHz: 125_000,
              spreadingFactor: 8,
              codingRate: 5,
            },
            hits: [{ id: 'aa11', name: 'Alpha', detail: '1 hop' }],
          },
        ],
      },
    };
    render(<ReticulumLocalDiscoverySection sidecarApiReady sidecarRunning />);
    await waitFor(() => {
      expect(screen.getByText(/Alpha — 1 hop/)).toBeInTheDocument();
    });
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Could not restore original radio settings: patch failed',
    );
  });
});
