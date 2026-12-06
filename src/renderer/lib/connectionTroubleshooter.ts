import type { ConnectionDebugCaptureStatus } from '@/shared/connectionDebugCapture';
import type { ConnectionPreflightReport, PreflightCheck } from '@/shared/connectionPreflight';
import { type MeshProtocol, REGISTERED_MESH_PROTOCOLS } from '@/shared/meshProtocol';

import type {
  ConnectionTraceEvent,
  ProtocolConnectionDiagnostics,
} from '../stores/connectionDiagnosticsStore';
import type { ConnectionHostContext } from './connectionHostContext';
import type { TroubleshooterActionId } from './connectionTroubleshooterActions';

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
  | 'ble_dbus_unreachable'
  | 'pairing_failed'
  | 'connect_timeout'
  | 'serial_permission'
  | 'serial_no_device'
  | 'tcp_port_refused'
  | 'tcp_host_unreachable'
  | 'mdns_unresolved'
  | 'sibling_port_open'
  | 'udp_port_in_use'
  | 'serial_held_by_other_protocol'
  | 'serial_dual_port'
  | 'rnsd_external_running'
  | 'reconnect_exhausted'
  | 'mqtt_auth_failed'
  | 'mqtt_tls_failed'
  | 'mqtt_broker_unreachable'
  | 'mqtt_broker_error';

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
  ble_dbus_unreachable: {
    severity: 'error',
    titleKey: 'connectionTroubleshooter.causes.bleDbusUnreachable.title',
    fixKey: 'connectionTroubleshooter.causes.bleDbusUnreachable.fix',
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
  serial_held_by_other_protocol: {
    severity: 'error',
    titleKey: 'connectionTroubleshooter.causes.serialHeldByOtherProtocol.title',
    fixKey: 'connectionTroubleshooter.causes.serialHeldByOtherProtocol.fix',
  },
  serial_dual_port: {
    severity: 'warning',
    titleKey: 'connectionTroubleshooter.causes.serialDualPort.title',
    fixKey: 'connectionTroubleshooter.causes.serialDualPort.fix',
  },
  rnsd_external_running: {
    severity: 'warning',
    titleKey: 'connectionTroubleshooter.causes.rnsdExternalRunning.title',
    fixKey: 'connectionTroubleshooter.causes.rnsdExternalRunning.fix',
  },
  reconnect_exhausted: {
    severity: 'error',
    titleKey: 'connectionTroubleshooter.causes.reconnectExhausted.title',
    fixKey: 'connectionTroubleshooter.causes.reconnectExhausted.fix',
  },
  mqtt_auth_failed: {
    severity: 'warning',
    titleKey: 'connectionTroubleshooter.causes.mqttAuthFailed.title',
    fixKey: 'connectionTroubleshooter.causes.mqttAuthFailed.fix',
  },
  mqtt_tls_failed: {
    severity: 'warning',
    titleKey: 'connectionTroubleshooter.causes.mqttTlsFailed.title',
    fixKey: 'connectionTroubleshooter.causes.mqttTlsFailed.fix',
  },
  mqtt_broker_unreachable: {
    severity: 'warning',
    titleKey: 'connectionTroubleshooter.causes.mqttBrokerUnreachable.title',
    fixKey: 'connectionTroubleshooter.causes.mqttBrokerUnreachable.fix',
  },
  mqtt_broker_error: {
    severity: 'info',
    titleKey: 'connectionTroubleshooter.causes.mqttBrokerError.title',
    fixKey: 'connectionTroubleshooter.causes.mqttBrokerError.fix',
  },
};

const MQTT_AUTH_RE =
  /not authori[sz]ed|bad user ?name or password|authentication|connack.*\b[45]\b/i;
const MQTT_TLS_RE = /certificate|self[- ]signed|\btls\b|\bssl\b|handshake/i;
const MQTT_UNREACHABLE_RE =
  /ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|getaddrinfo|timed out|timeout/i;

/** Classify a broker error message (mqtt.js / Node socket text) into an MQTT cause id. */
export function mqttCauseForError(message: string): TroubleshooterCauseId {
  if (MQTT_AUTH_RE.test(message)) return 'mqtt_auth_failed';
  if (MQTT_TLS_RE.test(message)) return 'mqtt_tls_failed';
  if (MQTT_UNREACHABLE_RE.test(message)) return 'mqtt_broker_unreachable';
  return 'mqtt_broker_error';
}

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
  serial_group_missing: 'serial_permission',
  dbus_unreachable: 'ble_dbus_unreachable',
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
  source: 'trace' | 'reconnect' | 'preflight' | 'host';
  /** Short technical detail (port numbers, `dialout`/`flatpak`). Never user input. */
  detail?: string;
}

