import { isMeshProtocol, type MeshProtocol } from './meshProtocol';
import { clampTcpPort } from './tcpPort';

/**
 * Read-only host/OS preflight for the connection troubleshooter. The main process runs the
 * probes (`src/main/ipc/connection-preflight-handlers.ts`); the renderer maps the stable
 * `code` values to translated copy. Probes never change radio or OS state.
 */
export const CONNECTION_PREFLIGHT_CHANNEL = 'connDiag:runPreflight';
/** Main → renderer when a radio IP is outside every local interface prefix. */
export const SUBNET_MISMATCH_CHANNEL = 'connDiag:subnetMismatch';

const PREFLIGHT_TRANSPORTS = ['serial', 'ble', 'tcp', 'http', 'udp'] as const;
export type PreflightTransport = (typeof PREFLIGHT_TRANSPORTS)[number];

export type PreflightCheckId =
  | 'serial_device_access'
  | 'serial_group_membership'
  | 'mdns_resolve'
  | 'tcp_subnet'
  | 'tcp_port'
  | 'tcp_sibling_ports'
  | 'udp_port_bind'
  | 'ble_adapter'
  | 'ble_dbus';

/** Linux groups that normally grant USB serial access (distro-dependent). */
export const PREFLIGHT_SERIAL_GROUPS = ['dialout', 'uucp', 'plugdev', 'tty'] as const;

export type PreflightStatus = 'ok' | 'warn' | 'fail' | 'skipped';

export interface ConnectionPreflightRequest {
  protocol: MeshProtocol;
  transport: PreflightTransport;
  /** Hostname or IP for tcp/http targets. */
  host?: string;
  /** TCP/HTTP/UDP port. Clamped in main; defaults per protocol when omitted. */
  port?: number;
}

export interface PreflightCheck {
  id: PreflightCheckId;
  status: PreflightStatus;
  /** Stable machine code; the renderer translates it. Never user-facing English. */
  code: string;
  /** Short technical detail (e.g. the failing port). Safe to show in the Discord summary. */
  detail?: string;
  openPorts?: number[];
  closedPorts?: number[];
}

export interface ConnectionPreflightReport {
  platform: string;
  checkedAt: number;
  checks: PreflightCheck[];
}

export type ConnectionPreflightResult =
  | { ok: true; report: ConnectionPreflightReport }
  | { ok: false; error: 'invalid_request' | 'failed' };

/** Main → renderer: radio IP is outside every local interface prefix (Wi-Fi roam). */
export interface SubnetMismatchEvent {
  protocol: MeshProtocol;
  target: string;
  family: 'ipv4' | 'ipv6';
  localAddresses: string[];
}

export interface ConnectionPreflightApi {
  runPreflight: (request: ConnectionPreflightRequest) => Promise<ConnectionPreflightResult>;
  onSubnetMismatch: (callback: (event: SubnetMismatchEvent) => void) => () => void;
}

const HOST_MAX_CHARS = 253;
const HOST_RE = /^[A-Za-z0-9.\-:[\]]+$/;

/** Sibling TCP/HTTP ports to probe when the chosen port is closed (per protocol). */
export const PREFLIGHT_SIBLING_TCP_PORTS: Partial<Record<MeshProtocol, readonly number[]>> = {
  meshtastic: [4403, 80],
  meshcore: [5000],
  meshcom: [8001],
};

/** Default MeshCom EXTUDP port (see `src/main/ipc/udp-bridge.ts`). */
export const PREFLIGHT_DEFAULT_UDP_PORT = 1799;

/** Returns a normalized request or null. Hostnames are restricted to a conservative charset. */
export function validateConnectionPreflightRequest(
  raw: unknown,
): ConnectionPreflightRequest | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.protocol !== 'string' || !isMeshProtocol(r.protocol)) return null;
  if (typeof r.transport !== 'string') return null;
  if (!(PREFLIGHT_TRANSPORTS as readonly string[]).includes(r.transport)) return null;
  const transport = r.transport as PreflightTransport;

  let host: string | undefined;
  if (r.host !== undefined) {
    if (typeof r.host !== 'string') return null;
    const trimmed = r.host.trim();
    if (trimmed.length > 0) {
      if (trimmed.length > HOST_MAX_CHARS || !HOST_RE.test(trimmed)) return null;
      host = trimmed;
    }
  }

  let port: number | undefined;
  if (r.port !== undefined && r.port !== null && r.port !== '') {
    if (typeof r.port !== 'number' && typeof r.port !== 'string') return null;
    port = clampTcpPort(r.port, 0) || undefined;
  }

  return {
    protocol: r.protocol,
    transport,
    ...(host !== undefined ? { host } : {}),
    ...(port !== undefined ? { port } : {}),
  };
}
