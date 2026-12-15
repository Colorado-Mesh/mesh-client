import dgram from 'node:dgram';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';

import type { IpcMainInvokeEvent } from 'electron';

import {
  CONNECTION_PREFLIGHT_CHANNEL,
  type ConnectionPreflightReport,
  type ConnectionPreflightRequest,
  type ConnectionPreflightResult,
  PREFLIGHT_DEFAULT_UDP_PORT,
  PREFLIGHT_SERIAL_GROUPS,
  PREFLIGHT_SIBLING_TCP_PORTS,
  type PreflightCheck,
  type PreflightTransport,
  validateConnectionPreflightRequest,
} from '../../shared/connectionPreflight';
import type { LocalInterfaceAddress } from '../../shared/localSubnetMatch';
import { isSubnetLiteralCheckable } from '../../shared/localSubnetMatch';
import type { MeshProtocol } from '../../shared/meshProtocol';
import { logCaughtDebug } from '../caughtDebugLog';
import { evaluateSubnetMismatchForHost, listLocalInterfaceAddresses } from '../localSubnetWarn';
import { sanitizeLogMessage } from '../sanitize-log-message';

/**
 * Read-only connection preflight IPC. Ships as sibling `connection-preflight-handlers.js`
 * (outside the measured index.js budget). Probes are injected so unit tests never touch the
 * real OS, network, or sockets.
 */
export const CONNECTION_PREFLIGHT_IPC_CHANNELS = [CONNECTION_PREFLIGHT_CHANNEL] as const;

export const PREFLIGHT_TCP_TIMEOUT_MS = 1_500;
const PREFLIGHT_DNS_TIMEOUT_MS = 2_000;

export type TcpProbeOutcome = 'open' | 'refused' | 'timeout' | 'error';

export interface ConnectionPreflightProbes {
  platform: string;
  env: NodeJS.ProcessEnv;
  /** Device paths that look like USB serial adapters. */
  listSerialDevices: () => string[];
  /** True when the current process can read and write the device node. */
  canReadWrite: (devicePath: string) => boolean;
  /** Resolves when the host name resolves; rejects otherwise. */
  lookupHost: (host: string) => Promise<void>;
  probeTcp: (host: string, port: number, timeoutMs: number) => Promise<TcpProbeOutcome>;
  /** `free` when the UDP port can be bound; `in_use` on EADDRINUSE. */
  probeUdpBind: (port: number) => Promise<'free' | 'in_use' | 'error'>;
  /** Names of the groups this process belongs to (Linux). Omitted → group check is skipped. */
  listUserGroups?: () => string[];
  /** True when the path exists (Linux system D-Bus socket). Omitted → D-Bus check is skipped. */
  pathExists?: (target: string) => boolean;
  /** Optional BLE adapter check (wired to the GATT sidecar). Omitted → skipped. */
  probeBleAdapter?: () => Promise<{ ok: boolean; code: string }>;
  /** Local interface addresses for subnet-mismatch checks. Omitted → uses OS defaults. */
  listLocalAddresses?: () => LocalInterfaceAddress[];
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error('timeout'));
    }, ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function defaultPort(protocol: MeshProtocol, transport: PreflightTransport): number | undefined {
  if (transport === 'udp') return PREFLIGHT_DEFAULT_UDP_PORT;
  if (protocol === 'meshtastic' && transport === 'http') return 80;
  if (protocol === 'meshtastic' && transport === 'tcp') return 4403;
  return undefined;
}

function checkSerial(probes: ConnectionPreflightProbes): PreflightCheck {
  if (probes.platform !== 'linux') {
    return { id: 'serial_device_access', status: 'skipped', code: 'not_applicable' };
  }
  const devices = probes.listSerialDevices();
  if (devices.length === 0) {
    return { id: 'serial_device_access', status: 'warn', code: 'no_serial_devices' };
  }
  const readable = devices.filter((d) => probes.canReadWrite(d));
  if (readable.length === 0) {
    return {
      id: 'serial_device_access',
      status: 'fail',
      code: 'serial_device_not_accessible',
      detail: probes.env.FLATPAK_ID ? 'flatpak' : 'dialout',
    };
  }
  return {
    id: 'serial_device_access',
    status: 'ok',
    code: 'serial_device_accessible',
    detail: String(readable.length),
  };
}

