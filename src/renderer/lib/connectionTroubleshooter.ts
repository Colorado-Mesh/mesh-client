import type { ConnectionPreflightReport, PreflightCheck } from '@/shared/connectionPreflight';
import { type MeshProtocol, REGISTERED_MESH_PROTOCOLS } from '@/shared/meshProtocol';

import type { ProtocolConnectionDiagnostics } from '../stores/connectionDiagnosticsStore';

/**
 * Connection troubleshooter engine. Pure: maps stable codes from the connection trace,
 * reconnect progress, and the optional read-only preflight to a short list of likely causes.
 * The UI translates `titleKey` / `fixKey`; this module never emits user-facing English.
 */

export type TroubleshooterSeverity = 'error' | 'warning' | 'info';

/** Every cause the troubleshooter can name. Each id has exactly one copy entry below. */
export type TroubleshooterCauseId =
  | 'ble_adapter_missing'
  | 'ble_helper_unavailable'
  | 'ble_pairing_required'
  | 'ble_peripheral_in_use'
  | 'ble_scan_busy'
  | 'ble_mac_conflict'
  | 'ble_bond_recovery'
  | 'ble_unsupported'
  | 'pairing_failed'
  | 'connect_timeout'
  | 'serial_permission'
  | 'serial_no_device'
  | 'tcp_port_refused'
  | 'tcp_host_unreachable'
  | 'mdns_unresolved'
  | 'sibling_port_open'
  | 'udp_port_in_use'
  | 'reconnect_exhausted';

export interface TroubleshooterCauseCopy {
  severity: TroubleshooterSeverity;
  titleKey: string;
  fixKey: string;
}

/** Static copy keys so the i18n checker can see every key. */
export const TROUBLESHOOTER_CAUSE_COPY: Record<TroubleshooterCauseId, TroubleshooterCauseCopy> = {
  ble_adapter_missing: {
    severity: 'error',
    titleKey: 'connectionTroubleshooter.causes.bleAdapterMissing.title',
    fixKey: 'connectionTroubleshooter.causes.bleAdapterMissing.fix',
  },
  ble_helper_unavailable: {
    severity: 'error',
    titleKey: 'connectionTroubleshooter.causes.bleHelperUnavailable.title',
    fixKey: 'connectionTroubleshooter.causes.bleHelperUnavailable.fix',
  },
  ble_pairing_required: {
    severity: 'error',
    titleKey: 'connectionTroubleshooter.causes.blePairingRequired.title',
    fixKey: 'connectionTroubleshooter.causes.blePairingRequired.fix',
  },
  ble_peripheral_in_use: {
    severity: 'error',
    titleKey: 'connectionTroubleshooter.causes.blePeripheralInUse.title',
    fixKey: 'connectionTroubleshooter.causes.blePeripheralInUse.fix',
  },
  ble_scan_busy: {
    severity: 'warning',
    titleKey: 'connectionTroubleshooter.causes.bleScanBusy.title',
    fixKey: 'connectionTroubleshooter.causes.bleScanBusy.fix',
  },
  ble_mac_conflict: {
    severity: 'error',
    titleKey: 'connectionTroubleshooter.causes.bleMacConflict.title',
    fixKey: 'connectionTroubleshooter.causes.bleMacConflict.fix',
  },
  ble_bond_recovery: {
    severity: 'warning',
    titleKey: 'connectionTroubleshooter.causes.bleBondRecovery.title',
    fixKey: 'connectionTroubleshooter.causes.bleBondRecovery.fix',
  },
  ble_unsupported: {
    severity: 'info',
    titleKey: 'connectionTroubleshooter.causes.bleUnsupported.title',
    fixKey: 'connectionTroubleshooter.causes.bleUnsupported.fix',
  },
  pairing_failed: {
    severity: 'error',
    titleKey: 'connectionTroubleshooter.causes.pairingFailed.title',
    fixKey: 'connectionTroubleshooter.causes.pairingFailed.fix',
  },
  connect_timeout: {
    severity: 'warning',
    titleKey: 'connectionTroubleshooter.causes.connectTimeout.title',
    fixKey: 'connectionTroubleshooter.causes.connectTimeout.fix',
  },
  serial_permission: {
    severity: 'error',
    titleKey: 'connectionTroubleshooter.causes.serialPermission.title',
    fixKey: 'connectionTroubleshooter.causes.serialPermission.fix',
  },
  serial_no_device: {
    severity: 'warning',
    titleKey: 'connectionTroubleshooter.causes.serialNoDevice.title',
    fixKey: 'connectionTroubleshooter.causes.serialNoDevice.fix',
  },
  tcp_port_refused: {
    severity: 'error',
    titleKey: 'connectionTroubleshooter.causes.tcpPortRefused.title',
    fixKey: 'connectionTroubleshooter.causes.tcpPortRefused.fix',
  },
  tcp_host_unreachable: {
    severity: 'error',
    titleKey: 'connectionTroubleshooter.causes.tcpHostUnreachable.title',
    fixKey: 'connectionTroubleshooter.causes.tcpHostUnreachable.fix',
  },
  mdns_unresolved: {
    severity: 'error',
    titleKey: 'connectionTroubleshooter.causes.mdnsUnresolved.title',
    fixKey: 'connectionTroubleshooter.causes.mdnsUnresolved.fix',
  },
  sibling_port_open: {
    severity: 'warning',
    titleKey: 'connectionTroubleshooter.causes.siblingPortOpen.title',
    fixKey: 'connectionTroubleshooter.causes.siblingPortOpen.fix',
  },
  udp_port_in_use: {
    severity: 'warning',
    titleKey: 'connectionTroubleshooter.causes.udpPortInUse.title',
    fixKey: 'connectionTroubleshooter.causes.udpPortInUse.fix',
  },
  reconnect_exhausted: {
    severity: 'error',
    titleKey: 'connectionTroubleshooter.causes.reconnectExhausted.title',
    fixKey: 'connectionTroubleshooter.causes.reconnectExhausted.fix',
  },
};

