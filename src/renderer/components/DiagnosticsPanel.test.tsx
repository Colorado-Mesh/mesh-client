import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { formatMeshtasticNodeId } from '@/shared/nodeNameUtils';

import { hydrateAxeThemeColors } from '../lib/a11yTestHelpers';
import { setMeshtasticConnectedMyNodeNum } from '../lib/meshtasticConnectedNodeRef';
import {
  MESHCOM_CAPABILITIES,
  MESHCORE_CAPABILITIES,
  MESHTASTIC_CAPABILITIES,
  RETICULUM_CAPABILITIES,
} from '../lib/radio/BaseRadioProvider';
import type { DiagnosticRow, MeshNode, RoutingDiagnosticRow } from '../lib/types';
import { useBlockStore } from '../stores/blockStore';
import type { ForeignLoraDetection } from '../stores/diagnosticsStore';
import DiagnosticsPanel from './DiagnosticsPanel';

vi.mock('../lib/downloadBlob', () => ({
  downloadBlob: vi.fn(),
}));

import { downloadBlob } from '../lib/downloadBlob';

const diagnosticsStoreState: {
  diagnosticRows: DiagnosticRow[];
  packetStats: Map<number, unknown>;
  packetCache: Map<number, unknown>;
  getCuStats24h: () => null;
  foreignLoraDetections: Map<number, Map<string, ForeignLoraDetection>>;
} = {
  diagnosticRows: [],
  packetStats: new Map(),
  packetCache: new Map(),
  getCuStats24h: () => null,
  foreignLoraDetections: new Map(),
};

vi.mock('../stores/diagnosticsStore', async (importOriginal) => {
  // eslint-disable-next-line @typescript-eslint/consistent-type-imports
  const actual = await importOriginal<typeof import('../stores/diagnosticsStore')>();
  return {
    ...actual,
    useDiagnosticsStore: (selector: (s: unknown) => unknown) => {
      const store = {
        diagnosticRows: diagnosticsStoreState.diagnosticRows,
        diagnosticRowsRestoredAt: null,
        clearDiagnosticRowsSnapshot: vi.fn(),
        packetStats: diagnosticsStoreState.packetStats,
        packetCache: diagnosticsStoreState.packetCache,
        getCuStats24h: diagnosticsStoreState.getCuStats24h,
        anomalyHalosEnabled: false,
        congestionHalosEnabled: false,
        autoTracerouteEnabledMeshtastic: false,
        autoTracerouteEnabledMeshcore: false,
        setAutoTracerouteEnabled: vi.fn(),
        envMode: 'standard',
        ignoreMqttEnabled: false,
        mqttIgnoredNodes: new Set<number>(),
        setAnomalyHalosEnabled: vi.fn(),
        setCongestionHalosEnabled: vi.fn(),
        setEnvMode: vi.fn(),
        setIgnoreMqttEnabled: vi.fn(),
        setNodeMqttIgnored: vi.fn(),
        runReanalysis: vi.fn(),
        diagnosticRowsMaxAgeHours: 24,
        setDiagnosticRowsMaxAgeHours: vi.fn(),
        distanceOffsetKm: 0,
        setDistanceOffsetKm: vi.fn(),
        foreignLoraDetections: diagnosticsStoreState.foreignLoraDetections,
        cuHistory: new Map(),
      };
      return selector(store);
    },
  };
});

function minimalNode(nodeId: number): MeshNode {
  return {
    node_id: nodeId,
    long_name: 'Test Node',
    short_name: 'TN',
    hw_model: '',
    snr: 0,
    battery: 0,
    last_heard: Date.now(),
    latitude: null,
    longitude: null,
  };
}

describe('DiagnosticsPanel accessibility', () => {
  it('has no axe violations with empty data', async () => {
    diagnosticsStoreState.diagnosticRows = [];
    diagnosticsStoreState.packetStats = new Map();
    const { container } = render(
      <DiagnosticsPanel
        nodes={new Map()}
        myNodeNum={0}
        onTraceRoute={vi.fn().mockResolvedValue(undefined)}
        isConnected={false}
        traceRouteResults={new Map()}
        getFullNodeLabel={vi.fn().mockReturnValue('Unknown')}
        protocol="meshtastic"
      />,
    );
    hydrateAxeThemeColors(container);
    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });

  it('links Docs to the diagnostics page on the docs site', () => {
    diagnosticsStoreState.diagnosticRows = [];
    diagnosticsStoreState.packetStats = new Map();
    render(
      <DiagnosticsPanel
        nodes={new Map()}
        myNodeNum={0}
        onTraceRoute={vi.fn().mockResolvedValue(undefined)}
        isConnected={false}
        traceRouteResults={new Map()}
        getFullNodeLabel={vi.fn().mockReturnValue('Unknown')}
        protocol="meshtastic"
      />,
    );
    expect(screen.getByRole('link', { name: 'Docs ↗' })).toHaveAttribute(
      'href',
      'https://colorado-mesh.github.io/mesh-client/diagnostics/',
    );
  });

  it('renders distance offset input with default 0', () => {
    diagnosticsStoreState.diagnosticRows = [];
    render(
      <DiagnosticsPanel
        nodes={new Map()}
        myNodeNum={0}
        onTraceRoute={vi.fn().mockResolvedValue(undefined)}
        isConnected={false}
        traceRouteResults={new Map()}
        getFullNodeLabel={vi.fn().mockReturnValue('Unknown')}
        protocol="meshtastic"
      />,
    );
    const input = screen.getByLabelText(/distance offset/i);
    expect(input).toBeInTheDocument();
    expect(input).toHaveValue(0);
  });

  it('hides the auto-traceroute toggle for protocols without trace-route support', () => {
    diagnosticsStoreState.diagnosticRows = [];
    const { rerender } = render(
      <DiagnosticsPanel
        nodes={new Map()}
        myNodeNum={0}
        onTraceRoute={vi.fn().mockResolvedValue(undefined)}
        isConnected={false}
        traceRouteResults={new Map()}
        getFullNodeLabel={vi.fn().mockReturnValue('Unknown')}
        protocol="meshcom"
        capabilities={MESHCOM_CAPABILITIES}
      />,
    );
    expect(screen.queryByLabelText('Auto-traceroute')).toBeNull();

    rerender(
      <DiagnosticsPanel
        nodes={new Map()}
        myNodeNum={0}
        onTraceRoute={vi.fn().mockResolvedValue(undefined)}
        isConnected={false}
        traceRouteResults={new Map()}
        getFullNodeLabel={vi.fn().mockReturnValue('Unknown')}
        protocol="meshtastic"
        capabilities={MESHTASTIC_CAPABILITIES}
      />,
    );
    expect(screen.getByLabelText('Auto-traceroute')).toBeInTheDocument();
  });
});

