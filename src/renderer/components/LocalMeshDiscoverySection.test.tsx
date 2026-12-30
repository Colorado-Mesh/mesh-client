import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  MESHCOM_CAPABILITIES,
  MESHCORE_CAPABILITIES,
  MESHTASTIC_CAPABILITIES,
} from '@/renderer/lib/radio/BaseRadioProvider';
import {
  clearProfileScanRecovery,
  listProfileScanRecoveries,
  saveProfileScanRecovery,
} from '@/renderer/lib/radioProfileScan/recoveryStorage';
import {
  releaseProfileScan,
  tryAcquireProfileScan,
} from '@/renderer/lib/radioProfileScan/scanOwnership';
import { MESHCORE_PRESETS } from '@/shared/regionalProfiles/meshcore';

import { LocalMeshDiscoverySection } from './LocalMeshDiscoverySection';

const startMock = vi.fn();
const cancelMock = vi.fn();
let scanState: Record<string, unknown>;

vi.mock('@/renderer/hooks/useMeshcoreProfileScan', () => ({
  useMeshcoreProfileScan: () => ({ ...scanState, start: startMock, cancel: cancelMock }),
}));

beforeEach(() => {
  startMock.mockReset().mockResolvedValue(null);
  cancelMock.mockReset();
  scanState = { running: false, progress: null, result: null, error: null };
  clearProfileScanRecovery('meshcore:');
});

const baseScanProps = {
  capabilities: MESHCORE_CAPABILITIES,
  isConnected: true,
  meshcoreSelfInfo: {
    radioFreq: 910_525_000,
    radioBw: 62_500,
    radioSf: 7,
    radioCr: 5,
    txPower: 17,
  },
  onApplyMeshcoreRadioParams: vi.fn().mockResolvedValue(undefined),
  getMeshcoreNodes: () => new Map(),
};