export interface DiagnoseConnectionInput {
  diagnostics: ProtocolConnectionDiagnostics;
  connected: boolean;
  preflight?: ConnectionPreflightReport | null;
  /** Renderer-side host facts (serial claims, pair state, rnsd, ...). Omitted → not consulted. */
  host?: ConnectionHostContext | null;
}

/** Cause → one-click fix. Causes without an entry need the user to act outside the app. */
const CAUSE_ACTION: Readonly<Partial<Record<TroubleshooterCauseId, TroubleshooterActionId>>> = {
  ble_pairing_required: 'repair_device',
  pairing_failed: 'repair_device',
  ble_bond_recovery: 'clear_ble_hold',
  sibling_port_open: 'switch_to_sibling_port',
  serial_permission: 'reselect_serial',
  serial_no_device: 'reselect_serial',
  serial_dual_port: 'reselect_serial',
  serial_held_by_other_protocol: 'switch_protocol_tab',
};

/**
 * The action to offer for a finding. Reticulum has no radio to re-pair; a stuck connect or an
 * exhausted reconnect there is fixed by a soft stack restart.
 */
export function actionForFinding(
  finding: TroubleshooterFinding,
  protocol: MeshProtocol | undefined,
): TroubleshooterActionId | null {
  if (protocol === 'reticulum') {
    if (finding.id === 'reconnect_exhausted' || finding.id === 'connect_timeout') {
      return 'restart_reticulum_stack';
    }
    return null;
  }
  return CAUSE_ACTION[finding.id] ?? null;
}

/** Interpolation values for a finding's translated title (ports, holding protocol). */
export function findingTitleParams(finding: TroubleshooterFinding): {
  ports: string;
  holders: string;
} {
  return { ports: finding.detail ?? '', holders: finding.detail ?? '' };
}

