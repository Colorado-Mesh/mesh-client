import { describe, expect, it } from 'vitest';

import type { ConnectionPreflightReport } from '@/shared/connectionPreflight';
import { REGISTERED_MESH_PROTOCOLS } from '@/shared/meshProtocol';

import {
  createEmptyProtocolDiagnostics,
  type ProtocolConnectionDiagnostics,
} from '../stores/connectionDiagnosticsStore';
import type { ConnectionHostContext } from './connectionHostContext';
import {
  actionDetail,
  actionForFinding,
  buildConnectionDiscordSummary,
  buildConnectionTraceForSnapshot,
  diagnoseConnection,
  mqttCauseForError,
  TROUBLESHOOTER_CAUSE_COPY,
} from './connectionTroubleshooter';

function diagnostics(
  patch: Partial<ProtocolConnectionDiagnostics> = {},
): ProtocolConnectionDiagnostics {
  return { ...createEmptyProtocolDiagnostics(), ...patch };
}

function report(checks: ConnectionPreflightReport['checks']): ConnectionPreflightReport {
  return { platform: 'linux', checkedAt: 1, checks };
}

describe('diagnoseConnection', () => {
  it.each(REGISTERED_MESH_PROTOCOLS)('maps a disconnected scan_busy failure for %s', (protocol) => {
    expect(protocol).toBeTruthy();
    const findings = diagnoseConnection({
      connected: false,
      diagnostics: diagnostics({
        lastFailure: { code: 'scan_busy', message: 'busy', at: 1 },
      }),
    });
    expect(findings).toEqual([
      expect.objectContaining({
        id: 'ble_scan_busy',
        severity: 'warning',
        source: 'trace',
        titleKey: TROUBLESHOOTER_CAUSE_COPY.ble_scan_busy.titleKey,
      }),
    ]);
  });

  it('ignores a stale trace failure while connected', () => {
    const findings = diagnoseConnection({
      connected: true,
      diagnostics: diagnostics({ lastFailure: { code: 'pairing_required', message: '', at: 1 } }),
    });
    expect(findings).toEqual([]);
  });

  it('reports reconnect exhaustion as an error', () => {
    const findings = diagnoseConnection({
      connected: false,
      diagnostics: diagnostics({
        reconnect: {
          attempt: 5,
          maxAttempts: 5,
          nextRetryAtMs: null,
          exhaustedReason: 'Gave up after 5 attempts',
        },
      }),
    });
    expect(findings[0]).toMatchObject({ id: 'reconnect_exhausted', severity: 'error' });
  });

  it('turns failing preflight checks into causes with port detail', () => {
    const findings = diagnoseConnection({
      connected: false,
      diagnostics: diagnostics(),
      preflight: report([
        { id: 'tcp_port', status: 'fail', code: 'tcp_port_refused', detail: '4403' },
        {
          id: 'tcp_sibling_ports',
          status: 'warn',
          code: 'sibling_port_open',
          openPorts: [80],
          closedPorts: [],
        },
        { id: 'serial_device_access', status: 'ok', code: 'serial_device_accessible' },
      ]),
    });
    expect(findings.map((f) => f.id)).toEqual(['tcp_port_refused', 'sibling_port_open']);
    expect(findings[1]).toMatchObject({ detail: '80', source: 'preflight' });
  });

  it('dedupes the same cause from trace and preflight, keeping the first', () => {
    const findings = diagnoseConnection({
      connected: false,
      diagnostics: diagnostics({
        lastFailure: { code: 'adapter_missing', message: '', at: 1 },
      }),
      preflight: report([{ id: 'ble_adapter', status: 'fail', code: 'adapter_missing' }]),
    });
    expect(findings).toHaveLength(1);
    expect(findings[0]?.source).toBe('trace');
  });

  it('sorts errors before warnings and caps the list', () => {
    const findings = diagnoseConnection({
      connected: false,
      diagnostics: diagnostics({
        lastFailure: { code: 'connect_timeout', message: '', at: 1 },
        reconnect: { attempt: 1, maxAttempts: 1, nextRetryAtMs: null, exhaustedReason: 'x' },
      }),
      preflight: report([
        { id: 'udp_port_bind', status: 'warn', code: 'udp_port_in_use', detail: '1799' },
        { id: 'tcp_port', status: 'fail', code: 'tcp_port_refused' },
        { id: 'mdns_resolve', status: 'fail', code: 'mdns_unresolved' },
        { id: 'serial_device_access', status: 'fail', code: 'serial_device_not_accessible' },
        { id: 'serial_device_access', status: 'warn', code: 'no_serial_devices' },
        { id: 'ble_adapter', status: 'fail', code: 'adapter_missing' },
        { id: 'tcp_port', status: 'fail', code: 'tcp_host_unreachable' },
      ]),
    });
    expect(findings).toHaveLength(6);
    const rank = { error: 0, warning: 1, info: 2 } as const;
    const ranks = findings.map((f) => rank[f.severity]);
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
    expect(findings[0]?.severity).toBe('error');
  });
});

