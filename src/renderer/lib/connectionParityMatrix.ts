import type { MeshProtocol } from '@/shared/meshProtocol';

/**
 * Connection parity registry: which self-healing and telemetry mechanisms each registered
 * protocol has. `connectionParityMatrix.test.ts` enforces it. Each cell is:
 * - `implemented`: the named source symbol must appear in the protocol's runtime or shared file.
 *   The test checks this, so the matrix cannot pass by editing it alone.
 * - `pending`: a known gap with the tracking workstream. The test pins the exact gap list, so
 *   closing a gap or adding one fails until this file is updated on purpose.
 * - `notApplicable`: the mechanism does not apply, with a required reason.
 *
 * Add a new protocol to REGISTERED_MESH_PROTOCOLS and this test fails until every cell has a
 * decision. See docs/development/adding-a-protocol.md §4.6 and §4.7.
 */

export type ParityMechanism =
  | 'sharedRunner'
  | 'exhaustLatch'
  | 'serialRediscovery'
  | 'serialReenumeration'
  | 'silenceWatchdog'
  | 'manualDisconnectLatch'
  | 'telemetryFeed'
  | 'troubleshooterRules'
  | 'captureTags'
  | 'preflightPorts';

export type ParityCell =
  | { status: 'implemented'; symbol: string; file: ParityFile }
  | { status: 'pending'; reason: string }
  | { status: 'notApplicable'; reason: string };

/** Source files a symbol may live in. Runtime files are loaded with `loadRuntimeSource()`. */
export type ParityFile =
  | 'runtime:useMeshtasticRuntime.ts'
  | 'runtime:useMeshcoreRuntime.ts'
  | 'runtime:useMeshcomRuntime.ts'
  | 'runtime:useReticulumRuntime.ts'
  | 'lib:loraRfReconnectAttempt.ts'
  | 'component:ConnectionPanel.tsx'
  | 'lib:connectionTroubleshooter.ts'
  | 'main:log-service.ts'
  | 'shared:connectionPreflight.ts';

export const PARITY_MECHANISMS: readonly ParityMechanism[] = [
  'sharedRunner',
  'exhaustLatch',
  'serialRediscovery',
  'serialReenumeration',
  'silenceWatchdog',
  'manualDisconnectLatch',
  'telemetryFeed',
  'troubleshooterRules',
  'captureTags',
  'preflightPorts',
] as const;