describe('DiagnosticsPanel location prompt', () => {
  function renderWithPosition(
    ourPosition: { lat: number; lon: number; source: 'ip' | 'device' } | null,
    capabilities = MESHTASTIC_CAPABILITIES,
  ) {
    diagnosticsStoreState.diagnosticRows = [];
    return render(
      <DiagnosticsPanel
        nodes={new Map()}
        myNodeNum={0}
        onTraceRoute={vi.fn().mockResolvedValue(undefined)}
        isConnected={false}
        traceRouteResults={new Map()}
        getFullNodeLabel={vi.fn().mockReturnValue('Unknown')}
        protocol={capabilities.protocol}
        capabilities={capabilities}
        ourPosition={ourPosition}
      />,
    );
  }

  it('shows the set-location card instead of the IP banner for an IP fix', () => {
    renderWithPosition({ lat: 39.7, lon: -104.9, source: 'ip' });
    expect(
      screen.getByRole('heading', { name: 'Your location is approximate' }),
    ).toBeInTheDocument();
    expect(screen.getByText(/Distance checks .* are paused/)).toBeInTheDocument();
  });

  it('prompts when there is no position at all', () => {
    renderWithPosition(null);
    expect(screen.getByRole('heading', { name: 'Set your location' })).toBeInTheDocument();
  });

  it('hides the card when the radio reports GPS', () => {
    renderWithPosition({ lat: 39.7, lon: -104.9, source: 'device' });
    expect(screen.queryByText(/Distance checks .* are paused/)).toBeNull();
  });

  it('hides the card on Reticulum (no LoRa distance diagnostics)', () => {
    renderWithPosition(null, RETICULUM_CAPABILITIES);
    expect(screen.queryByText(/Distance checks .* are paused/)).toBeNull();
  });
});

describe('DiagnosticsPanel noisy node block', () => {
  it('blocks and unblocks a MeshCore noisy node from the action cell', async () => {
    useBlockStore.setState({ byProtocol: {} });
    const blockContact = vi.mocked(window.electronAPI.db.blockContact);
    blockContact.mockClear().mockResolvedValue({ changes: 1 });
    const row: RoutingDiagnosticRow = {
      kind: 'routing',
      id: 'routing:7',
      nodeId: 7,
      type: 'noisy_node',
      severity: 'warning',
      description: 'Sending 40/hr on FloodRequest — excessive traffic',
      detectedAt: 1,
    };
    diagnosticsStoreState.diagnosticRows = [row];
    diagnosticsStoreState.packetStats = new Map();
    render(
      <DiagnosticsPanel
        nodes={new Map([[7, minimalNode(7)]])}
        myNodeNum={1}
        onTraceRoute={vi.fn().mockResolvedValue(undefined)}
        isConnected={false}
        traceRouteResults={new Map()}
        getFullNodeLabel={vi.fn().mockReturnValue('Unknown')}
        protocol="meshcore"
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /^Block:/ }));
    await waitFor(() => {
      expect(blockContact).toHaveBeenCalledWith('meshcore', 'lora-blocklist', '7');
      expect(screen.getByRole('button', { name: /^Unblock:/ })).toBeInTheDocument();
    });
  });
});

describe('DiagnosticsPanel export', () => {
  it('exports visible rows as mesh-client-diagnostics JSON', async () => {
    const row: RoutingDiagnosticRow = {
      kind: 'routing',
      id: 'routing:4660',
      nodeId: 0x1234,
      type: 'hop_goblin',
      severity: 'warning',
      description: 'Test anomaly',
      detectedAt: 1,
    };
    diagnosticsStoreState.diagnosticRows = [row];
    diagnosticsStoreState.packetStats = new Map();
    vi.mocked(downloadBlob).mockClear();
    render(
      <DiagnosticsPanel
        nodes={new Map([[0x1234, minimalNode(0x1234)]])}
        myNodeNum={0}
        onTraceRoute={vi.fn().mockResolvedValue(undefined)}
        isConnected={false}
        traceRouteResults={new Map()}
        getFullNodeLabel={vi.fn().mockReturnValue('Unknown')}
        protocol="meshtastic"
      />,
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Export visible diagnostics rows as JSON' }),
    );
    expect(downloadBlob).toHaveBeenCalledTimes(1);
    const [blob, name] = vi.mocked(downloadBlob).mock.calls[0];
    expect(name).toMatch(/^mesh-diagnostics-meshtastic-.*\.json$/);
    const parsed = JSON.parse(await blob.text()) as { format: string; rowCount: number };
    expect(parsed.format).toBe('mesh-client-diagnostics');
    expect(parsed.rowCount).toBe(1);
  });

  it('disables export when there are no rows', () => {
    diagnosticsStoreState.diagnosticRows = [];
    render(
      <DiagnosticsPanel
        nodes={new Map()}
        myNodeNum={0}
        onTraceRoute={vi.fn().mockResolvedValue(undefined)}
        isConnected={false}
        traceRouteResults={new Map()}
        getFullNodeLabel={vi.fn().mockReturnValue('Unknown')}
        protocol="meshtastic"
      />,
    );
    expect(
      screen.getByRole('button', { name: 'Export visible diagnostics rows as JSON' }),
    ).toBeDisabled();
  });
});