describe('LocalMeshDiscoverySection', () => {
  it('lists all MeshCore community profiles and starts a selected scan', async () => {
    render(<LocalMeshDiscoverySection {...baseScanProps} />);
    expect(screen.getAllByRole('heading', { name: 'Discover local mesh' })).toHaveLength(1);
    expect(screen.getAllByRole('checkbox')).toHaveLength(MESHCORE_PRESETS.length);
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Discover local mesh' })).toBeEnabled();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(screen.getByRole('button', { name: 'Discover local mesh' })).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: /^USA 910\.525/ }));
    fireEvent.change(screen.getByLabelText('Dwell per profile'), { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Discover local mesh' }));
    expect(startMock).toHaveBeenCalledTimes(1);
    expect(startMock.mock.calls[0]?.[0]).toHaveLength(1);
    expect(startMock.mock.calls[0]?.[0][0]).toMatchObject({ label: 'USA' });
    expect(startMock.mock.calls[0]?.[1]).toBe(5000);
  });

  it('renders progress, hits, and restore errors', () => {
    scanState = {
      running: false,
      progress: null,
      error: null,
      result: {
        cancelled: false,
        stoppedOnError: false,
        restoreError: 'restore rejected',
        startedAtMs: 1,
        finishedAtMs: 2,
        results: [
          {
            profile: {
              id: 'meshcore_usa',
              protocol: 'meshcore',
              label: 'USA',
              frequencyHz: 910_525_000,
              bandwidthHz: 62_500,
              spreadingFactor: 7,
              codingRate: 5,
            },
            hits: [{ id: '42', name: 'Alpha', detail: '2 hops', snr: 7, rssi: -80 }],
          },
        ],
      },
    };
    render(<LocalMeshDiscoverySection {...baseScanProps} />);
    expect(screen.getByText('Scan complete.')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Could not restore original radio settings: restore rejected',
    );
    expect(screen.getByText(/Alpha — 2 hops · SNR 7 · RSSI -80/)).toBeInTheDocument();
  });

  it('shows the Meshtastic MeshBeacon section through capabilities', () => {
    render(
      <LocalMeshDiscoverySection
        capabilities={MESHTASTIC_CAPABILITIES}
        isConnected
        meshtasticBeacon={{
          beacons: new Map(),
          getNodeName: (nodeNum) => `!${nodeNum.toString(16)}`,
          channelConfigs: [],
          loraConfig: null,
          canJoin: true,
          onJoinChannel: vi.fn().mockResolvedValue(undefined),
          onApplyLora: vi.fn().mockResolvedValue(undefined),
        }}
      />,
    );
    expect(screen.getByTestId('local-mesh-discovery-meshtastic')).toBeInTheDocument();
    expect(
      screen.getByText('No beacons heard yet. Turn on Listen for beacons to receive them.'),
    ).toBeInTheDocument();
  });

  it('lists MeshCom regional profiles without automated stepping', () => {
    render(
      <LocalMeshDiscoverySection
        capabilities={MESHCOM_CAPABILITIES}
        isConnected
        meshcomCountryCode="UK8"
      />,
    );
    expect(screen.getByTestId('local-mesh-discovery-meshcom')).toBeInTheDocument();
    expect(screen.getByText('Current MeshCom country setting: UK8')).toBeInTheDocument();
    expect(screen.getByText(/MeshCom UK/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Discover local mesh' })).not.toBeInTheDocument();
  });

  it('waits for scan ownership to release before recovering a pending radio profile', async () => {
    const key = 'meshcore:local';
    const snapshot = { freq: 915_000_000, bw: 250_000, sf: 10, cr: 5, txPower: 17 };
    const applied = { freq: 910_525_000, bw: 62_500, sf: 7, cr: 5, txPower: 17 };
    saveProfileScanRecovery(key, snapshot, applied);
    const token = { connection: {}, setupGeneration: 1 };
    const applyRadioParamsWithToken = vi.fn().mockResolvedValue(undefined);
    const onApply = vi.fn().mockResolvedValue(undefined);
    const abort = new AbortController();
    expect(tryAcquireProfileScan(key, abort)).toBe(true);
    render(
      <LocalMeshDiscoverySection
        {...baseScanProps}
        onApplyMeshcoreRadioParams={onApply}
        meshcoreScanRadio={{
          captureWriteToken: () => token,
          isWriteTokenCurrent: () => true,
          applyRadioParamsWithToken,
          getCurrentRadioParams: () => ({
            radioFreq: applied.freq,
            radioBw: applied.bw,
            radioSf: applied.sf,
            radioCr: applied.cr,
            txPower: applied.txPower,
          }),
        }}
      />,
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(applyRadioParamsWithToken).not.toHaveBeenCalled();

    act(() => {
      releaseProfileScan(key, abort);
    });
    await waitFor(() => {
      expect(applyRadioParamsWithToken).toHaveBeenCalledWith(token, snapshot, applied);
    });
    expect(listProfileScanRecoveries(key)).toEqual([]);
  });

  it('keeps Start enabled after a recovery skip and re-gates Start after reconnect', async () => {
    const key = 'meshcore:local';
    saveProfileScanRecovery(
      key,
      { freq: 915_000_000, bw: 250_000, sf: 10, cr: 5, txPower: 17 },
      { freq: 910_525_000, bw: 62_500, sf: 7, cr: 5, txPower: 17 },
    );
    const { rerender } = render(
      <LocalMeshDiscoverySection
        {...baseScanProps}
        meshcoreScanRadio={{
          captureWriteToken: () => ({ connection: {}, setupGeneration: 1 }),
          isWriteTokenCurrent: () => true,
          applyRadioParamsWithToken: vi.fn().mockResolvedValue(undefined),
          getCurrentRadioParams: () => ({
            radioFreq: 920_000_000,
            radioBw: 250_000,
            radioSf: 10,
            radioCr: 5,
            txPower: 17,
          }),
        }}
      />,
    );
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Discover local mesh' })).toBeEnabled();
    });
    expect(
      screen.getByText('Pending scan recovery was skipped because the radio settings changed.'),
    ).toBeInTheDocument();

    rerender(<LocalMeshDiscoverySection {...baseScanProps} isConnected={false} />);
    expect(screen.getByRole('button', { name: 'Discover local mesh' })).toBeDisabled();
    rerender(<LocalMeshDiscoverySection {...baseScanProps} isConnected />);
    expect(screen.getByRole('button', { name: 'Discover local mesh' })).toBeDisabled();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Discover local mesh' })).toBeEnabled();
    });
  });
});
