import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import type * as Recharts from 'recharts';
import { describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '../lib/a11yTestHelpers';
import { downloadBlob } from '../lib/downloadBlob';
import { MESHCORE_CAPABILITIES, MESHTASTIC_CAPABILITIES } from '../lib/radio/BaseRadioProvider';
import TelemetryPanel from './TelemetryPanel';

vi.mock('../lib/downloadBlob', () => ({
  downloadBlob: vi.fn(),
}));

vi.mock('recharts', async (importOriginal) => {
  const actual = await importOriginal<typeof Recharts>();
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: ReactNode }) => (
      <actual.ResponsiveContainer width={800} height={250}>
        {children}
      </actual.ResponsiveContainer>
    ),
  };
});

describe('TelemetryPanel', () => {
  it('shows environment empty hint when battery data exists but no env history', async () => {
    const { container } = render(
      <TelemetryPanel
        telemetry={[{ timestamp: Date.now(), batteryLevel: 80, voltage: 3.9 }]}
        signalTelemetry={[]}
        environmentTelemetry={[]}
        useFahrenheit={false}
        onToggleFahrenheit={() => {}}
        onRefresh={async () => {}}
        isConnected
        capabilities={MESHCORE_CAPABILITIES}
      />,
    );
    expect(screen.getByTestId('env-telemetry-empty-hint')).toBeInTheDocument();
    expect(screen.getByText(/No environment sensor data heard yet/i)).toBeInTheDocument();
    expect(container.querySelector('.text-ink-600')).toBeNull();
    hydrateAxeThemeColors(container);
    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });

  it('shows environment section when store has MeshCore-style env data', async () => {
    const { useEnvironmentTelemetryStore } = await import('../stores/environmentTelemetryStore');
    const { useIdentityStore, addIdentity, setActiveIdentity } =
      await import('../stores/identityStore');
    const { meshcoreProtocol } = await import('../lib/protocols/MeshCoreProtocol');
    const { MESHCORE_CAPABILITIES: caps } = await import('../lib/radio/BaseRadioProvider');
    useEnvironmentTelemetryStore.setState({ history: new Map() });
    useIdentityStore.setState({ identities: {}, activeIdentityId: null });
    addIdentity({
      id: 'id-mc',
      protocol: meshcoreProtocol,
      signature: 'test',
      transports: [],
      createdAt: 1,
      lastSeenAt: 1,
    });
    setActiveIdentity('id-mc');
    useEnvironmentTelemetryStore
      .getState()
      .recordReading(
        'meshcore',
        'id-mc',
        0x1234abcd,
        { temperature: 21.25, relativeHumidity: 55 },
        'rpc',
      );
    const { container } = render(
      <TelemetryPanel
        telemetry={[]}
        signalTelemetry={[]}
        environmentTelemetry={[]}
        useFahrenheit={false}
        onToggleFahrenheit={() => {}}
        onRefresh={async () => {}}
        isConnected
        capabilities={caps}
      />,
    );
    expect(screen.queryByTestId('env-telemetry-empty-hint')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Temperature & Humidity/i })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(
      screen.getByRole('img', { name: /Temperature and humidity chart/i }),
    ).toHaveAccessibleName(/21\.3/);
    hydrateAxeThemeColors(container);
    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });

  it('exposes battery chart aria-label with latest values', () => {
    render(
      <TelemetryPanel
        telemetry={[
          { timestamp: Date.now() - 1000, batteryLevel: 80, voltage: 3.9 },
          { timestamp: Date.now(), batteryLevel: 78, voltage: 3.85 },
        ]}
        signalTelemetry={[]}
        environmentTelemetry={[]}
        useFahrenheit={false}
        onToggleFahrenheit={() => {}}
        onRefresh={async () => {}}
        isConnected
      />,
    );
    expect(screen.getByRole('button', { name: /Battery & Voltage/i })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(screen.getByRole('img', { name: /Battery and voltage chart/i })).toHaveAccessibleName(
      /78 percent.*3\.85 V/,
    );
  });
  it('matches signal axes, unit labels, legend and curves to their series', async () => {
    render(
      <TelemetryPanel
        telemetry={[]}
        signalTelemetry={[
          { timestamp: Date.now() - 1000, snr: 4, rssi: -90 },
          { timestamp: Date.now(), snr: 5, rssi: -88 },
        ]}
        environmentTelemetry={[]}
        useFahrenheit={false}
        onToggleFahrenheit={() => {}}
        onRefresh={async () => {}}
        isConnected
      />,
    );
    expect(screen.getByRole('button', { name: /Signal Quality/i })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    const chart = screen.getByRole('img', { name: /Signal quality chart/i });
    expect(chart).toHaveAccessibleName(/5 dB.*-88 dBm/);
    for (const [index, unit, series, color] of [
      [0, 'dB', 'SNR', 'var(--color-orange-400)'],
      [1, 'dBm', 'RSSI', 'var(--color-blue-400)'],
    ] as const) {
      const axis = chart.querySelectorAll('.recharts-yAxis')[index];
      expect(axis?.querySelector('.recharts-cartesian-axis-line')).toHaveAttribute('stroke', color);
      // jsdom 31 drops `var(...)` when recharts applies it through CSSOM, so the colour
      // contract is asserted on the SVG attributes below (axis line + curve stroke).
      expect(within(chart).getByText(unit)).toBeInTheDocument();
      expect(within(chart).getByText(series)).toBeInTheDocument();
      await waitFor(() => {
        expect(chart.querySelectorAll('.recharts-line-curve')[index]).toHaveAttribute(
          'stroke',
          color,
        );
      });
    }
  });

  it('bounds the legend in All nodes mode so the plot keeps its space', async () => {
    const { useEnvironmentTelemetryStore } = await import('../stores/environmentTelemetryStore');
    const { useIdentityStore, addIdentity, setActiveIdentity } =
      await import('../stores/identityStore');
    const { meshcoreProtocol } = await import('../lib/protocols/MeshCoreProtocol');
    const { MESHCORE_CAPABILITIES: caps } = await import('../lib/radio/BaseRadioProvider');
    useEnvironmentTelemetryStore.setState({ history: new Map() });
    useIdentityStore.setState({ identities: {}, activeIdentityId: null });
    addIdentity({
      id: 'id-mc-all',
      protocol: meshcoreProtocol,
      signature: 'test-all',
      transports: [],
      createdAt: 1,
      lastSeenAt: 1,
    });
    setActiveIdentity('id-mc-all');
    const store = useEnvironmentTelemetryStore.getState();
    for (let i = 0; i < 6; i++) {
      const nodeId = 0x1000 + i;
      store.recordReading(
        'meshcore',
        'id-mc-all',
        nodeId,
        { temperature: 20 + i, relativeHumidity: 40 + i },
        'rpc',
      );
      store.recordReading(
        'meshcore',
        'id-mc-all',
        nodeId,
        { temperature: 21 + i, relativeHumidity: 41 + i },
        'rpc',
      );
    }
    const { container } = render(
      <TelemetryPanel
        telemetry={[]}
        signalTelemetry={[]}
        environmentTelemetry={[]}
        useFahrenheit={false}
        onToggleFahrenheit={() => {}}
        onRefresh={async () => {}}
        isConnected
        capabilities={caps}
      />,
    );
    fireEvent.change(screen.getByRole('combobox', { name: /Sensor node/i }), {
      target: { value: 'all' },
    });
    const wrappers = container.querySelectorAll('.recharts-legend-wrapper');
    expect(wrappers.length).toBeGreaterThan(0);
    for (const w of wrappers) {
      expect(w).toHaveStyle({ maxHeight: '64px', overflowY: 'auto' });
    }
    expect(container.querySelector('.recharts-cartesian-grid')).not.toBeNull();
  });

  it('includes live session environment readings in CSV export when store history is empty', async () => {
    const { useEnvironmentTelemetryStore } = await import('../stores/environmentTelemetryStore');
    const { useIdentityStore } = await import('../stores/identityStore');
    useEnvironmentTelemetryStore.setState({ history: new Map() });
    useIdentityStore.setState({ identities: {}, activeIdentityId: null });
    vi.mocked(downloadBlob).mockClear();
    const timestamp = Date.UTC(2026, 0, 2, 3, 4, 5);
    render(
      <TelemetryPanel
        telemetry={[]}
        signalTelemetry={[]}
        environmentTelemetry={[
          {
            timestamp,
            nodeNum: 42,
            temperature: 22.5,
            relativeHumidity: 48,
          },
        ]}
        useFahrenheit={false}
        onToggleFahrenheit={() => {}}
        onRefresh={async () => {}}
        isConnected
      />,
    );
    const exportButton = screen.getByRole('button', { name: /Export CSV/i });
    fireEvent.click(exportButton);
    expect(downloadBlob).toHaveBeenCalledTimes(1);
    const [blob] = vi.mocked(downloadBlob).mock.calls[0];
    const csv = await blob.text();
    expect(csv).toContain('2026-01-02T03:04:05.000Z,environment,42,');
    expect(csv).toContain('22.5');
    expect(csv).toContain('48');
  });

  it('exports a live environment reading once when acquisition and persistence times differ', async () => {
    const { useEnvironmentTelemetryStore } = await import('../stores/environmentTelemetryStore');
    const { addIdentity, setActiveIdentity, useIdentityStore } =
      await import('../stores/identityStore');
    const { meshtasticProtocol } = await import('../lib/protocols/MeshtasticProtocol');
    useEnvironmentTelemetryStore.setState({ history: new Map() });
    useIdentityStore.setState({ identities: {}, activeIdentityId: null });
    addIdentity({
      id: 'id-mt-merge',
      protocol: meshtasticProtocol,
      signature: 'test-merge',
      transports: [],
      createdAt: 1,
      lastSeenAt: 1,
    });
    setActiveIdentity('id-mt-merge');
    const acquisition = Date.UTC(2026, 0, 2, 3, 4, 5);
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(acquisition + 1234);
    try {
      useEnvironmentTelemetryStore
        .getState()
        .recordReading(
          'meshtastic',
          'id-mt-merge',
          42,
          { temperature: 22.5, relativeHumidity: 48 },
          'rf',
        );
    } finally {
      nowSpy.mockRestore();
    }
    vi.mocked(downloadBlob).mockClear();
    render(
      <TelemetryPanel
        telemetry={[]}
        signalTelemetry={[]}
        environmentTelemetry={[
          {
            timestamp: acquisition,
            nodeNum: 42,
            temperature: 22.5,
            relativeHumidity: 48,
          },
        ]}
        useFahrenheit={false}
        onToggleFahrenheit={() => {}}
        onRefresh={async () => {}}
        isConnected
        capabilities={MESHTASTIC_CAPABILITIES}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Export CSV/i }));
    expect(downloadBlob).toHaveBeenCalledTimes(1);
    const [blob] = vi.mocked(downloadBlob).mock.calls[0];
    const csv = await blob.text();
    expect(csv.match(/,environment,42,/g)).toHaveLength(1);
    expect(csv).toContain('22.5');
    expect(csv).toContain('48');
  });

  it('shows MeshCore flood send percent with raw flood/direct counts', () => {
    render(
      <TelemetryPanel
        telemetry={[]}
        signalTelemetry={[]}
        environmentTelemetry={[]}
        useFahrenheit={false}
        onToggleFahrenheit={() => {}}
        onRefresh={async () => {}}
        isConnected
        capabilities={MESHCORE_CAPABILITIES}
        meshcorePacketStats={{
          sent: 100,
          recv: 50,
          nSentFlood: 95,
          nSentDirect: 5,
          nRecvFlood: 40,
          nRecvDirect: 10,
        }}
      />,
    );
    expect(screen.getByRole('img', { name: 'Sent vs received' })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Flood vs direct' })).toBeInTheDocument();
    expect(screen.getByText('95')).toBeInTheDocument();
    expect(screen.getByText('5')).toBeInTheDocument();
    expect(screen.getByText('95%')).toBeInTheDocument();
    expect(screen.getByLabelText(/About flood send percentage/i)).toBeInTheDocument();
  });
});