/**
 * Linux only, and only worth asking when the device nodes were not accessible: tells a missing
 * group (`usermod -aG dialout`) apart from a Flatpak sandbox or udev rule problem.
 */
function checkSerialGroups(probes: ConnectionPreflightProbes): PreflightCheck | null {
  if (probes.platform !== 'linux' || !probes.listUserGroups) return null;
  if (probes.env.FLATPAK_ID) {
    return { id: 'serial_group_membership', status: 'skipped', code: 'flatpak_sandbox' };
  }
  const groups = probes.listUserGroups();
  const member = PREFLIGHT_SERIAL_GROUPS.filter((g) => groups.includes(g));
  if (member.length > 0) {
    return {
      id: 'serial_group_membership',
      status: 'ok',
      code: 'serial_group_member',
      detail: member.join(','),
    };
  }
  return {
    id: 'serial_group_membership',
    status: 'fail',
    code: 'serial_group_missing',
    detail: PREFLIGHT_SERIAL_GROUPS.join('/'),
  };
}

/** The BlueZ stack is reached over the system D-Bus; no socket means GATT cannot work. */
const LINUX_SYSTEM_DBUS_SOCKET = '/var/run/dbus/system_bus_socket';

function checkLinuxDbus(probes: ConnectionPreflightProbes): PreflightCheck | null {
  if (probes.platform !== 'linux' || !probes.pathExists) return null;
  if (probes.env.DBUS_SYSTEM_BUS_ADDRESS || probes.pathExists(LINUX_SYSTEM_DBUS_SOCKET)) {
    return { id: 'ble_dbus', status: 'ok', code: 'dbus_reachable' };
  }
  return { id: 'ble_dbus', status: 'fail', code: 'dbus_unreachable' };
}

async function checkMdns(
  probes: ConnectionPreflightProbes,
  host: string | undefined,
): Promise<PreflightCheck> {
  if (!host?.toLowerCase().endsWith('.local')) {
    return { id: 'mdns_resolve', status: 'skipped', code: 'not_applicable' };
  }
  try {
    await withTimeout(probes.lookupHost(host), PREFLIGHT_DNS_TIMEOUT_MS);
    return { id: 'mdns_resolve', status: 'ok', code: 'mdns_resolved' };
  } catch (err) {
    logCaughtDebug('connection-preflight mdns lookup', err);
    return {
      id: 'mdns_resolve',
      status: 'fail',
      code: 'mdns_unresolved',
      detail: probes.platform,
    };
  }
}

function checkSubnetMismatch(probes: ConnectionPreflightProbes, host: string): PreflightCheck {
  if (!isSubnetLiteralCheckable(host)) {
    return { id: 'tcp_subnet', status: 'skipped', code: 'not_applicable' };
  }
  let local: LocalInterfaceAddress[];
  try {
    local = probes.listLocalAddresses ? probes.listLocalAddresses() : listLocalInterfaceAddresses();
  } catch (err) {
    logCaughtDebug('connection-preflight subnet mismatch', err);
    return { id: 'tcp_subnet', status: 'skipped', code: 'not_applicable' };
  }
  const mismatch = evaluateSubnetMismatchForHost(host, local);
  if (!mismatch) {
    return { id: 'tcp_subnet', status: 'ok', code: 'tcp_subnet_ok' };
  }
  const detail =
    mismatch.localAddresses.length > 0
      ? `${mismatch.target} vs ${mismatch.localAddresses.join(',')}`
      : mismatch.target;
  return {
    id: 'tcp_subnet',
    status: 'warn',
    code: 'tcp_subnet_mismatch',
    detail,
  };
}

async function checkTcpTarget(
  probes: ConnectionPreflightProbes,
  host: string,
  port: number,
): Promise<PreflightCheck> {
  const outcome = await probes.probeTcp(host, port, PREFLIGHT_TCP_TIMEOUT_MS);
  if (outcome === 'open') {
    return { id: 'tcp_port', status: 'ok', code: 'tcp_port_open', detail: String(port) };
  }
  if (outcome === 'refused') {
    return { id: 'tcp_port', status: 'fail', code: 'tcp_port_refused', detail: String(port) };
  }
  return {
    id: 'tcp_port',
    status: 'fail',
    code: outcome === 'timeout' ? 'tcp_host_unreachable' : 'tcp_connect_error',
    detail: String(port),
  };
}