describe('DiagnosticsPanel node click', () => {
  it('calls onNodeClick when anomaly row is clicked', () => {
    const nodeId = 0x1234;
    const node = minimalNode(nodeId);
    const row: RoutingDiagnosticRow = {
      kind: 'routing',
      id: `routing:${nodeId}`,
      nodeId,
      type: 'hop_goblin',
      severity: 'warning',
      description: 'Test anomaly',
      detectedAt: Date.now(),
    };
    diagnosticsStoreState.diagnosticRows = [row];
    diagnosticsStoreState.packetStats = new Map();

    const onNodeClick = vi.fn();
    const nodes = new Map<number, MeshNode>([[nodeId, node]]);

    render(
      <DiagnosticsPanel
        nodes={nodes}
        myNodeNum={0}
        onTraceRoute={vi.fn().mockResolvedValue(undefined)}
        isConnected={false}
        traceRouteResults={new Map()}
        getFullNodeLabel={vi.fn().mockReturnValue('Unknown')}
        onNodeClick={onNodeClick}
        protocol="meshtastic"
      />,
    );

    expect(screen.getByText('Test Node')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Test Node'));
    expect(onNodeClick).toHaveBeenCalledTimes(1);
    expect(onNodeClick).toHaveBeenCalledWith(node);
  });

  it('does not call onNodeClick when action column is clicked', () => {
    const nodeId = 0x5678;
    const node = minimalNode(nodeId);
    const row: RoutingDiagnosticRow = {
      kind: 'routing',
      id: `routing:${nodeId}`,
      nodeId,
      type: 'hop_goblin',
      severity: 'warning',
      description: 'Test',
      detectedAt: Date.now(),
    };
    diagnosticsStoreState.diagnosticRows = [row];
    diagnosticsStoreState.packetStats = new Map();

    const onNodeClick = vi.fn();
    const nodes = new Map<number, MeshNode>([[nodeId, node]]);

    render(
      <DiagnosticsPanel
        nodes={nodes}
        myNodeNum={0}
        onTraceRoute={vi.fn().mockResolvedValue(undefined)}
        isConnected={true}
        traceRouteResults={new Map()}
        getFullNodeLabel={vi.fn().mockReturnValue('Unknown')}
        onNodeClick={onNodeClick}
        protocol="meshtastic"
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /ignore mqtt/i }));
    expect(onNodeClick).not.toHaveBeenCalled();
  });

  it('falls back to hex id and is not clickable when node is missing', () => {
    const nodeId = 0x9abc;
    const row: RoutingDiagnosticRow = {
      kind: 'routing',
      id: `routing:${nodeId}`,
      nodeId,
      type: 'hop_goblin',
      severity: 'warning',
      description: 'Orphaned row',
      detectedAt: Date.now(),
    };
    diagnosticsStoreState.diagnosticRows = [row];
    diagnosticsStoreState.packetStats = new Map();

    const onNodeClick = vi.fn();

    render(
      <DiagnosticsPanel
        nodes={new Map()}
        myNodeNum={0}
        onTraceRoute={vi.fn().mockResolvedValue(undefined)}
        isConnected={false}
        traceRouteResults={new Map()}
        getFullNodeLabel={vi.fn().mockReturnValue('Unknown')}
        onNodeClick={onNodeClick}
        protocol="meshtastic"
      />,
    );

    const fallbackLabel = formatMeshtasticNodeId(nodeId);
    fireEvent.click(screen.getAllByText(fallbackLabel)[0]);
    expect(onNodeClick).not.toHaveBeenCalled();
  });
});