describe('buildConnectionDiscordSummary', () => {
  it.each(REGISTERED_MESH_PROTOCOLS)('names the protocol and omits hosts for %s', (protocol) => {
    const text = buildConnectionDiscordSummary({
      protocol,
      connected: false,
      diagnostics: diagnostics({
        stage: 'discovering_services',
        lastFailure: {
          code: 'connect_timeout',
          message: 'to 192.168.1.20 at AA:BB:CC:DD:EE:FF',
          at: 1,
        },
        trace: [
          {
            at: Date.UTC(2026, 11, 6, 12, 0, 0),
            kind: 'gatt_issue',
            code: 'connect_timeout',
            message: 'to 192.168.1.20 at AA:BB:CC:DD:EE:FF',
          },
        ],
      }),
      findings: [],
      nowMs: Date.UTC(2026, 11, 6, 12, 1, 0),
      appVersion: '2.0.0',
    });
    expect(text).toContain(`Connection summary (${protocol})`);
    expect(text).toContain('Stage: discovering_services');
    expect(text).toContain('Last failure: connect_timeout');
    expect(text).not.toContain('192.168.1.20');
    expect(text).not.toContain('AA:BB:CC:DD:EE:FF');
    expect(text).toContain('gatt_issue | connect_timeout');
  });

  it('lists causes and preflight results in order', () => {
    const text = buildConnectionDiscordSummary({
      protocol: 'meshcom',
      connected: false,
      diagnostics: diagnostics(),
      findings: diagnoseConnection({
        connected: false,
        diagnostics: diagnostics(),
        preflight: report([
          { id: 'udp_port_bind', status: 'warn', code: 'udp_port_in_use', detail: '1799' },
        ]),
      }),
      preflight: report([
        { id: 'udp_port_bind', status: 'warn', code: 'udp_port_in_use', detail: '1799' },
      ]),
      nowMs: 0,
    });
    expect(text).toContain('Likely causes:');
    expect(text).toContain('- udp_port_in_use (1799) [preflight]');
    expect(text).toContain('- udp_port_bind: warn udp_port_in_use 1799');
  });
});

