import { act, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  clearProfileScanRecovery,
  listProfileScanRecoveries,
  saveProfileScanRecovery,
} from '@/renderer/lib/radioProfileScan/recoveryStorage';
import {
  releaseProfileScan,
  tryAcquireProfileScan,
} from '@/renderer/lib/radioProfileScan/scanOwnership';

import { ReticulumLocalDiscoverySection } from './ReticulumLocalDiscoverySection';

const startMock = vi.fn();
const cancelMock = vi.fn();
let scanState: Record<string, unknown>;

vi.mock('@/renderer/hooks/useReticulumProfileScan', () => ({
  useReticulumProfileScan: () => ({ ...scanState, start: startMock, cancel: cancelMock }),
}));
vi.mock('@/renderer/lib/reticulum/restartReticulumStack', () => ({
  restartReticulumStack: vi.fn().mockResolvedValue({ ok: true, restarted: true }),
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
  beforeEach(() => {
    clearProfileScanRecovery('reticulum:');
  });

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

  it('skips recovery while a scan owns the interface and retries after release', async () => {
    const snapshot = {
      interfaceName: 'Test RNode',
      frequency: 914_875_000,
      bandwidth: 125_000,
      spreading_factor: 8,
      coding_rate: 5,
      txpower: 14,
    };
    const applied = {
      frequency: 910_525_000,
      bandwidth: 62_500,
      spreading_factor: 7,
      coding_rate: 5,
      txpower: 14,
    };
    saveProfileScanRecovery('reticulum:rnode-1', snapshot, applied);
    const iface = {
      id: 'rnode-1',
      name: 'Test RNode',
      type: 'rnode',
      enabled: true,
      ...applied,
    };
    const proxyPut = vi.fn((_path: string, body: unknown) => {
      const patch = { ...(body as Record<string, unknown>) };
      delete patch.expected_rf;
      Object.assign(iface, patch);
      return Promise.resolve({ ok: true });
    });
    window.electronAPI.reticulum.proxyPut = proxyPut;
    window.electronAPI.reticulum.proxyGet = vi.fn((path: string) =>
      path === '/api/v1/interfaces'
        ? Promise.resolve({ interfaces: [{ ...iface }] })
        : Promise.resolve({ peers: [] }),
    );
    const abort = new AbortController();
    expect(tryAcquireProfileScan('reticulum:rnode-1', abort)).toBe(true);
    render(<ReticulumLocalDiscoverySection sidecarApiReady sidecarRunning />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(proxyPut).not.toHaveBeenCalled();
    expect(window.electronAPI.reticulum.proxyGet).not.toHaveBeenCalled();

    act(() => {
      releaseProfileScan('reticulum:rnode-1', abort);
    });
    await waitFor(() => {
      expect(proxyPut).toHaveBeenCalledWith(
        '/api/v1/interfaces/rnode-1',
        expect.objectContaining({
          frequency: snapshot.frequency,
          bandwidth: snapshot.bandwidth,
          spreading_factor: snapshot.spreading_factor,
          coding_rate: snapshot.coding_rate,
          txpower: snapshot.txpower,
          expected_rf: applied,
        }),
      );
    });
    expect(listProfileScanRecoveries('reticulum:')).toEqual([]);
  });

  it('keeps Start enabled when recovery skips because interface settings changed', async () => {
    saveProfileScanRecovery(
      'reticulum:rnode-1',
      {
        interfaceName: 'Test RNode',
        frequency: 914_875_000,
        bandwidth: 125_000,
        spreading_factor: 8,
        coding_rate: 5,
        txpower: 14,
      },
      {
        frequency: 910_525_000,
        bandwidth: 62_500,
        spreading_factor: 7,
        coding_rate: 5,
        txpower: 14,
      },
    );
    window.electronAPI.reticulum.proxyGet = vi.fn().mockResolvedValue({
      interfaces: [
        {
          id: 'rnode-1',
          name: 'Test RNode',
          type: 'rnode',
          enabled: true,
          frequency: 920_000_000,
          bandwidth: 125_000,
          spreading_factor: 8,
          coding_rate: 5,
          txpower: 14,
        },
      ],
    });
    render(<ReticulumLocalDiscoverySection sidecarApiReady sidecarRunning />);
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Discover local mesh' })).toBeEnabled();
    });
    expect(
      screen.getByText(
        'Pending scan recovery was skipped for Test RNode because the interface settings changed.',
      ),
    ).toBeInTheDocument();
  });
});
