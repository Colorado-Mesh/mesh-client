import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '../lib/a11yTestHelpers';
import type { DiagnosticRow, MeshNode } from '../lib/types';
import NodeInfoBody from './NodeInfoBody';

function makeNode(partial: Partial<MeshNode> & Pick<MeshNode, 'node_id'>): MeshNode {
  return {
    long_name: 'N',
    short_name: '',
    hw_model: '',
    snr: 0,
    battery: 0,
    last_heard: Date.now(),
    latitude: null,
    longitude: null,
    ...partial,
  };
}

const diagnosticsStoreState = {
  diagnosticRows: [] as DiagnosticRow[],
  packetStats: new Map(),
  hopHistory: new Map(),
  nodeRedundancy: new Map(),
  meshcoreHopHistory: new Map(),
  meshcoreTraceHistory: new Map(),
  loadMeshcorePathHistory: vi.fn(),
  getCuStats24h: vi.fn().mockReturnValue(null),
  packetCache: new Map(),
  getForeignLoraDetectionsList: vi.fn().mockReturnValue([]),
};

const positionHistoryStoreState = {
  history: new Map<number, { t: number; lat: number; lon: number }[]>(),
};

vi.mock('../stores/coordFormatStore', () => ({
  useCoordFormatStore: (selector: (s: { coordinateFormat: 'decimal' | 'mgrs' }) => unknown) =>
    selector({ coordinateFormat: 'decimal' }),
}));

vi.mock('../stores/diagnosticsStore', () => ({
  useDiagnosticsStore: (selector: (s: typeof diagnosticsStoreState) => unknown) =>
    selector(diagnosticsStoreState),
}));

vi.mock('../stores/positionHistoryStore', () => ({
  usePositionHistoryStore: (selector: (s: typeof positionHistoryStoreState) => unknown) =>
    selector(positionHistoryStoreState),
}));