describe('trace export leaves free text in the app', () => {
  const leakyMessages = [
    'TCPClientInterface[Testnet/amsterdam.example.net:4965] could not connect',
    'could not open broker.example.org:8883/mqtt',
    'connect ECONNREFUSED 2001:db8:85a3::8a2e:370:7334:4965',
    'failed to read /Users/alice/Library/Application Support/mesh-client/reticulum/config',
  ];

  it.each(['failure', 'gatt_issue'] as const)(
    'exports %s events by code only, in both the summary and the snapshot',
    (kind) => {
      const diag = diagnostics({
        lastFailure: { code: 'sidecar_error', message: leakyMessages[0] ?? '', at: 1 },
        trace: [
          ...leakyMessages.map((message, i) => ({
            at: i + 1,
            kind,
            code: 'sidecar_error',
            message,
          })),
          {
            at: 9,
            kind: 'reconnect_exhausted' as const,
            attempt: 8,
            maxAttempts: 8,
            message: 'Gave up after 8 attempts',
          },
        ],
      });
      const summary = buildConnectionDiscordSummary({
        protocol: 'reticulum',
        connected: false,
        diagnostics: diag,
        findings: [],
        nowMs: 10,
      });
      const byProtocol = Object.fromEntries(
        REGISTERED_MESH_PROTOCOLS.map((p) => [p, p === 'reticulum' ? diag : diagnostics()]),
      ) as Record<(typeof REGISTERED_MESH_PROTOCOLS)[number], ProtocolConnectionDiagnostics>;
      const snapshot = buildConnectionTraceForSnapshot(byProtocol).byProtocol.reticulum;

      expect(summary).toContain(`${kind} | sidecar_error`);
      expect(summary).toContain('reconnect_exhausted | attempt=8/8');
      expect(snapshot.trace[0]).toEqual({
        at: new Date(1).toISOString(),
        kind,
        code: 'sidecar_error',
      });
      expect(snapshot.trace.at(-1)).toMatchObject({ attempt: 8, maxAttempts: 8 });
      const snapshotText = JSON.stringify(snapshot);
      for (const out of [summary, snapshotText]) {
        for (const secret of ['amsterdam', 'example.org', '2001:db8', 'alice', 'Gave up']) {
          expect(out).not.toContain(secret);
        }
      }
    },
  );
});