/** First usable detail for an action (an open port number, or the holding protocol id). */
export function actionDetail(finding: TroubleshooterFinding): string | undefined {
  return finding.detail?.split(/[,\s]+/)[0] || undefined;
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

  // MQTT is independent of the radio link, so its error counts whether or not RF is up.
  const mqttError = input.diagnostics.lastMqttError;
  if (mqttError) add(causeFinding(mqttCauseForError(mqttError.message), 'trace'));

  for (const check of input.preflight?.checks ?? []) {
    add(findingFromPreflight(check));
  }

  const host = input.host;
  if (host) {
    if (host.serialHolders.length > 0) {
      add(causeFinding('serial_held_by_other_protocol', 'host', host.serialHolders.join(', ')));
    }
    if (host.windowsPairState === 'unpaired' || host.windowsPairState === 'blocked') {
      add(causeFinding('ble_pairing_required', 'host', host.windowsPairState));
    }
    if (host.bleScanOwner) add(causeFinding('ble_scan_busy', 'host', host.bleScanOwner));
    if (host.dualSerialPorts) add(causeFinding('serial_dual_port', 'host'));
    if (host.externalRnsd?.running) {
      add(
        causeFinding(
          'rnsd_external_running',
          'host',
          host.externalRnsd.serialPorts.length > 0 ? 'serial' : undefined,
        ),
      );
    }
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
  lastMqttErrorCode: string | null;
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
      lastMqttErrorCode: d.lastMqttError ? mqttCauseForError(d.lastMqttError.message) : null,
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
        ...(e.message ? { message: traceEventMessageForExport(e) } : {}),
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
  /** Connection debug capture status, so triage knows whether the log has the connection lines. */
  capture?: ConnectionDebugCaptureStatus | null;
  host?: ConnectionHostContext | null;
}

/** How many trace events the Discord summary includes (newest last). */
const DISCORD_SUMMARY_TRACE_EVENTS = 20;

const HEX_BYTE_RE = /^[0-9A-Fa-f]{2}$/;
const DECIMAL_OCTET_RE = /^\d{1,3}$/;
const PORT_RE = /^\d{1,5}$/;
const HOST_LABEL_RE = /^[A-Za-z0-9-]{1,63}$/;
const TLD_RE = /^[A-Za-z]{2,63}$/;

function isMacToken(token: string): boolean {
  const parts = token.split(/[:-]/);
  return parts.length === 6 && parts.every((p) => HEX_BYTE_RE.test(p));
}

function isIpv4Token(token: string): boolean {
  const parts = token.split('.');
  return parts.length === 4 && parts.every((p) => DECIMAL_OCTET_RE.test(p));
}

/** `name.example.org` (optionally with a trailing dot): dotted labels ending in a letters-only TLD. */
function isHostToken(token: string): boolean {
  const labels = (token.endsWith('.') ? token.slice(0, -1) : token).split('.');
  if (labels.length < 2) return false;
  const tld = labels[labels.length - 1] ?? '';
  return TLD_RE.test(tld) && labels.every((l) => HOST_LABEL_RE.test(l));
}

/** `wss://user:pw@host:443/path` → `wss://[host]:443/path` (credentials dropped). */
function redactUrlToken(token: string): string | null {
  const sep = token.indexOf('://');
  if (sep <= 0) return null;
  const rest = token.slice(sep + 3);
  const slash = rest.indexOf('/');
  const authority = slash === -1 ? rest : rest.slice(0, slash);
  const hostPort = authority.slice(authority.lastIndexOf('@') + 1);
  if (!hostPort) return null;
  const colon = hostPort.lastIndexOf(':');
  const port = colon > 0 && PORT_RE.test(hostPort.slice(colon + 1)) ? hostPort.slice(colon) : '';
  return `${token.slice(0, sep)}://[host]${port}${slash === -1 ? '' : rest.slice(slash)}`;
}

function redactAddressToken(token: string): string {
  if (isMacToken(token)) return '[mac]';
  const url = redactUrlToken(token);
  if (url != null) return url;
  const colon = token.lastIndexOf(':');
  const hasPort = colon > 0 && PORT_RE.test(token.slice(colon + 1));
  const base = hasPort ? token.slice(0, colon) : token;
  const suffix = hasPort ? token.slice(colon) : '';
  if (isIpv4Token(base)) return `[ip]${suffix}`;
  if (isHostToken(base)) return `[host]${suffix}`;
  return token;
}

/**
 * Masks BLE MAC addresses, IPv4 addresses, and host names (each optionally with `:port`) that can
 * appear in sidecar/runtime/broker messages. Splits on whitespace and common punctuation first, so
 * addresses next to commas or brackets are still caught. Plain token checks avoid nested-quantifier
 * regexes.
 */
export function redactSummaryText(text: string): string {
  return text
    .split(/([\s,;()[\]"'=]+)/)
    .map(redactAddressToken)
    .join('');
}

/** MQTT broker text never leaves the app; its classified cause stands in for it. */
function traceEventMessageForExport(e: ConnectionTraceEvent): string {
  if (e.kind === 'mqtt_error' && e.message) return mqttCauseForError(e.message);
  return redactSummaryText(e.message ?? '');
}

function describeCapture(
  capture: ConnectionDebugCaptureStatus | null | undefined,
  nowMs: number,
): string {
  if (capture?.startedAtMs == null) return 'none';
  if (capture.active) return 'active';
  const end = capture.untilMs ?? nowMs;
  return `ended at ${new Date(end).toISOString()}`;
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
  if (input.diagnostics.lastMqttError) {
    lines.push(`MQTT: ${mqttCauseForError(input.diagnostics.lastMqttError.message)}`);
  }
  const reconnect = input.diagnostics.reconnect;
  if (reconnect) {
    lines.push(
      `Reconnect: attempt ${reconnect.attempt}/${reconnect.maxAttempts}${
        reconnect.exhaustedReason ? ` (exhausted: ${reconnect.exhaustedReason})` : ''
      }`,
    );
  }

  lines.push(`Debug capture: ${describeCapture(input.capture, input.nowMs)}`);
  lines.push(`Trace events: ${input.diagnostics.trace.length}`);
  const host = input.host;
  if (host) {
    if (host.serialHolders.length > 0)
      lines.push(`Serial held by: ${host.serialHolders.join(', ')}`);
    if (host.windowsPairState) lines.push(`Windows pair state: ${host.windowsPairState}`);
    if (host.externalRnsd) {
      lines.push(
        `System rnsd: ${host.externalRnsd.running ? 'running' : 'not running'}${
          host.externalRnsd.serialPorts.length > 0 ? ' (uses serial)' : ''
        }`,
      );
    }
    lines.push(`Recent log: errors=${host.logErrors} warnings=${host.logWarnings}`);
    if (host.snapshotWarningCodes.length > 0) {
      lines.push(`Snapshot warnings: ${host.snapshotWarningCodes.join(', ')}`);
    }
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
        e.message ? traceEventMessageForExport(e) : undefined,
      ].filter((p): p is string => typeof p === 'string' && p.length > 0);
      lines.push(`- ${parts.join(' | ')}`);
    }
  }

  return lines.join('\n');
}
