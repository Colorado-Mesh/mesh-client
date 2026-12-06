import { describe, expect, it } from 'vitest';

import type { ConnectionPreflightReport } from '@/shared/connectionPreflight';
import { REGISTERED_MESH_PROTOCOLS } from '@/shared/meshProtocol';

import {
  createEmptyProtocolDiagnostics,
  type ProtocolConnectionDiagnostics,
} from '../stores/connectionDiagnosticsStore';
import {
  buildConnectionDiscordSummary,
  diagnoseConnection,
  redactSummaryText,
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
    expect(text).toContain('[ip]');
    expect(text).toContain('[mac]');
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

describe('redactSummaryText', () => {
  it('masks MAC and IPv4 addresses but keeps stable codes', () => {
    expect(redactSummaryText('peer 10.1.2.3 mac 00-11-22-33-44-55 code scan_busy')).toBe(
      'peer [ip] mac [mac] code scan_busy',
    );
  });
});