describe('host-context findings and one-click actions', () => {
  const host = (patch: Partial<ConnectionHostContext> = {}): ConnectionHostContext => ({
    protocol: 'meshcore',
    serialHolders: [],
    bleScanOwner: null,
    windowsPairState: null,
    windowsPairStatePeripheralId: null,
    externalRnsd: null,
    reticulumSidecar: null,
    dualSerialPorts: false,
    logErrors: 0,
    logWarnings: 0,
    logCategoryIds: [],
    mcLSamples: [],
    previousLogErrors: 0,
    previousLogWarnings: 0,
    previousMcLSamples: [],
    snapshotWarningCodes: [],
    ...patch,
  });

  it('names the protocol that holds the serial port and offers to switch to it', () => {
    const findings = diagnoseConnection({
      connected: false,
      diagnostics: diagnostics(),
      host: host({ serialHolders: ['meshcore'] }),
    });
    expect(findings[0]).toMatchObject({
      id: 'serial_held_by_other_protocol',
      source: 'host',
      detail: 'meshcore',
    });
    expect(actionForFinding(findings[0], 'meshtastic')).toBe('switch_protocol_tab');
    expect(actionDetail(findings[0])).toBe('meshcore');
  });

  it.each(['unpaired', 'blocked'] as const)('maps a Windows %s pair state to re-pair', (state) => {
    const findings = diagnoseConnection({
      connected: false,
      diagnostics: diagnostics(),
      host: host({ windowsPairState: state, windowsPairStatePeripheralId: 'id of Radio A' }),
    });
    expect(findings[0]?.id).toBe('ble_pairing_required');
    expect(actionForFinding(findings[0], 'meshcore')).toBe('repair_device');
    expect(findings[0]?.peripheralId).toBe('id of Radio A');
  });

  it('keeps the id of the checked radio out of the copied summary', () => {
    const facts = host({
      windowsPairState: 'unpaired',
      windowsPairStatePeripheralId: 'id of Radio A',
    });
    const text = buildConnectionDiscordSummary({
      protocol: 'meshcore',
      connected: false,
      diagnostics: diagnostics(),
      findings: diagnoseConnection({
        connected: false,
        diagnostics: diagnostics(),
        host: facts,
      }),
      host: facts,
      nowMs: 10,
    });
    expect(text).toContain('Windows pair state: unpaired');
    expect(text).not.toContain('Radio A');
  });

  it('flags a busy BLE scan owner, dual serial ports, and a running system rnsd', () => {
    const findings = diagnoseConnection({
      connected: false,
      diagnostics: diagnostics(),
      host: host({
        bleScanOwner: 'reticulum',
        dualSerialPorts: true,
        externalRnsd: { running: true, serialPorts: ['/dev/ttyACM0'] },
      }),
    });
    expect(findings.map((f) => f.id).sort()).toEqual([
      'ble_scan_busy',
      'rnsd_external_running',
      'serial_dual_port',
    ]);
    expect(findings.find((f) => f.id === 'rnsd_external_running')?.detail).toBe('serial');
  });

  it('ignores an idle host', () => {
    expect(
      diagnoseConnection({ connected: false, diagnostics: diagnostics(), host: host() }),
    ).toEqual([]);
  });

  it('offers the sibling port, re-select, and clear-hold actions for their causes', () => {
    const sibling = diagnoseConnection({
      connected: false,
      diagnostics: diagnostics(),
      preflight: report([
        { id: 'tcp_sibling_ports', status: 'warn', code: 'sibling_port_open', openPorts: [4403] },
      ]),
    })[0];
    expect(actionForFinding(sibling, 'meshtastic')).toBe('switch_to_sibling_port');
    expect(actionDetail(sibling)).toBe('4403');

    const serial = diagnoseConnection({
      connected: false,
      diagnostics: diagnostics(),
      preflight: report([
        { id: 'serial_device_access', status: 'fail', code: 'serial_device_not_accessible' },
      ]),
    })[0];
    expect(actionForFinding(serial, 'meshcom')).toBe('reselect_serial');

    const hold = diagnoseConnection({
      connected: false,
      diagnostics: diagnostics({
        lastFailure: { code: 'rnode_bond_recovery', message: 'x', at: 1 },
      }),
    })[0];
    expect(actionForFinding(hold, 'meshcore')).toBe('clear_ble_hold');
  });

  it('uses the soft stack restart for Reticulum and no radio re-pair', () => {
    const exhausted = diagnoseConnection({
      connected: false,
      diagnostics: diagnostics({
        reconnect: { attempt: 5, maxAttempts: 5, nextRetryAtMs: null, exhaustedReason: 'budget' },
      }),
    })[0];
    expect(actionForFinding(exhausted, 'reticulum')).toBe('restart_reticulum_stack');
    expect(actionForFinding(exhausted, 'meshtastic')).toBe('start_connection_capture');
  });

  it('reads the Linux group and D-Bus preflight codes as likely causes', () => {
    const findings = diagnoseConnection({
      connected: false,
      diagnostics: diagnostics(),
      preflight: report([
        { id: 'serial_group_membership', status: 'fail', code: 'serial_group_missing' },
        { id: 'ble_dbus', status: 'fail', code: 'dbus_unreachable' },
      ]),
    });
    expect(findings.map((f) => f.id).sort()).toEqual(['ble_dbus_unreachable', 'serial_permission']);
  });

  it('adds capture status, trace size, and host facts to the Discord summary', () => {
    const base = {
      protocol: 'meshcore' as const,
      connected: false,
      diagnostics: diagnostics(),
      findings: [],
      nowMs: Date.UTC(2026, 11, 6),
    };
    expect(buildConnectionDiscordSummary(base)).toContain('Debug capture: none');
    expect(
      buildConnectionDiscordSummary({
        ...base,
        capture: { active: true, startedAtMs: 1, untilMs: 2, linesCaptured: 4 },
      }),
    ).toContain('Debug capture: active');
    const ended = buildConnectionDiscordSummary({
      ...base,
      capture: { active: false, startedAtMs: 1, untilMs: 5000, linesCaptured: 4 },
      host: host({
        serialHolders: ['meshtastic'],
        logErrors: 3,
        logWarnings: 1,
        logCategoryIds: ['transport-loss', 'ble-connection'],
        mcLSamples: ['mcL0962', 'mcL1131'],
        snapshotWarningCodes: ['sidecarNotRunning'],
      }),
    });
    expect(ended).toContain('Debug capture: ended at 1970-01-01T00:00:05.000Z');
    expect(ended).toContain('Trace events: 0');
    expect(ended).toContain('Serial held by: meshtastic');
    expect(ended).toContain('Recent log: errors=3 warnings=1');
    expect(ended).toContain('Analyze findings: transport-loss, ble-connection');
    expect(ended).toContain('Log codes: mcL0962, mcL1131');
    expect(ended).toContain('Snapshot warnings: sidecarNotRunning');
    expect(ended).toContain('Before posting:');
    expect(ended).not.toContain('Reticulum sidecar:');
    const reticulum = buildConnectionDiscordSummary({
      ...base,
      protocol: 'reticulum',
      host: host({
        reticulumSidecar: { running: false, healthy: false, hasError: true },
        previousLogErrors: 2,
        previousLogWarnings: 1,
        previousMcLSamples: ['mcL1085'],
      }),
    });
    expect(reticulum).toContain('Reticulum sidecar: stopped, unhealthy, error=yes');
    expect(reticulum).toContain('Backup log: errors=2 warnings=1');
    expect(reticulum).toContain('Backup log codes: mcL1085');
    expect(ended).toContain('Opened Troubleshoot → Now');
    expect(ended).toContain('Ran Log Analyze');
  });
});