describe('DiagnosticsPanel cross-protocol RF', () => {
  it('shows MeshCore heard-by-Meshtastic section with foreign node names', () => {
    const myId = 0xface;
    const foreignId = 0xabc12345;
    diagnosticsStoreState.diagnosticRows = [];
    diagnosticsStoreState.packetStats = new Map();
    setMeshtasticConnectedMyNodeNum(myId);
    diagnosticsStoreState.foreignLoraDetections = new Map([
      [
        myId,
        new Map([
          [
            `meshcore:${foreignId}`,
            {
              detectedAt: Date.now(),
              packetClass: 'meshcore',
              proximity: 'nearby',
              count: 3,
              lastSenderId: foreignId,
              longName: 'Nearby MeshCore',
              rssi: -48,
              snr: 11,
              source: 'meshtastic-rf',
            },
          ],
        ]),
      ],
    ]);
    const homeNode = minimalNode(myId);
    homeNode.long_name = 'My Meshtastic';
    const foreignNode = minimalNode(foreignId);
    foreignNode.long_name = 'Nearby MeshCore';
    const nodes = new Map<number, MeshNode>([
      [myId, homeNode],
      [foreignId, foreignNode],
    ]);

    render(
      <DiagnosticsPanel
        nodes={nodes}
        meshcoreNodes={nodes}
        myNodeNum={myId}
        meshtasticListenerNodeId={myId}
        onTraceRoute={vi.fn().mockResolvedValue(undefined)}
        isConnected={true}
        traceRouteResults={new Map()}
        getFullNodeLabel={vi.fn().mockReturnValue('Home')}
        protocol="meshtastic"
      />,
    );

    expect(
      screen.getByRole('heading', { name: /meshcore nodes heard by your meshtastic radio/i }),
    ).toBeInTheDocument();
    expect(screen.getByText('Nearby MeshCore')).toBeInTheDocument();
    expect(screen.queryByText('My Meshtastic')).not.toBeInTheDocument();
    setMeshtasticConnectedMyNodeNum(0);
  });

  it('shows own meshcore node when overheard on meshtastic frequency', () => {
    const myMtId = 0xface;
    const myMcId = 0xabc12345;
    setMeshtasticConnectedMyNodeNum(myMtId);
    diagnosticsStoreState.foreignLoraDetections = new Map([
      [
        myMtId,
        new Map([
          [
            `meshcore:${myMcId}`,
            {
              detectedAt: Date.now(),
              packetClass: 'meshcore',
              proximity: 'very-close',
              count: 2,
              lastSenderId: myMcId,
              longName: 'My MeshCore Radio',
              rssi: -48,
              snr: 12,
              source: 'meshcore-radio-rf',
            },
          ],
        ]),
      ],
    ]);
    const homeNode = minimalNode(myMtId);
    const selfMc = minimalNode(myMcId);
    selfMc.long_name = 'My MeshCore Radio';
    render(
      <DiagnosticsPanel
        nodes={new Map([[myMtId, homeNode]])}
        meshcoreNodes={new Map([[myMcId, selfMc]])}
        myNodeNum={myMtId}
        meshtasticListenerNodeId={myMtId}
        onTraceRoute={vi.fn().mockResolvedValue(undefined)}
        isConnected={true}
        traceRouteResults={new Map()}
        getFullNodeLabel={vi.fn().mockReturnValue('Home')}
        protocol="meshtastic"
      />,
    );
    expect(screen.getByText('My MeshCore Radio')).toBeInTheDocument();
    setMeshtasticConnectedMyNodeNum(0);
  });

  it('shows meshcore overhear without meshcore contacts when longName is stored', () => {
    const myId = 0xface;
    const foreignId = 0xabc12345;
    setMeshtasticConnectedMyNodeNum(myId);
    diagnosticsStoreState.foreignLoraDetections = new Map([
      [
        myId,
        new Map([
          [
            `meshcore:${foreignId}`,
            {
              detectedAt: Date.now(),
              packetClass: 'meshcore',
              proximity: 'nearby',
              count: 1,
              lastSenderId: foreignId,
              longName: 'RF Overheard Repeater',
              rssi: -52,
              snr: 10,
              source: 'meshtastic-rf',
            },
          ],
        ]),
      ],
    ]);
    const homeNode = minimalNode(myId);
    render(
      <DiagnosticsPanel
        nodes={new Map([[myId, homeNode]])}
        meshcoreNodes={new Map()}
        myNodeNum={myId}
        meshtasticListenerNodeId={myId}
        onTraceRoute={vi.fn().mockResolvedValue(undefined)}
        isConnected={true}
        traceRouteResults={new Map()}
        getFullNodeLabel={vi.fn().mockReturnValue('Home')}
        protocol="meshtastic"
      />,
    );
    expect(screen.getByText('RF Overheard Repeater')).toBeInTheDocument();
    setMeshtasticConnectedMyNodeNum(0);
  });

  it('shows other foreign LoRa section for meshtastic and unknown-lora classes', () => {
    const myId = 0xface;
    diagnosticsStoreState.foreignLoraDetections = new Map([
      [
        myId,
        new Map([
          [
            'meshtastic:0x111',
            {
              detectedAt: Date.now(),
              packetClass: 'meshtastic',
              proximity: 'distant',
              count: 2,
              lastSenderId: 0x111,
              source: 'meshtastic-rf',
            },
          ],
          [
            'unknown-lora',
            {
              detectedAt: Date.now(),
              packetClass: 'unknown-lora',
              proximity: 'nearby',
              count: 1,
              rssi: -90,
              snr: 4,
              source: 'meshtastic-rf',
            },
          ],
        ]),
      ],
    ]);

    render(
      <DiagnosticsPanel
        nodes={new Map()}
        myNodeNum={myId}
        meshtasticListenerNodeId={myId}
        onTraceRoute={vi.fn().mockResolvedValue(undefined)}
        isConnected={true}
        traceRouteResults={new Map()}
        getFullNodeLabel={vi.fn().mockReturnValue('Home')}
        protocol="meshtastic"
      />,
    );

    expect(
      screen.getByRole('heading', {
        name: /other foreign lora overheard \(2\)/i,
      }),
    ).toBeInTheDocument();
    expect(screen.getByText('Meshtastic Traffic')).toBeInTheDocument();
    expect(screen.getByText('Unknown LoRa Signal')).toBeInTheDocument();
  });

  it('hides foreign LoRa sections when there is no matching traffic', () => {
    const myId = 0xface;
    diagnosticsStoreState.foreignLoraDetections = new Map();

    render(
      <DiagnosticsPanel
        nodes={new Map()}
        myNodeNum={myId}
        meshtasticListenerNodeId={myId}
        onTraceRoute={vi.fn().mockResolvedValue(undefined)}
        isConnected={true}
        traceRouteResults={new Map()}
        getFullNodeLabel={vi.fn().mockReturnValue('Home')}
        protocol="meshtastic"
      />,
    );

    expect(
      screen.queryByRole('heading', { name: /meshcore nodes heard by your meshtastic radio/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: /other foreign lora overheard/i }),
    ).not.toBeInTheDocument();
  });

  it('does not show Meshtastic-keyed MeshCore-heard rows on the MeshCore tab', () => {
    const myId = 0xface;
    const foreignId = 0xabc12345;
    diagnosticsStoreState.foreignLoraDetections = new Map([
      [
        myId,
        new Map([
          [
            `meshcore:${foreignId}`,
            {
              detectedAt: Date.now(),
              packetClass: 'meshcore',
              proximity: 'nearby',
              count: 1,
              lastSenderId: foreignId,
              longName: 'Nearby MeshCore',
              source: 'meshtastic-rf',
            },
          ],
        ]),
      ],
    ]);

    render(
      <DiagnosticsPanel
        nodes={new Map()}
        myNodeNum={0xbeef}
        meshtasticListenerNodeId={myId}
        onTraceRoute={vi.fn().mockResolvedValue(undefined)}
        isConnected={true}
        traceRouteResults={new Map()}
        getFullNodeLabel={vi.fn().mockReturnValue('Home')}
        protocol="meshcore"
      />,
    );

    expect(
      screen.queryByRole('heading', { name: /meshcore nodes heard by your meshtastic radio/i }),
    ).not.toBeInTheDocument();
  });

  it('shows other foreign LoRa on the MeshCore tab keyed by MeshCore self id', () => {
    const myMcId = 0xbeef;
    diagnosticsStoreState.foreignLoraDetections = new Map([
      [
        myMcId,
        new Map([
          [
            'meshtastic:0x111',
            {
              detectedAt: Date.now(),
              packetClass: 'meshtastic',
              proximity: 'nearby',
              count: 3,
              lastSenderId: 0x111,
              source: 'meshcore-radio-rf',
            },
          ],
        ]),
      ],
    ]);

    render(
      <DiagnosticsPanel
        nodes={new Map()}
        myNodeNum={myMcId}
        meshtasticListenerNodeId={0xface}
        onTraceRoute={vi.fn().mockResolvedValue(undefined)}
        isConnected={true}
        traceRouteResults={new Map()}
        getFullNodeLabel={vi.fn().mockReturnValue('Home')}
        protocol="meshcore"
      />,
    );

    expect(
      screen.getByRole('heading', { name: /other foreign lora overheard \(1\)/i }),
    ).toBeInTheDocument();
    expect(screen.getByText('Meshtastic Traffic')).toBeInTheDocument();
  });

  it('shows MeshCore repeater-conflict RF rows on the Meshtastic diagnostics tab', () => {
    const myId = 0xface;
    diagnosticsStoreState.foreignLoraDetections = new Map();
    diagnosticsStoreState.diagnosticRows = [
      {
        kind: 'rf',
        id: 'rf:face:Potential MeshCore Repeater Conflict',
        nodeId: myId,
        condition: 'Potential MeshCore Repeater Conflict',
        cause:
          'High MeshCore packet rate detected (>5/min). A nearby MeshCore repeater may be causing packet collisions.',
        severity: 'warning',
        detectedAt: Date.now(),
      },
    ];

    render(
      <DiagnosticsPanel
        nodes={new Map([[myId, minimalNode(myId)]])}
        myNodeNum={myId}
        meshtasticListenerNodeId={myId}
        onTraceRoute={vi.fn().mockResolvedValue(undefined)}
        isConnected
        traceRouteResults={new Map()}
        getFullNodeLabel={vi.fn().mockReturnValue('Home')}
        protocol="meshtastic"
        capabilities={MESHTASTIC_CAPABILITIES}
      />,
    );

    expect(
      screen.getByRole('heading', { name: /other on-frequency \/ cross-stack traffic \(1\)/i }),
    ).toBeInTheDocument();
    expect(screen.getAllByText(/Potential MeshCore Repeater Conflict/).length).toBeGreaterThan(0);
  });

  it('matches MeshCore repeater conflicts to the active foreign-LoRa listener', () => {
    const myMcId = 0xbeef;
    diagnosticsStoreState.foreignLoraDetections = new Map([
      [
        myMcId,
        new Map([
          [
            'meshcore:nearby',
            {
              detectedAt: Date.now(),
              packetClass: 'meshcore',
              proximity: 'nearby',
              count: 1,
              lastSenderId: 0x111,
              source: 'meshcore-radio-rf',
            },
          ],
        ]),
      ],
    ]);
    diagnosticsStoreState.diagnosticRows = [
      {
        kind: 'rf',
        id: 'rf:meshcore-conflict',
        nodeId: myMcId,
        condition: 'Potential MeshCore Repeater Conflict',
        cause: 'Nearby repeater conflict',
        severity: 'warning',
        detectedAt: Date.now(),
      },
    ];

    render(
      <DiagnosticsPanel
        nodes={new Map()}
        myNodeNum={myMcId}
        meshtasticListenerNodeId={0xface}
        onTraceRoute={vi.fn().mockResolvedValue(undefined)}
        isConnected
        traceRouteResults={new Map()}
        getFullNodeLabel={vi.fn().mockReturnValue('Home')}
        protocol="meshcore"
        capabilities={MESHCORE_CAPABILITIES}
      />,
    );

    expect(screen.getByText(/nearby repeater may be causing collisions/i)).toBeInTheDocument();
  });
});