/** Sidecar GATT codes (`src/main/gatt-sidecar-proxy.ts`) → cause ids. */
const GATT_CODE_CAUSE: Readonly<Partial<Record<string, TroubleshooterCauseId>>> = {
  adapter_missing: 'ble_adapter_missing',
  sidecar_unavailable: 'ble_helper_unavailable',
  sidecar_not_running: 'ble_helper_unavailable',
  pairing_required: 'ble_pairing_required',
  peripheral_in_use: 'ble_peripheral_in_use',
  scan_busy: 'ble_scan_busy',
  mac_conflict: 'ble_mac_conflict',
  rnode_bond_recovery: 'ble_bond_recovery',
  connect_timeout: 'connect_timeout',
  authentication_failed: 'pairing_failed',
  unsupported: 'ble_unsupported',
};

/** Preflight check codes (`src/shared/connectionPreflight.ts`) → cause ids. */
const PREFLIGHT_CODE_CAUSE: Readonly<Partial<Record<string, TroubleshooterCauseId>>> = {
  serial_device_not_accessible: 'serial_permission',
  no_serial_devices: 'serial_no_device',
  tcp_port_refused: 'tcp_port_refused',
  tcp_host_unreachable: 'tcp_host_unreachable',
  tcp_connect_error: 'tcp_host_unreachable',
  mdns_unresolved: 'mdns_unresolved',
  sibling_port_open: 'sibling_port_open',
  udp_port_in_use: 'udp_port_in_use',
  adapter_missing: 'ble_adapter_missing',
  sidecar_not_running: 'ble_helper_unavailable',
  sidecar_unavailable: 'ble_helper_unavailable',
  adapter_unavailable: 'ble_adapter_missing',
  ble_adapter_unavailable: 'ble_adapter_missing',
};

export interface TroubleshooterFinding {
  id: TroubleshooterCauseId;
  severity: TroubleshooterSeverity;
  titleKey: string;
  fixKey: string;
  source: 'trace' | 'reconnect' | 'preflight';
  /** Short technical detail (port numbers, `dialout`/`flatpak`). Never user input. */
  detail?: string;
}

export interface DiagnoseConnectionInput {
  diagnostics: ProtocolConnectionDiagnostics;
  connected: boolean;
  preflight?: ConnectionPreflightReport | null;
}

