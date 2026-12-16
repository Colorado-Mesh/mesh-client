// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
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
});