describe('DiagnosticsPanel reticulum scope', () => {
  it('does not surface Reticulum interface-down rows on the Meshtastic tab', () => {
    diagnosticsStoreState.diagnosticRows = [
      {
        kind: 'rf',
        id: 'rf:1:reticulum/interface-down/eth0',
        nodeId: 1,
        condition: 'reticulum/interface-down',
        cause: 'Reticulum interface Ethernet is down',
        severity: 'error',
        detectedAt: Date.now(),
      },
    ];

    render(
      <DiagnosticsPanel
        nodes={new Map([[1, minimalNode(1)]])}
        myNodeNum={1}
        meshtasticListenerNodeId={1}
        onTraceRoute={vi.fn().mockResolvedValue(undefined)}
        isConnected
        traceRouteResults={new Map()}
        getFullNodeLabel={vi.fn().mockReturnValue('Home')}
        protocol="meshtastic"
        capabilities={MESHTASTIC_CAPABILITIES}
      />,
    );

    expect(screen.queryByText('Reticulum interface Ethernet is down')).not.toBeInTheDocument();
    expect(screen.getByText(/no diagnostics detected/i)).toBeInTheDocument();
    expect(screen.getByText(/no issues/i)).toBeInTheDocument();
  });

  it('does not surface Meshtastic routing rows on the Reticulum tab', () => {
    diagnosticsStoreState.diagnosticRows = [
      {
        kind: 'routing',
        id: 'routing:99',
        nodeId: 0x12345678,
        type: 'hop_goblin',
        severity: 'error',
        description: 'Ghost hop from Meshtastic',
        detectedAt: Date.now(),
      } satisfies RoutingDiagnosticRow,
    ];

    render(
      <DiagnosticsPanel
        nodes={new Map()}
        myNodeNum={0}
        onTraceRoute={vi.fn().mockResolvedValue(undefined)}
        isConnected={false}
        traceRouteResults={new Map()}
        getFullNodeLabel={vi.fn().mockReturnValue('Unknown')}
        protocol="reticulum"
        capabilities={RETICULUM_CAPABILITIES}
      />,
    );

    expect(screen.queryByText('Ghost hop from Meshtastic')).not.toBeInTheDocument();
    expect(screen.queryByText(/no diagnostics detected/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/^Diagnostics \(/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/network health/i)).not.toBeInTheDocument();
  });

  it('hides LoRa mesh diagnostics when hasHopCount is false', () => {
    diagnosticsStoreState.diagnosticRows = [
      {
        kind: 'routing',
        id: 'routing:1',
        nodeId: 2,
        type: 'hop_goblin',
        severity: 'error',
        description: 'Should stay hidden without hop count',
        detectedAt: Date.now(),
      } satisfies RoutingDiagnosticRow,
    ];

    render(
      <DiagnosticsPanel
        nodes={new Map([[1, minimalNode(1)]])}
        myNodeNum={1}
        onTraceRoute={vi.fn().mockResolvedValue(undefined)}
        isConnected
        traceRouteResults={new Map()}
        getFullNodeLabel={vi.fn().mockReturnValue('Home')}
        protocol="meshtastic"
        capabilities={{ ...MESHTASTIC_CAPABILITIES, hasHopCount: false }}
      />,
    );

    expect(screen.queryByText(/network health/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/^Diagnostics \(/i)).not.toBeInTheDocument();
    expect(screen.queryByText('Should stay hidden without hop count')).not.toBeInTheDocument();
  });

  it('derives LoRa mesh visibility from capabilities.protocol, not the tab prop alone', () => {
    diagnosticsStoreState.diagnosticRows = [
      {
        kind: 'routing',
        id: 'routing:2',
        nodeId: 2,
        type: 'hop_goblin',
        severity: 'error',
        description: 'Mismatched prop must not show LoRa tables',
        detectedAt: Date.now(),
      } satisfies RoutingDiagnosticRow,
    ];

    render(
      <DiagnosticsPanel
        nodes={new Map([[1, minimalNode(1)]])}
        myNodeNum={1}
        onTraceRoute={vi.fn().mockResolvedValue(undefined)}
        isConnected
        traceRouteResults={new Map()}
        getFullNodeLabel={vi.fn().mockReturnValue('Home')}
        protocol="meshtastic"
        capabilities={RETICULUM_CAPABILITIES}
      />,
    );

    expect(screen.queryByText(/network health/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/^Diagnostics \(/i)).not.toBeInTheDocument();
    expect(screen.queryByText('Mismatched prop must not show LoRa tables')).not.toBeInTheDocument();
  });

  it('shows LoRa mesh diagnostics for non-Reticulum capabilities with hop count', () => {
    diagnosticsStoreState.diagnosticRows = [];

    render(
      <DiagnosticsPanel
        nodes={new Map([[1, minimalNode(1)]])}
        myNodeNum={1}
        onTraceRoute={vi.fn().mockResolvedValue(undefined)}
        isConnected
        traceRouteResults={new Map()}
        getFullNodeLabel={vi.fn().mockReturnValue('Home')}
        protocol="meshtastic"
        capabilities={MESHTASTIC_CAPABILITIES}
      />,
    );

    expect(screen.getByText(/network health/i)).toBeInTheDocument();
    expect(screen.getByText(/no diagnostics detected/i)).toBeInTheDocument();
  });

  it('shows Reticulum config diagnostics rows on the Reticulum tab', () => {
    diagnosticsStoreState.diagnosticRows = [
      {
        kind: 'rf',
        id: 'rf:1:reticulum/audit/ghost_interface/tcp-1',
        nodeId: 1,
        condition: 'reticulum/audit/ghost_interface',
        cause: 'Interface "Dublin" enabled in config but not loaded by RNS',
        severity: 'error',
        detectedAt: Date.now(),
        causeI18n: {
          key: 'diagnosticsPanel.reticulum.audit.ghost_interface',
          params: { name: 'Dublin', message: 'ghost' },
        },
        reticulumInterfaceId: 'tcp-1',
        reticulumRepairKind: 'repair_config',
      },
    ];

    render(
      <DiagnosticsPanel
        nodes={new Map()}
        myNodeNum={1}
        onTraceRoute={vi.fn().mockResolvedValue(undefined)}
        isConnected={false}
        traceRouteResults={new Map()}
        getFullNodeLabel={vi.fn().mockReturnValue('Unknown')}
        protocol="reticulum"
        capabilities={RETICULUM_CAPABILITIES}
      />,
    );

    expect(screen.getByText('Reticulum interface config')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Repair config' })).toBeInTheDocument();
  });

  it('does not list Reticulum TX-queue rows in the LoRa mesh Node/Offense table', () => {
    diagnosticsStoreState.diagnosticRows = [
      {
        kind: 'rf',
        id: 'rf:0:reticulum/tx-queue-drops/RNode 41F4',
        nodeId: 0,
        condition: 'reticulum/tx-queue-drops',
        cause: 'Interface "RNode 41F4" dropped 128 outbound packets (TX queue full)',
        severity: 'error',
        detectedAt: Date.now(),
        causeI18n: {
          key: 'diagnosticsPanel.reticulum.runtime.txQueueDropsBle',
          params: { name: 'RNode 41F4', count: '128' },
        },
        reticulumInterfaceId: 'rnode-41f4',
        reticulumRepairKind: 'edit',
      },
    ];

    render(
      <DiagnosticsPanel
        nodes={new Map()}
        myNodeNum={0xabcd}
        onTraceRoute={vi.fn().mockResolvedValue(undefined)}
        isConnected
        traceRouteResults={new Map()}
        getFullNodeLabel={vi.fn().mockReturnValue('Me')}
        protocol="reticulum"
        capabilities={RETICULUM_CAPABILITIES}
      />,
    );

    expect(screen.queryByText('Mesh diagnostics (1)')).not.toBeInTheDocument();
    expect(screen.queryByText('!00000000')).not.toBeInTheDocument();
    expect(screen.queryByText(/^Diagnostics \(/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/no diagnostics detected/i)).not.toBeInTheDocument();
    expect(screen.getAllByText(/RNode 41F4/).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: /edit interface/i })).toBeInTheDocument();
  });
});

describe('DiagnosticsPanel tracing pulse', () => {
  it('pulses a decorative dot, not the tracing label', () => {
    const nodeId = 0x1234;
    const node = minimalNode(nodeId);
    const row: RoutingDiagnosticRow = {
      kind: 'routing',
      id: `routing:${nodeId}`,
      nodeId,
      type: 'hop_goblin',
      severity: 'warning',
      description: 'Test anomaly',
      detectedAt: Date.now(),
    };
    diagnosticsStoreState.diagnosticRows = [row];
    diagnosticsStoreState.packetStats = new Map();

    render(
      <DiagnosticsPanel
        nodes={new Map<number, MeshNode>([[nodeId, node]])}
        myNodeNum={0}
        onTraceRoute={() => new Promise(() => {})}
        isConnected
        traceRouteResults={new Map()}
        getFullNodeLabel={vi.fn().mockReturnValue('Unknown')}
        protocol="meshtastic"
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Trace Route/i }));
    const labels = screen.getAllByText('Tracing…');
    expect(labels.length).toBeGreaterThan(0);
    for (const label of labels) {
      expect(label).not.toHaveClass('animate-pulse');
    }
    expect(
      labels.some((label) => label.previousElementSibling?.classList.contains('animate-pulse')),
    ).toBe(true);
  });
});

describe('DiagnosticsPanel node hex ids', () => {
  const HEX_ID = /^![0-9a-f]{8}$/;

  function impossibleHopRow(nodeId: number): RoutingDiagnosticRow {
    return {
      kind: 'routing',
      id: `routing:${nodeId}`,
      nodeId,
      type: 'impossible_hop',
      severity: 'error',
      description: 'Reported as 0 hops away but 246 miles distant',
      detectedAt: Date.now(),
    };
  }

  it('shows long name without !hex on MeshCore findings and keeps rows clickable', () => {
    const nodeId = 0x192ea6ac;
    const node = { ...minimalNode(nodeId), long_name: 'KR4GTA-ETSU-Repeater', short_name: 'KR' };
    diagnosticsStoreState.diagnosticRows = [impossibleHopRow(nodeId)];
    diagnosticsStoreState.packetStats = new Map();
    diagnosticsStoreState.foreignLoraDetections = new Map();
    const onNodeClick = vi.fn();

    render(
      <DiagnosticsPanel
        nodes={new Map<number, MeshNode>([[nodeId, node]])}
        myNodeNum={1}
        onTraceRoute={vi.fn().mockResolvedValue(undefined)}
        isConnected={false}
        traceRouteResults={new Map()}
        getFullNodeLabel={vi.fn().mockReturnValue('Unknown')}
        onNodeClick={onNodeClick}
        protocol="meshcore"
        capabilities={MESHCORE_CAPABILITIES}
      />,
    );

    expect(screen.getByText('KR4GTA-ETSU-Repeater')).toBeInTheDocument();
    expect(screen.queryByText(formatMeshtasticNodeId(nodeId))).not.toBeInTheDocument();
    expect(screen.queryByText(HEX_ID)).not.toBeInTheDocument();

    fireEvent.click(screen.getByText('KR4GTA-ETSU-Repeater'));
    expect(onNodeClick).toHaveBeenCalledWith(node);
  });

  it('shows Unknown node instead of !hex for an unnamed MeshCore finding', () => {
    const nodeId = 0xd16fe984;
    diagnosticsStoreState.diagnosticRows = [impossibleHopRow(nodeId)];
    diagnosticsStoreState.foreignLoraDetections = new Map();

    render(
      <DiagnosticsPanel
        nodes={new Map()}
        myNodeNum={1}
        onTraceRoute={vi.fn().mockResolvedValue(undefined)}
        isConnected={false}
        traceRouteResults={new Map()}
        getFullNodeLabel={vi.fn().mockReturnValue('Unknown')}
        protocol="meshcore"
        capabilities={MESHCORE_CAPABILITIES}
      />,
    );

    expect(screen.getByText('Unknown node')).toBeInTheDocument();
    expect(screen.queryByText(HEX_ID)).not.toBeInTheDocument();
  });

  it('keeps the Meshtastic !hex sender on MeshCore foreign-traffic rows', () => {
    const myNodeNum = 0x1234;
    const senderId = 0x7d47679f;
    diagnosticsStoreState.diagnosticRows = [
      {
        kind: 'rf',
        id: `rf:${myNodeNum}:Meshtastic Traffic Detected:${senderId}`,
        nodeId: myNodeNum,
        condition: 'Meshtastic Traffic Detected',
        cause: 'Meshtastic node transmitting on this frequency.',
        severity: 'info',
        detectedAt: Date.now(),
        foreignSenderId: senderId,
      },
    ];
    diagnosticsStoreState.foreignLoraDetections = new Map();

    render(
      <DiagnosticsPanel
        nodes={new Map()}
        myNodeNum={myNodeNum}
        onTraceRoute={vi.fn().mockResolvedValue(undefined)}
        isConnected={false}
        traceRouteResults={new Map()}
        getFullNodeLabel={vi.fn().mockReturnValue('Unknown')}
        protocol="meshcore"
        capabilities={MESHCORE_CAPABILITIES}
      />,
    );

    expect(screen.getAllByText(formatMeshtasticNodeId(senderId)).length).toBeGreaterThan(0);
  });

  it('still shows the !hex sub-line on Meshtastic findings', () => {
    const nodeId = 0xc5c1621c;
    const node = { ...minimalNode(nodeId), long_name: 'Aetherbug' };
    diagnosticsStoreState.diagnosticRows = [impossibleHopRow(nodeId)];
    diagnosticsStoreState.foreignLoraDetections = new Map();

    render(
      <DiagnosticsPanel
        nodes={new Map<number, MeshNode>([[nodeId, node]])}
        myNodeNum={1}
        onTraceRoute={vi.fn().mockResolvedValue(undefined)}
        isConnected={false}
        traceRouteResults={new Map()}
        getFullNodeLabel={vi.fn().mockReturnValue('Unknown')}
        protocol="meshtastic"
        capabilities={MESHTASTIC_CAPABILITIES}
      />,
    );

    expect(screen.getByText('Aetherbug')).toBeInTheDocument();
    expect(screen.getByText(formatMeshtasticNodeId(nodeId))).toBeInTheDocument();
  });
});

describe('DiagnosticsPanel trace route copy', () => {
  it('copies a finished trace route as one line', async () => {
    const nodeId = 0x1234;
    const relayId = 0x55;
    diagnosticsStoreState.diagnosticRows = [
      {
        kind: 'routing',
        id: `routing:${nodeId}`,
        nodeId,
        type: 'hop_goblin',
        severity: 'warning',
        description: 'Test anomaly',
        detectedAt: Date.now(),
      } satisfies RoutingDiagnosticRow,
    ];
    diagnosticsStoreState.packetStats = new Map();
    const labels = new Map([
      [0, 'Base'],
      [relayId, 'Ridge Relay'],
      [nodeId, 'Trailhead'],
    ]);
    const props = {
      nodes: new Map([[nodeId, minimalNode(nodeId)]]),
      myNodeNum: 0,
      onTraceRoute: vi.fn().mockResolvedValue(undefined),
      isConnected: true,
      getFullNodeLabel: (id: number) => labels.get(id) ?? '?',
      protocol: 'meshtastic' as const,
    };
    const { rerender } = render(<DiagnosticsPanel {...props} traceRouteResults={new Map()} />);
    expect(screen.queryByRole('button', { name: 'Copy route' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Trace Route' }));
    rerender(
      <DiagnosticsPanel
        {...props}
        traceRouteResults={
          new Map([[nodeId, { route: [relayId], from: nodeId, timestamp: Date.now() }]])
        }
      />,
    );

    const writeText = vi.mocked(window.electronAPI.clipboard.writeText);
    writeText.mockReset();
    writeText.mockResolvedValue(undefined);
    fireEvent.click(await screen.findByRole('button', { name: 'Copy route' }));
    const arrow = String.fromCodePoint(0x2192);
    await vi.waitFor(() => {
      expect(writeText).toHaveBeenCalledExactlyOnceWith(
        `Base ${arrow} Ridge Relay ${arrow} Trailhead`,
      );
    });
  });

  it('MAP-22: accepts trace results timestamped with Date.now() even when performance.now() differs', async () => {
    const perfSpy = vi.spyOn(performance, 'now').mockReturnValue(9_999_999_999_999);
    try {
      const nodeId = 0x2222;
      diagnosticsStoreState.diagnosticRows = [
        {
          kind: 'routing',
          id: `routing:${nodeId}`,
          nodeId,
          type: 'hop_goblin',
          severity: 'warning',
          description: 'Test anomaly',
          detectedAt: Date.now(),
        } satisfies RoutingDiagnosticRow,
      ];
      const props = {
        nodes: new Map([[nodeId, minimalNode(nodeId)]]),
        myNodeNum: 0,
        onTraceRoute: vi.fn().mockResolvedValue(undefined),
        isConnected: true,
        getFullNodeLabel: (id: number) => `Node-${id}`,
        protocol: 'meshtastic' as const,
      };
      const { rerender } = render(<DiagnosticsPanel {...props} traceRouteResults={new Map()} />);
      fireEvent.click(screen.getByRole('button', { name: 'Trace Route' }));
      rerender(
        <DiagnosticsPanel
          {...props}
          traceRouteResults={
            new Map([[nodeId, { route: [], from: nodeId, timestamp: Date.now() + 10 }]])
          }
        />,
      );
      expect(await screen.findByRole('button', { name: 'Copy route' })).toBeInTheDocument();
    } finally {
      perfSpy.mockRestore();
    }
  });
});

describe('DiagnosticsPanel RF errors and MeshCore remedies (MAP-19, MAP-24)', () => {
  it('MAP-24: counts RF error-severity rows in health status and renders red styling', () => {
    const myNodeId = 1;
    diagnosticsStoreState.diagnosticRows = [
      {
        kind: 'rf',
        id: 'rf:1:High Companion TX Queue',
        nodeId: myNodeId,
        condition: 'High Companion TX Queue',
        cause: 'Companion outbound queue depth is 254/256',
        severity: 'error',
        detectedAt: Date.now(),
      },
      {
        kind: 'rf',
        id: 'rf:2:rf-err-2',
        nodeId: myNodeId,
        condition: 'RF Error 2',
        cause: 'Second error',
        severity: 'error',
        detectedAt: Date.now(),
      },
      {
        kind: 'rf',
        id: 'rf:3:rf-err-3',
        nodeId: myNodeId,
        condition: 'RF Error 3',
        cause: 'Third error',
        severity: 'error',
        detectedAt: Date.now(),
      },
    ];
    diagnosticsStoreState.packetStats = new Map();

    const { container } = render(
      <DiagnosticsPanel
        nodes={new Map([[myNodeId, minimalNode(myNodeId)]])}
        myNodeNum={myNodeId}
        onTraceRoute={vi.fn().mockResolvedValue(undefined)}
        isConnected
        traceRouteResults={new Map()}
        getFullNodeLabel={() => 'Self'}
        protocol="meshcore"
        capabilities={MESHCORE_CAPABILITIES}
      />,
    );

    expect(screen.getAllByText('Degraded').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('3 errors').length).toBeGreaterThanOrEqual(1);
    const rfTitle = screen.getByText('High Companion TX Queue');
    expect(rfTitle.className).toContain('text-red-400');
    expect(container.querySelector('.text-red-400')).not.toBeNull();
  });

  it('MAP-19: passes protocol capabilities to RemediationEngine for MeshCore multi-hop remedies', () => {
    const nodeId = 0x5555;
    diagnosticsStoreState.diagnosticRows = [
      {
        kind: 'routing',
        id: `routing:${nodeId}`,
        nodeId,
        type: 'weak_link',
        severity: 'warning',
        description: 'Weak hop',
        detectedAt: Date.now(),
      } satisfies RoutingDiagnosticRow,
    ];
    diagnosticsStoreState.packetStats = new Map();
    const weakNode: MeshNode = {
      ...minimalNode(nodeId),
      hops_away: 2,
      snr: -9.5,
    };

    render(
      <DiagnosticsPanel
        nodes={new Map([[nodeId, weakNode]])}
        myNodeNum={1}
        onTraceRoute={vi.fn().mockResolvedValue(undefined)}
        isConnected
        traceRouteResults={new Map()}
        getFullNodeLabel={() => 'WeakRelay'}
        protocol="meshcore"
        capabilities={MESHCORE_CAPABILITIES}
      />,
    );

    expect(screen.getByText('Add or reposition a relay on the weak hop')).toBeInTheDocument();
  });
});