const MAX_FINDINGS = 6;
const SEVERITY_RANK: Record<TroubleshooterSeverity, number> = { error: 0, warning: 1, info: 2 };

function causeFinding(
  id: TroubleshooterCauseId,
  source: TroubleshooterFinding['source'],
  detail?: string,
): TroubleshooterFinding {
  const copy = TROUBLESHOOTER_CAUSE_COPY[id];
  return {
    id,
    severity: copy.severity,
    titleKey: copy.titleKey,
    fixKey: copy.fixKey,
    source,
    ...(detail ? { detail } : {}),
  };
}

function findingFromPreflight(check: PreflightCheck): TroubleshooterFinding | null {
  if (check.status !== 'fail' && check.status !== 'warn') return null;
  const id = PREFLIGHT_CODE_CAUSE[check.code];
  if (!id) return null;
  let detail = check.detail;
  if (check.id === 'tcp_sibling_ports' && check.openPorts?.length) {
    detail = check.openPorts.join(', ');
  }
  return causeFinding(id, 'preflight', detail);
}

/**
 * Likely causes for the current connection state, most severe first. Trace-based causes apply
 * only while disconnected, so a stale failure does not nag after a successful reconnect.
 */
export function diagnoseConnection(input: DiagnoseConnectionInput): TroubleshooterFinding[] {
  const found = new Map<TroubleshooterCauseId, TroubleshooterFinding>();
  const add = (finding: TroubleshooterFinding | null): void => {
    if (finding && !found.has(finding.id)) found.set(finding.id, finding);
  };

  if (!input.connected) {
    const failure = input.diagnostics.lastFailure;
    const gattCause = failure ? GATT_CODE_CAUSE[failure.code] : undefined;
    if (gattCause) add(causeFinding(gattCause, 'trace'));
  }

  if (input.diagnostics.reconnect?.exhaustedReason) {
    add(causeFinding('reconnect_exhausted', 'reconnect'));
  }

  for (const check of input.preflight?.checks ?? []) {
    add(findingFromPreflight(check));
  }

  return [...found.values()]
    .sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity])
    .slice(0, MAX_FINDINGS);
}

/** Trace events per protocol included in the debug snapshot (newest last). */
const DEBUG_SNAPSHOT_TRACE_EVENTS = 50;

export interface ConnectionTraceSnapshotProtocol {
  stage: string | null;
  lastFailureCode: string | null;
  reconnect: { attempt: number; maxAttempts: number; exhaustedReason: string | null } | null;
  trace: { at: string; kind: string; code?: string; stage?: string; message?: string }[];
}

export interface ConnectionTraceSnapshot {
  /** In-memory only; redacted before it leaves the renderer. */
  byProtocol: Record<MeshProtocol, ConnectionTraceSnapshotProtocol>;
}

/**
 * Bounded, redacted per-protocol connection trace for the debug snapshot (and so for the support
 * bundle's debug-snapshot.json). Reads the store synchronously; never writes.
 */
export function buildConnectionTraceForSnapshot(
  byProtocol: Record<MeshProtocol, ProtocolConnectionDiagnostics>,
): ConnectionTraceSnapshot {
  const out = {} as Record<MeshProtocol, ConnectionTraceSnapshotProtocol>;
  for (const protocol of REGISTERED_MESH_PROTOCOLS) {
    const d = byProtocol[protocol];
    out[protocol] = {
      stage: d.stage,
      lastFailureCode: d.lastFailure?.code ?? null,
      reconnect: d.reconnect
        ? {
            attempt: d.reconnect.attempt,
            maxAttempts: d.reconnect.maxAttempts,
            exhaustedReason: d.reconnect.exhaustedReason,
          }
        : null,
      trace: d.trace.slice(-DEBUG_SNAPSHOT_TRACE_EVENTS).map((e) => ({
        at: new Date(e.at).toISOString(),
        kind: e.kind,
        ...(e.code ? { code: e.code } : {}),
        ...(e.stage ? { stage: e.stage } : {}),
        ...(e.message ? { message: redactSummaryText(e.message) } : {}),
      })),
    };
  }
  return { byProtocol: out };
}