async function checkSiblingPorts(
  probes: ConnectionPreflightProbes,
  protocol: MeshProtocol,
  host: string,
  chosenPort: number,
): Promise<PreflightCheck | null> {
  const candidates = (PREFLIGHT_SIBLING_TCP_PORTS[protocol] ?? []).filter((p) => p !== chosenPort);
  if (candidates.length === 0) return null;
  const results = await Promise.all(
    candidates.map(async (p) => ({
      port: p,
      outcome: await probes.probeTcp(host, p, PREFLIGHT_TCP_TIMEOUT_MS),
    })),
  );
  const openPorts = results.filter((r) => r.outcome === 'open').map((r) => r.port);
  const closedPorts = results.filter((r) => r.outcome !== 'open').map((r) => r.port);
  return {
    id: 'tcp_sibling_ports',
    status: openPorts.length > 0 ? 'warn' : 'ok',
    code: openPorts.length > 0 ? 'sibling_port_open' : 'no_sibling_port_open',
    openPorts,
    closedPorts,
  };
}

async function checkUdp(probes: ConnectionPreflightProbes, port: number): Promise<PreflightCheck> {
  const outcome = await probes.probeUdpBind(port);
  if (outcome === 'free') {
    return { id: 'udp_port_bind', status: 'ok', code: 'udp_port_free', detail: String(port) };
  }
  if (outcome === 'in_use') {
    // Can be this app's own EXTUDP listener, so the warning is informational.
    return {
      id: 'udp_port_bind',
      status: 'warn',
      code: 'udp_port_in_use',
      detail: String(port),
    };
  }
  return { id: 'udp_port_bind', status: 'skipped', code: 'udp_probe_error', detail: String(port) };
}

async function checkBle(probes: ConnectionPreflightProbes): Promise<PreflightCheck> {
  if (!probes.probeBleAdapter) {
    return { id: 'ble_adapter', status: 'skipped', code: 'not_available' };
  }
  const result = await probes.probeBleAdapter();
  return result.ok
    ? { id: 'ble_adapter', status: 'ok', code: 'ble_adapter_ready' }
    : { id: 'ble_adapter', status: 'fail', code: result.code };
}

/** Runs the applicable read-only probes for one protocol/transport target. */
export async function runConnectionPreflight(
  request: ConnectionPreflightRequest,
  probes: ConnectionPreflightProbes,
  now: () => number = () => Date.now(),
): Promise<ConnectionPreflightReport> {
  const checks: PreflightCheck[] = [];
  const { protocol, transport } = request;
  const port = request.port ?? defaultPort(protocol, transport);

  if (transport === 'serial') {
    const serial = checkSerial(probes);
    checks.push(serial);
    if (serial.status === 'fail') {
      const groups = checkSerialGroups(probes);
      if (groups) checks.push(groups);
    }
  }
  if (transport === 'ble') {
    const dbus = checkLinuxDbus(probes);
    if (dbus) checks.push(dbus);
    checks.push(await checkBle(probes));
  }
  if (transport === 'udp' && port !== undefined) {
    checks.push(await checkUdp(probes, port));
  }
  if ((transport === 'tcp' || transport === 'http' || transport === 'udp') && request.host) {
    if (transport === 'tcp' || transport === 'http') {
      checks.push(await checkMdns(probes, request.host));
    }
    checks.push(checkSubnetMismatch(probes, request.host));
    if ((transport === 'tcp' || transport === 'http') && port !== undefined) {
      const target = await checkTcpTarget(probes, request.host, port);
      checks.push(target);
      // Siblings only explain a closed chosen port; an open one needs no "try port N instead".
      if (target.status !== 'ok') {
        const sibling = await checkSiblingPorts(probes, protocol, request.host, port);
        if (sibling) checks.push(sibling);
      }
    }
  } else if (transport === 'tcp' || transport === 'http') {
    checks.push({ id: 'tcp_port', status: 'skipped', code: 'no_host' });
  }

  return { platform: probes.platform, checkedAt: now(), checks };
}

/** Group names (from `/etc/group` text) for the numeric ids this process belongs to. */
export function userGroupNames(etcGroup: string, gids: readonly number[]): string[] {
  const names: string[] = [];
  for (const line of etcGroup.split('\n')) {
    const [name, , gid] = line.split(':');
    if (name && gid !== undefined && gids.includes(Number(gid))) names.push(name);
  }
  return names;
}