describe('NodeInfoBody', () => {
  it('has no axe violations for a basic node card', async () => {
    const { container } = render(
      <NodeInfoBody node={makeNode({ node_id: 7, long_name: 'Alpha' })} protocol="meshcore" />,
    );
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('has no axe violations when RF diagnostics include an error finding', async () => {
    const self = makeNode({
      node_id: 7,
      long_name: 'Alpha',
      channel_utilization: 0.1,
      meshcore_local_stats: {
        batteryMilliVolts: 0,
        uptimeSecs: 0,
        queueLen: 251,
        noiseFloor: -110,
        lastRssi: 0,
        lastSnr: 0,
        txAirSecs: 0,
        rxAirSecs: 0,
        recv: 0,
        sent: 0,
        nSentFlood: 0,
        nSentDirect: 0,
        nRecvFlood: 0,
        nRecvDirect: 0,
      },
    });
    const { container } = render(<NodeInfoBody node={self} homeNode={self} protocol="meshcore" />);
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('renders localized diagnostic remedy and anomaly description text', () => {
    diagnosticsStoreState.diagnosticRows = [
      {
        kind: 'routing',
        id: 'routing:9',
        nodeId: 9,
        type: 'route_flapping',
        severity: 'warning',
        description: 'RAW fallback description',
        detectedAt: Date.now(),
        descriptionI18n: {
          key: 'diagnosticsPanel.routingDesc.routeFlapping',
          params: { changes: 3 },
        },
      },
    ];
    try {
      render(
        <NodeInfoBody
          node={makeNode({
            node_id: 9,
            long_name: 'Flapper',
            hops_away: 0,
            latitude: 40.5,
            longitude: -105,
          })}
          homeNode={makeNode({ node_id: 1, latitude: 40, longitude: -105 })}
          protocol="meshtastic"
        />,
      );
      expect(
        screen.getByText('Hop count changed 3 times in the last 10 minutes — unstable route'),
      ).toBeInTheDocument();
      expect(screen.queryByText('RAW fallback description')).not.toBeInTheDocument();
      expect(
        screen.getByText("MQTT Detected: Toggle 'Ignore MQTT' for this ID"),
      ).toBeInTheDocument();
      expect(screen.getByText('Software')).toBeInTheDocument();
    } finally {
      diagnosticsStoreState.diagnosticRows = [];
    }
  });

  it('shows last tracked position when live position is missing', () => {
    positionHistoryStoreState.history = new Map([
      [
        42,
        [
          { t: 1_000, lat: 40.12345, lon: -105.12345 },
          { t: 2_000, lat: 40.54321, lon: -105.54321 },
        ],
      ],
    ]);

    const node: MeshNode = {
      node_id: 42,
      long_name: 'Tracked Node',
      short_name: 'TRKD',
      hw_model: 'T-Echo',
      snr: 0,
      battery: 0,
      last_heard: Math.floor(Date.now() / 1000),
      latitude: null,
      longitude: null,
    };

    render(<NodeInfoBody node={node} protocol="meshtastic" />);

    expect(screen.getByText('Last Tracked Position')).toBeInTheDocument();
    expect(screen.getByText('40.54321, -105.54321')).toBeInTheDocument();
  });

  it('shows show-on-map for tracked-only position', () => {
    positionHistoryStoreState.history = new Map([[42, [{ t: 1_000, lat: 40.1, lon: -105.1 }]]]);
    const onShowOnMap = vi.fn();
    const node: MeshNode = {
      node_id: 42,
      long_name: 'Tracked',
      short_name: 'TRK',
      hw_model: 'T-Echo',
      snr: 0,
      battery: 0,
      last_heard: Math.floor(Date.now() / 1000),
      latitude: null,
      longitude: null,
    };
    render(<NodeInfoBody node={node} protocol="meshtastic" onShowOnMap={onShowOnMap} />);
    screen.getByRole('button', { name: 'Show on map' }).click();
    expect(onShowOnMap).toHaveBeenCalledWith(42, 40.1, -105.1);
  });

  it('shows hybrid source badge for self node when RF and MQTT are connected', () => {
    const selfNode = makeNode({ node_id: 1, long_name: 'Me' });
    render(
      <NodeInfoBody
        node={selfNode}
        homeNode={selfNode}
        protocol="meshtastic"
        mqttConnected
        radioConnected
      />,
    );
    expect(screen.getByText('Source')).toBeInTheDocument();
    expect(screen.getByLabelText('Connected via RF and MQTT')).toBeInTheDocument();
  });

  it('shows SNR for meshcore multi-hop contacts', () => {
    const node = makeNode({
      node_id: 0xabcd,
      long_name: 'Remote Peer',
      hw_model: 'Chat',
      snr: 4.2,
      hops_away: 2,
    });
    render(<NodeInfoBody node={node} protocol="meshcore" />);
    expect(screen.getByText('SNR')).toBeInTheDocument();
    expect(screen.getByText('4.2 dB')).toBeInTheDocument();
  });

  it('MeshCom detail shows OTA fields and omits Role / Type / empty Hardware', () => {
    const node = makeNode({
      node_id: 0x1111,
      long_name: 'OE1ABC-1',
      short_name: 'OE1A',
      hw_model: 'HELTEC-V3',
      snr: 5.5,
      rssi: -91,
      hops_away: 0,
      battery: 72,
      voltage: 3.95,
      altitude: 512,
      firmware_version: '4.35p',
      latitude: 48.2,
      longitude: 16.3,
    });
    render(<NodeInfoBody node={node} protocol="meshcom" />);

    expect(screen.getByText('Callsign')).toBeInTheDocument();
    expect(screen.getByText('OE1ABC-1')).toBeInTheDocument();
    expect(screen.getByText('Hardware')).toBeInTheDocument();
    expect(screen.getByText(/HELTEC-V3/)).toBeInTheDocument();
    expect(screen.getByText('Firmware')).toBeInTheDocument();
    expect(screen.getByText('4.35p')).toBeInTheDocument();
    expect(screen.getByText('RSSI')).toBeInTheDocument();
    expect(screen.getByText('-91 dBm')).toBeInTheDocument();
    expect(screen.getByText('Altitude')).toBeInTheDocument();
    expect(screen.getByText('512 m')).toBeInTheDocument();
    expect(screen.getByText(/3\.95 V/)).toBeInTheDocument();

    expect(screen.queryByText('Role')).not.toBeInTheDocument();
    expect(screen.queryByText('Type')).not.toBeInTheDocument();
    expect(screen.queryByText('Short Name')).not.toBeInTheDocument();
    expect(screen.queryByText('Source')).not.toBeInTheDocument();
    expect(screen.queryByText('RF Diagnostics')).not.toBeInTheDocument();
  });

  it('hides RF Diagnostics when protocol hasRfStats is false', () => {
    const self = makeNode({
      node_id: 7,
      long_name: '!abcdef12',
      channel_utilization: 0.1,
    });
    render(<NodeInfoBody node={self} homeNode={self} protocol="reticulum" />);
    expect(screen.queryByText('RF Diagnostics')).not.toBeInTheDocument();
    expect(screen.queryByText('All RF diagnostics OK')).not.toBeInTheDocument();
  });

  it('MeshCom hides RF finding cards without LocalStats/CU even when hasRfStats is on', () => {
    const self = makeNode({
      node_id: 7,
      long_name: 'OE1SELF-1',
      channel_utilization: 0.1,
      snr: 8,
      rssi: -90,
    });
    render(<NodeInfoBody node={self} homeNode={self} protocol="meshcom" />);
    expect(screen.queryByText('RF Diagnostics')).not.toBeInTheDocument();
    expect(screen.queryByText('All RF diagnostics OK')).not.toBeInTheDocument();
  });

  it('MeshCom detail omits Hardware when hw_model is empty', () => {
    const node = makeNode({
      node_id: 0x2222,
      long_name: 'OE9XYZ-7',
      hw_model: '',
      hops_away: 1,
    });
    render(<NodeInfoBody node={node} protocol="meshcom" />);
    expect(screen.getByText('Callsign')).toBeInTheDocument();
    expect(screen.queryByText('Hardware')).not.toBeInTheDocument();
    expect(screen.queryByText('Role')).not.toBeInTheDocument();
    expect(screen.queryByText('Type')).not.toBeInTheDocument();
  });

  it('renders the environment section when only PM10 is present', () => {
    const node = makeNode({
      node_id: 11,
      long_name: 'Dusty',
      env_pm10: 12,
    });
    render(<NodeInfoBody node={node} protocol="meshtastic" />);
    expect(screen.getByText('PM1.0')).toBeInTheDocument();
    expect(screen.getByText('12 µg/m³')).toBeInTheDocument();
  });

  it.each(['meshtastic', 'meshcore', 'reticulum'] as const)(
    'copies the traceroute path as one line (%s)',
    async (protocol) => {
      const writeText = vi.mocked(window.electronAPI.clipboard.writeText);
      writeText.mockReset();
      writeText.mockResolvedValue(undefined);
      const user = userEvent.setup();
      const { container } = render(
        <NodeInfoBody
          node={makeNode({ node_id: 12, long_name: 'Trailhead' })}
          protocol={protocol}
          traceRouteHops={['Base', 'Ridge Relay', 'Trailhead']}
        />,
      );
      await user.click(screen.getByRole('button', { name: 'Copy route' }));
      const arrow = String.fromCodePoint(0x2192);
      expect(writeText).toHaveBeenCalledExactlyOnceWith(
        `Base ${arrow} Ridge Relay ${arrow} Trailhead`,
      );
      expect(await screen.findByRole('status')).toHaveTextContent('Copied');
      hydrateAxeThemeColors(container);
      expect(await axe(container)).toHaveNoViolations();
    },
  );

  it('shows no Copy route button before a traceroute has run', () => {
    render(
      <NodeInfoBody
        node={makeNode({ node_id: 12, long_name: 'Trailhead' })}
        protocol="meshtastic"
      />,
    );
    expect(screen.queryByRole('button', { name: 'Copy route' })).not.toBeInTheDocument();
  });
});