export interface DiscordSummaryInput {
  protocol: MeshProtocol;
  connected: boolean;
  diagnostics: ProtocolConnectionDiagnostics;
  findings: readonly TroubleshooterFinding[];
  preflight?: ConnectionPreflightReport | null;
  /** Epoch ms; injected for deterministic tests. */
  nowMs: number;
  appVersion?: string;
}

/** How many trace events the Discord summary includes (newest last). */
const DISCORD_SUMMARY_TRACE_EVENTS = 20;

const HEX_BYTE_RE = /^[0-9A-Fa-f]{2}$/;
const DECIMAL_OCTET_RE = /^\d{1,3}$/;

function isMacToken(token: string): boolean {
  const parts = token.split(/[:-]/);
  return parts.length === 6 && parts.every((p) => HEX_BYTE_RE.test(p));
}

function isIpv4Token(token: string): boolean {
  const parts = token.split('.');
  return parts.length === 4 && parts.every((p) => DECIMAL_OCTET_RE.test(p));
}

/**
 * Masks BLE MAC addresses and IPv4 addresses that can appear in sidecar/runtime messages.
 * Splits on whitespace and common punctuation first, so addresses next to commas or brackets
 * are still caught. Plain token checks avoid nested-quantifier regexes.
 */
export function redactSummaryText(text: string): string {
  return text
    .split(/([\s,;()[\]"'=]+)/)
    .map((token) => {
      if (isMacToken(token)) return '[mac]';
      if (isIpv4Token(token)) return '[ip]';
      return token;
    })
    .join('');
}

/**
 * Plain-text summary for pasting into a support thread. Contains stable codes and the bounded
 * trace only: no hostnames, IP addresses, PINs, keys, or log-file contents.
 */
export function buildConnectionDiscordSummary(input: DiscordSummaryInput): string {
  const lines: string[] = [];
  lines.push(`Connection summary (${input.protocol})`);
  lines.push(`When: ${new Date(input.nowMs).toISOString()}`);
  if (input.appVersion) lines.push(`App: ${input.appVersion}`);
  lines.push(`Connected: ${input.connected ? 'yes' : 'no'}`);
  if (input.diagnostics.stage) lines.push(`Stage: ${input.diagnostics.stage}`);
  if (input.diagnostics.lastFailure) {
    lines.push(`Last failure: ${input.diagnostics.lastFailure.code}`);
  }
  const reconnect = input.diagnostics.reconnect;
  if (reconnect) {
    lines.push(
      `Reconnect: attempt ${reconnect.attempt}/${reconnect.maxAttempts}${
        reconnect.exhaustedReason ? ` (exhausted: ${reconnect.exhaustedReason})` : ''
      }`,
    );
  }

  if (input.findings.length > 0) {
    lines.push('Likely causes:');
    for (const f of input.findings) {
      lines.push(`- ${f.id}${f.detail ? ` (${f.detail})` : ''} [${f.source}]`);
    }
  }

  if (input.preflight) {
    lines.push(`Preflight (${input.preflight.platform}):`);
    for (const c of input.preflight.checks) {
      const ports =
        c.openPorts || c.closedPorts
          ? ` open=[${(c.openPorts ?? []).join(',')}] closed=[${(c.closedPorts ?? []).join(',')}]`
          : '';
      lines.push(`- ${c.id}: ${c.status} ${c.code}${c.detail ? ` ${c.detail}` : ''}${ports}`);
    }
  }

  const trace = input.diagnostics.trace.slice(-DISCORD_SUMMARY_TRACE_EVENTS);
  if (trace.length > 0) {
    lines.push('Trace (newest last):');
    for (const e of trace) {
      const parts = [
        new Date(e.at).toISOString(),
        e.kind,
        e.code,
        e.stage,
        e.attempt !== undefined ? `attempt=${e.attempt}/${e.maxAttempts ?? '?'}` : undefined,
        e.message ? redactSummaryText(e.message) : undefined,
      ].filter((p): p is string => typeof p === 'string' && p.length > 0);
      lines.push(`- ${parts.join(' | ')}`);
    }
  }

  return lines.join('\n');
}