/** Default probes backed by the real OS. Exported for the IPC wiring and for tests of defaults. */
export function createDefaultConnectionPreflightProbes(
  deps: {
    platform?: string;
    env?: NodeJS.ProcessEnv;
    probeBleAdapter?: () => Promise<{ ok: boolean; code: string }>;
  } = {},
): ConnectionPreflightProbes {
  return {
    platform: deps.platform ?? process.platform,
    env: deps.env ?? process.env,
    probeBleAdapter: deps.probeBleAdapter,
    pathExists: (target) => fs.existsSync(target),
    listUserGroups: () => {
      try {
        return userGroupNames(fs.readFileSync('/etc/group', 'utf8'), process.getgroups?.() ?? []);
      } catch (err) {
        logCaughtDebug('connection-preflight list groups', err);
        return [];
      }
    },
    listSerialDevices: () => {
      try {
        return fs
          .readdirSync('/dev')
          .filter((name) => /^tty(ACM|USB)\d+$/.test(name))
          .map((name) => `/dev/${name}`);
      } catch (err) {
        logCaughtDebug('connection-preflight list /dev', err);
        return [];
      }
    },
    canReadWrite: (devicePath) => {
      try {
        fs.accessSync(devicePath, fs.constants.R_OK | fs.constants.W_OK);
        return true;
      } catch (err) {
        logCaughtDebug('connection-preflight serial access', err);
        return false;
      }
    },
    lookupHost: async (host) => {
      await dns.lookup(host);
    },
    probeTcp: (host, port, timeoutMs) =>
      new Promise<TcpProbeOutcome>((resolve) => {
        const socket = net.connect({ host, port });
        let settled = false;
        const finish = (outcome: TcpProbeOutcome): void => {
          if (settled) return;
          settled = true;
          socket.destroy();
          resolve(outcome);
        };
        socket.setTimeout(timeoutMs, () => {
          finish('timeout');
        });
        socket.once('connect', () => {
          finish('open');
        });
        socket.once('error', (err: NodeJS.ErrnoException) => {
          finish(err.code === 'ECONNREFUSED' ? 'refused' : 'error');
        });
      }),
    probeUdpBind: (port) =>
      new Promise((resolve) => {
        const socket = dgram.createSocket('udp4');
        socket.once('error', (err: NodeJS.ErrnoException) => {
          socket.close();
          resolve(err.code === 'EADDRINUSE' ? 'in_use' : 'error');
        });
        socket.bind(port, () => {
          socket.close(() => {
            resolve('free');
          });
        });
      }),
  };
}

export interface ConnectionPreflightIpcDeps {
  ipcMain: {
    handle: (
      channel: string,
      listener: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown,
    ) => void;
  };
  assertIpcSender: (event: IpcMainInvokeEvent, channel: string) => void;
  /** Injected in tests; otherwise real OS probes. */
  createProbes?: () => ConnectionPreflightProbes;
  /** GATT sidecar adapter probe (read-only); omitted → BLE check is skipped. */
  probeBleAdapter?: () => Promise<{ ok: boolean; code: string }>;
  now?: () => number;
}

export function registerConnectionPreflightIpcHandlers(deps: ConnectionPreflightIpcDeps): void {
  const { ipcMain, assertIpcSender } = deps;
  const createProbes =
    deps.createProbes ??
    (() => createDefaultConnectionPreflightProbes({ probeBleAdapter: deps.probeBleAdapter }));
  const now = deps.now ?? (() => Date.now());

  // Literal channel name keeps `check:ipc-contract` able to pair it with the preload.
  ipcMain.handle('connDiag:runPreflight', async (event, raw: unknown) => {
    assertIpcSender(event, 'connDiag:runPreflight');
    const request = validateConnectionPreflightRequest(raw);
    if (!request) {
      return { ok: false, error: 'invalid_request' } satisfies ConnectionPreflightResult;
    }
    try {
      const report = await runConnectionPreflight(request, createProbes(), now);
      return { ok: true, report } satisfies ConnectionPreflightResult;
    } catch (err: unknown) {
      console.debug(
        '[main/ipc/connection-preflight-handlers] %s failed: %s',
        CONNECTION_PREFLIGHT_CHANNEL,
        sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
      );
      return { ok: false, error: 'failed' } satisfies ConnectionPreflightResult;
    }
  });
}