describe('MQTT broker errors', () => {
  it.each([
    ['Connection refused: Not authorized', 'mqtt_auth_failed'],
    ['Connection refused: Bad username or password', 'mqtt_auth_failed'],
    ['self-signed certificate in certificate chain', 'mqtt_tls_failed'],
    ['getaddrinfo ENOTFOUND broker.example', 'mqtt_broker_unreachable'],
    ['connect ECONNREFUSED 10.0.0.2:1883', 'mqtt_broker_unreachable'],
    ['Keepalive timeout', 'mqtt_broker_unreachable'],
    ['client disconnecting', 'mqtt_broker_error'],
  ] as const)('classifies "%s" as %s', (message, cause) => {
    expect(mqttCauseForError(message)).toBe(cause);
  });

  it.each(REGISTERED_MESH_PROTOCOLS)(
    'reports the MQTT cause for %s whether or not the radio is connected',
    (protocol) => {
      expect(protocol).toBeTruthy();
      for (const connected of [false, true]) {
        const findings = diagnoseConnection({
          connected,
          diagnostics: diagnostics({
            lastMqttError: { message: 'Connection refused: Not authorized', at: 1 },
          }),
        });
        expect(findings.map((f) => f.id)).toEqual(['mqtt_auth_failed']);
      }
    },
  );

  it('adds the MQTT cause code, never the broker text, to the Discord summary', () => {
    const text = buildConnectionDiscordSummary({
      protocol: 'meshtastic',
      connected: true,
      diagnostics: diagnostics({
        lastMqttError: { message: 'getaddrinfo ENOTFOUND 10.1.2.3', at: 1 },
      }),
      findings: [],
      nowMs: 2,
    });
    expect(text).toContain('MQTT: mqtt_broker_unreachable');
    expect(text).not.toContain('10.1.2.3');
  });

  const leakyBrokerErrors = [
    'getaddrinfo EAI_AGAIN mqtt.example-club.org',
    "Hostname/IP does not match certificate's altnames: Host: broker.example-club.org. is not in the cert's altnames",
    'read ECONNRESET 192.168.1.50:8883',
    'Connection refused: Not authorized (user k0abc@private-broker)',
  ];

  it.each(leakyBrokerErrors)(
    'replaces trace MQTT error text with its cause in the summary and snapshot: %s',
    (message) => {
      const diag = diagnostics({
        lastMqttError: { message, at: 1 },
        trace: [{ at: 1, kind: 'mqtt_error', message }],
      });
      const summary = buildConnectionDiscordSummary({
        protocol: 'meshtastic',
        connected: true,
        diagnostics: diag,
        findings: [],
        nowMs: 2,
      });
      const byProtocol = Object.fromEntries(
        REGISTERED_MESH_PROTOCOLS.map((p) => [p, p === 'meshtastic' ? diag : diagnostics()]),
      ) as Record<(typeof REGISTERED_MESH_PROTOCOLS)[number], ProtocolConnectionDiagnostics>;
      const snapshot = JSON.stringify(buildConnectionTraceForSnapshot(byProtocol));
      const cause = mqttCauseForError(message);
      for (const out of [summary, snapshot]) {
        expect(out).toContain(cause);
        for (const secret of ['example-club', '192.168.1.50', 'private-broker', 'k0abc']) {
          expect(out).not.toContain(secret);
        }
      }
    },
  );
});
