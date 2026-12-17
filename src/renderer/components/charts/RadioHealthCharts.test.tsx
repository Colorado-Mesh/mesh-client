// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { RadioHealthCharts } from './RadioHealthCharts';

describe('RadioHealthCharts', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('shows the empty state when no samples have been recorded', async () => {
    vi.mocked(window.electronAPI.db.getRadioHealthSamples).mockResolvedValue([]);
    render(
      <RadioHealthCharts
        protocol="meshcore"
        identityId="identity-1"
        radioId={9}
        refreshToken={1}
      />,
    );
    expect(await screen.findByText(/No radio health samples yet/)).toBeInTheDocument();
  });

  it('shows latest sampled load, damaged-frame share, and noise floor', async () => {
    const now = Date.now();
    vi.mocked(window.electronAPI.db.getRadioHealthSamples).mockResolvedValue([
      {
        protocol: 'meshcore',
        identityId: 'identity-1',
        radioId: 9,
        recordedAt: now - 60_000,
        rxAirSecs: 0,
        txAirSecs: 0,
        recvPackets: 0,
        recvErrors: 0,
        noiseFloorDbm: -110,
      },
      {
        protocol: 'meshcore',
        identityId: 'identity-1',
        radioId: 9,
        recordedAt: now,
        rxAirSecs: 6,
        txAirSecs: 6,
        recvPackets: 90,
        recvErrors: 10,
        noiseFloorDbm: -108,
      },
    ]);
    render(
      <RadioHealthCharts
        protocol="meshcore"
        identityId="identity-1"
        radioId={9}
        refreshToken={1}
      />,
    );
    expect(await screen.findByText('Radio health history')).toBeInTheDocument();
    expect(screen.getByText('20.0%')).toBeInTheDocument();
    expect(screen.getByText('10.0%')).toBeInTheDocument();
    expect(screen.getByText('-108 dBm')).toBeInTheDocument();
  });

  it('keeps loaded samples and shows an error when a refresh fails', async () => {
    const now = Date.now();
    const load = vi.mocked(window.electronAPI.db.getRadioHealthSamples);
    load.mockResolvedValueOnce([
      {
        protocol: 'meshcore',
        identityId: 'identity-1',
        radioId: 9,
        recordedAt: now - 60_000,
        rxAirSecs: 0,
        txAirSecs: 0,
        recvPackets: 0,
        recvErrors: 0,
        noiseFloorDbm: -110,
      },
      {
        protocol: 'meshcore',
        identityId: 'identity-1',
        radioId: 9,
        recordedAt: now,
        rxAirSecs: 6,
        txAirSecs: 0,
        recvPackets: 90,
        recvErrors: 10,
        noiseFloorDbm: -108,
      },
    ]);
    load.mockRejectedValueOnce(new Error('db read failed'));
    const { rerender } = render(
      <RadioHealthCharts
        protocol="meshcore"
        identityId="identity-1"
        radioId={9}
        refreshToken={1}
      />,
    );
    expect(await screen.findByText('Radio health history')).toBeInTheDocument();
    expect(screen.getByText('-108 dBm')).toBeInTheDocument();
    rerender(
      <RadioHealthCharts
        protocol="meshcore"
        identityId="identity-1"
        radioId={9}
        refreshToken={2}
      />,
    );
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Could not load radio health history.');
    });
    expect(screen.getByText('-108 dBm')).toBeInTheDocument();
  });

  it('shows a load error instead of the empty state on an initial failure', async () => {
    vi.mocked(window.electronAPI.db.getRadioHealthSamples).mockRejectedValue(new Error('nope'));
    render(
      <RadioHealthCharts
        protocol="meshcore"
        identityId="identity-1"
        radioId={9}
        refreshToken={1}
      />,
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not load radio health history.',
    );
    expect(screen.queryByText(/No radio health samples yet/)).not.toBeInTheDocument();
  });

  it('treats a reported receive-error counter as supported even when no frames arrived', async () => {
    const now = Date.now();
    vi.mocked(window.electronAPI.db.getRadioHealthSamples).mockResolvedValue([
      {
        protocol: 'meshcore',
        identityId: 'identity-1',
        radioId: 9,
        recordedAt: now - 60_000,
        rxAirSecs: 0,
        txAirSecs: 0,
        recvPackets: 50,
        recvErrors: 2,
        noiseFloorDbm: -110,
      },
      {
        protocol: 'meshcore',
        identityId: 'identity-1',
        radioId: 9,
        recordedAt: now,
        rxAirSecs: 1,
        txAirSecs: 1,
        recvPackets: 50,
        recvErrors: 2,
        noiseFloorDbm: -108,
      },
    ]);
    render(
      <RadioHealthCharts
        protocol="meshcore"
        identityId="identity-1"
        radioId={9}
        refreshToken={1}
      />,
    );
    expect(await screen.findByText('-108 dBm')).toBeInTheDocument();
    expect(screen.queryByText(/does not report a receive-error counter/)).not.toBeInTheDocument();
  });

  it('shows the unsupported message when samples lack receive-error counters', async () => {
    const now = Date.now();
    vi.mocked(window.electronAPI.db.getRadioHealthSamples).mockResolvedValue([
      {
        protocol: 'meshcore',
        identityId: 'identity-1',
        radioId: 9,
        recordedAt: now - 60_000,
        rxAirSecs: 0,
        txAirSecs: 0,
        recvPackets: 50,
        recvErrors: null,
        noiseFloorDbm: -110,
      },
    ]);
    render(
      <RadioHealthCharts
        protocol="meshcore"
        identityId="identity-1"
        radioId={9}
        refreshToken={1}
      />,
    );
    expect(await screen.findByText(/does not report a receive-error counter/)).toBeInTheDocument();
    expect(
      screen.getAllByText(/At least two samples in this range are needed to draw a trend/i).length,
    ).toBeGreaterThanOrEqual(2);
  });
});