export const CONNECTION_PARITY_MATRIX: Record<MeshProtocol, Record<ParityMechanism, ParityCell>> = {
  meshtastic: {
    sharedRunner: {
      status: 'implemented',
      symbol: 'runLoraRfReconnectAttempt',
      file: 'runtime:useMeshtasticRuntime.ts',
    },
    exhaustLatch: {
      status: 'implemented',
      symbol: 'bleReconnectExhaustLatch',
      file: 'runtime:useMeshtasticRuntime.ts',
    },
    serialRediscovery: {
      status: 'implemented',
      symbol: 'startSerialRediscovery',
      file: 'runtime:useMeshtasticRuntime.ts',
    },
    serialReenumeration: {
      status: 'implemented',
      symbol: 'startSerialBackoffNudge',
      file: 'runtime:useMeshtasticRuntime.ts',
    },
    silenceWatchdog: {
      status: 'implemented',
      symbol: 'startWatchdog',
      file: 'runtime:useMeshtasticRuntime.ts',
    },
    manualDisconnectLatch: {
      status: 'implemented',
      symbol: 'consumeMqttUserDisconnect',
      file: 'runtime:useMeshtasticRuntime.ts',
    },
    telemetryFeed: {
      status: 'implemented',
      symbol: "protocol: 'meshtastic'",
      file: 'runtime:useMeshtasticRuntime.ts',
    },
    troubleshooterRules: {
      status: 'implemented',
      symbol: 'ConnectionTroubleshooterCard',
      file: 'component:ConnectionPanel.tsx',
    },
    captureTags: {
      status: 'implemented',
      symbol: 'isConnectionLogLine',
      file: 'main:log-service.ts',
    },
    preflightPorts: {
      status: 'implemented',
      symbol: 'PREFLIGHT_SIBLING_TCP_PORTS',
      file: 'shared:connectionPreflight.ts',
    },
  },
  meshcore: {
    sharedRunner: {
      status: 'implemented',
      symbol: 'runLoraRfReconnectAttempt',
      file: 'runtime:useMeshcoreRuntime.ts',
    },
    exhaustLatch: {
      status: 'implemented',
      symbol: 'bleReconnectExhaustLatch',
      file: 'runtime:useMeshcoreRuntime.ts',
    },
    serialRediscovery: {
      status: 'implemented',
      symbol: 'startSerialRediscovery',
      file: 'runtime:useMeshcoreRuntime.ts',
    },
    serialReenumeration: {
      status: 'implemented',
      symbol: 'startSerialBackoffNudge',
      file: 'runtime:useMeshcoreRuntime.ts',
    },
    silenceWatchdog: {
      status: 'implemented',
      symbol: 'createInboundSilenceWatchdog',
      file: 'runtime:useMeshcoreRuntime.ts',
    },
    manualDisconnectLatch: {
      status: 'implemented',
      symbol: 'consumeMqttUserDisconnect',
      file: 'runtime:useMeshcoreRuntime.ts',
    },
    telemetryFeed: {
      status: 'implemented',
      symbol: "protocol: 'meshcore'",
      file: 'runtime:useMeshcoreRuntime.ts',
    },
    troubleshooterRules: {
      status: 'implemented',
      symbol: 'ConnectionTroubleshooterCard',
      file: 'component:ConnectionPanel.tsx',
    },
    captureTags: {
      status: 'implemented',
      symbol: 'isConnectionLogLine',
      file: 'main:log-service.ts',
    },
    preflightPorts: {
      status: 'implemented',
      symbol: 'PREFLIGHT_SIBLING_TCP_PORTS',
      file: 'shared:connectionPreflight.ts',
    },
  },
  meshcom: {
    sharedRunner: {
      status: 'implemented',
      symbol: 'runLoraRfReconnectAttempt',
      file: 'runtime:useMeshcomRuntime.ts',
    },
    exhaustLatch: {
      status: 'implemented',
      symbol: 'bleReconnectExhaustLatch',
      file: 'runtime:useMeshcomRuntime.ts',
    },
    serialRediscovery: {
      status: 'implemented',
      symbol: 'startSerialRediscovery',
      file: 'runtime:useMeshcomRuntime.ts',
    },
    serialReenumeration: {
      status: 'implemented',
      symbol: 'startSerialBackoffNudge',
      file: 'runtime:useMeshcomRuntime.ts',
    },
    // Serial only: a quiet mesh is normal on the network transports. BLE has GATT disconnects,
    // KISS/NET console ride the TCP bridge keepalive, and a UDP reopen cannot prove liveness.
    silenceWatchdog: {
      status: 'implemented',
      symbol: 'startMeshcomSerialWatchdog',
      file: 'runtime:useMeshcomRuntime.ts',
    },
    manualDisconnectLatch: {
      status: 'implemented',
      symbol: 'consumeMqttUserDisconnect',
      file: 'runtime:useMeshcomRuntime.ts',
    },
    telemetryFeed: {
      status: 'implemented',
      symbol: "protocol: 'meshcom'",
      file: 'runtime:useMeshcomRuntime.ts',
    },
    troubleshooterRules: {
      status: 'implemented',
      symbol: 'ConnectionTroubleshooterCard',
      file: 'component:ConnectionPanel.tsx',
    },
    captureTags: {
      status: 'implemented',
      symbol: 'isConnectionLogLine',
      file: 'main:log-service.ts',
    },
    preflightPorts: {
      status: 'implemented',
      symbol: 'PREFLIGHT_SIBLING_TCP_PORTS',
      file: 'shared:connectionPreflight.ts',
    },
  },
  reticulum: {
    sharedRunner: {
      status: 'notApplicable',
      reason: 'The sidecar owns the Reticulum reconnect; connect is sidecar start (AGENTS.md)',
    },
    exhaustLatch: {
      status: 'notApplicable',
      reason: 'No RF BLE reconnect loop in the UI; the sidecar owns retries',
    },
    serialRediscovery: {
      status: 'notApplicable',
      reason: 'Reticulum has no USB serial transport in the UI runtime',
    },
    serialReenumeration: {
      status: 'notApplicable',
      reason: 'Reticulum has no USB serial transport in the UI runtime',
    },
    // The main-process sidecar manager owns the hung-process watchdog (`healthy` /
    // `unhealthySince`); the runtime surfaces it to diagnostics and the troubleshooter.
    silenceWatchdog: {
      status: 'implemented',
      symbol: 'sidecarUnhealthySince',
      file: 'runtime:useReticulumRuntime.ts',
    },
    manualDisconnectLatch: {
      status: 'notApplicable',
      reason: 'Stack stop is explicit in ReticulumStackPanel; no automatic reconnect path to latch',
    },
    telemetryFeed: {
      status: 'implemented',
      symbol: 'reticulumSidecarDiagnosticsFeed',
      file: 'runtime:useReticulumRuntime.ts',
    },
    troubleshooterRules: {
      status: 'implemented',
      symbol: 'ConnectionTroubleshooterCard',
      file: 'component:ConnectionPanel.tsx',
    },
    captureTags: {
      status: 'implemented',
      symbol: 'isConnectionLogLine',
      file: 'main:log-service.ts',
    },
    preflightPorts: {
      status: 'notApplicable',
      reason: 'Reticulum host state is read by the sidecar and rnsd detector, not the port probes',
    },
  },
};

/** The pinned gap list. Changing a cell from `pending` must update this list in the same change. */
export const EXPECTED_PENDING_GAPS: readonly string[] = [];

export function listPendingParityGaps(
  matrix: Record<MeshProtocol, Record<ParityMechanism, ParityCell>> = CONNECTION_PARITY_MATRIX,
): string[] {
  const out: string[] = [];
  for (const protocol of Object.keys(matrix) as MeshProtocol[]) {
    for (const mechanism of PARITY_MECHANISMS) {
      const cell = matrix[protocol][mechanism];
      if (cell.status === 'pending') out.push(`${protocol}:${mechanism}`);
    }
  }
  return out;
}
