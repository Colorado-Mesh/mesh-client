import { describe, expect, it, vi } from 'vitest';

import { validateConnectionPreflightRequest } from '../../shared/connectionPreflight';
import { REGISTERED_MESH_PROTOCOLS } from '../../shared/meshProtocol';
import {
  type ConnectionPreflightProbes,
  registerConnectionPreflightIpcHandlers,
  runConnectionPreflight,
  userGroupNames,
} from './connection-preflight-handlers';

function baseProbes(overrides: Partial<ConnectionPreflightProbes> = {}): ConnectionPreflightProbes {
  return {
    platform: 'darwin',
    env: {},
    listSerialDevices: () => [],
    canReadWrite: () => true,
    lookupHost: vi.fn().mockResolvedValue(undefined),
    probeTcp: vi.fn().mockResolvedValue('open'),
    probeUdpBind: vi.fn().mockResolvedValue('free'),
    // Same /24 as fixture hosts (10.0.0.5) so subnet checks stay quiet unless overridden.
    listLocalAddresses: () => [
      { name: 'en0', address: '10.0.0.1', family: 'ipv4' as const, prefixLength: 24 },
    ],
    ...overrides,
  };
}

describe('validateConnectionPreflightRequest', () => {
  it.each(REGISTERED_MESH_PROTOCOLS)('accepts a tcp target for %s', (protocol) => {
    expect(
      validateConnectionPreflightRequest({
        protocol,
        transport: 'tcp',
        host: '10.0.0.5',
        port: 4403,
      }),
    ).toEqual({ protocol, transport: 'tcp', host: '10.0.0.5', port: 4403 });
  });

  it('rejects unknown protocols, transports, and malformed hosts', () => {
    expect(validateConnectionPreflightRequest({ protocol: 'nope', transport: 'tcp' })).toBeNull();
    expect(
      validateConnectionPreflightRequest({ protocol: 'meshcore', transport: 'carrier-pigeon' }),
    ).toBeNull();
    expect(
      validateConnectionPreflightRequest({
        protocol: 'meshcore',
        transport: 'tcp',
        host: 'evil host; rm -rf',
      }),
    ).toBeNull();
    expect(validateConnectionPreflightRequest(null)).toBeNull();
  });

  it('treats a blank host as absent', () => {
    expect(
      validateConnectionPreflightRequest({ protocol: 'meshcom', transport: 'serial', host: '  ' }),
    ).toEqual({ protocol: 'meshcom', transport: 'serial', host: undefined, port: undefined });
  });
});

describe('runConnectionPreflight serial access', () => {
  it('skips serial checks off Linux', async () => {
    const report = await runConnectionPreflight(
      { protocol: 'meshtastic', transport: 'serial' },
      baseProbes({ platform: 'win32' }),
    );
    expect(report.checks).toEqual([
      { id: 'serial_device_access', status: 'skipped', code: 'not_applicable' },
    ]);
  });

  it('warns when no USB serial device is present on Linux', async () => {
    const report = await runConnectionPreflight(
      { protocol: 'meshtastic', transport: 'serial' },
      baseProbes({ platform: 'linux' }),
    );
    expect(report.checks[0]).toMatchObject({ status: 'warn', code: 'no_serial_devices' });
  });

  it('fails with the dialout hint when devices exist but cannot be opened', async () => {
    const report = await runConnectionPreflight(
      { protocol: 'meshcore', transport: 'serial' },
      baseProbes({
        platform: 'linux',
        listSerialDevices: () => ['/dev/ttyACM0'],
        canReadWrite: () => false,
      }),
    );
    expect(report.checks[0]).toMatchObject({
      status: 'fail',
      code: 'serial_device_not_accessible',
      detail: 'dialout',
    });
  });

  it('uses the flatpak hint inside a Flatpak sandbox', async () => {
    const report = await runConnectionPreflight(
      { protocol: 'meshcore', transport: 'serial' },
      baseProbes({
        platform: 'linux',
        env: { FLATPAK_ID: 'org.coloradomesh.MeshClient' },
        listSerialDevices: () => ['/dev/ttyUSB0'],
        canReadWrite: () => false,
      }),
    );
    expect(report.checks[0]).toMatchObject({ detail: 'flatpak' });
  });
});

describe('runConnectionPreflight network targets', () => {
  it.each(REGISTERED_MESH_PROTOCOLS)('reports an open port for %s', async (protocol) => {
    const report = await runConnectionPreflight(
      { protocol, transport: 'tcp', host: '10.0.0.5', port: 9000 },
      baseProbes(),
    );
    expect(report.checks.find((c) => c.id === 'tcp_port')).toMatchObject({
      status: 'ok',
      code: 'tcp_port_open',
      detail: '9000',
    });
  });

  it('fails with a refused code when the port rejects the connection', async () => {
    const report = await runConnectionPreflight(
      { protocol: 'meshcore', transport: 'tcp', host: '10.0.0.5', port: 5000 },
      baseProbes({ probeTcp: vi.fn().mockResolvedValue('refused') }),
    );
    expect(report.checks.find((c) => c.id === 'tcp_port')).toMatchObject({
      status: 'fail',
      code: 'tcp_port_refused',
    });
  });

  it('maps a timeout to host unreachable', async () => {
    const report = await runConnectionPreflight(
      { protocol: 'meshcore', transport: 'tcp', host: '10.0.0.5', port: 5000 },
      baseProbes({ probeTcp: vi.fn().mockResolvedValue('timeout') }),
    );
    expect(report.checks.find((c) => c.id === 'tcp_port')).toMatchObject({
      code: 'tcp_host_unreachable',
    });
  });

  it('warns when the radio IP is outside every local prefix', async () => {
    const report = await runConnectionPreflight(
      { protocol: 'meshcore', transport: 'tcp', host: '192.168.1.172', port: 5000 },
      baseProbes({
        listLocalAddresses: () => [
          { name: 'en0', address: '192.168.7.92', family: 'ipv4', prefixLength: 22 },
        ],
      }),
    );
    expect(report.checks.find((c) => c.id === 'tcp_subnet')).toMatchObject({
      status: 'warn',
      code: 'tcp_subnet_mismatch',
      detail: '192.168.1.172 vs 192.168.7.92',
    });
  });

  it('reports tcp_subnet_ok when the radio is on a local prefix', async () => {
    const report = await runConnectionPreflight(
      { protocol: 'meshcore', transport: 'tcp', host: '10.0.0.5', port: 5000 },
      baseProbes(),
    );
    expect(report.checks.find((c) => c.id === 'tcp_subnet')).toMatchObject({
      status: 'ok',
      code: 'tcp_subnet_ok',
    });
  });

  it('skips the subnet check without failing preflight when local interface listing throws', async () => {
    const report = await runConnectionPreflight(
      { protocol: 'meshcore', transport: 'tcp', host: '10.0.0.5', port: 5000 },
      baseProbes({
        listLocalAddresses: () => {
          throw new Error('ENXIO');
        },
      }),
    );
    expect(report.checks.find((c) => c.id === 'tcp_subnet')).toEqual({
      id: 'tcp_subnet',
      status: 'skipped',
      code: 'not_applicable',
    });
    expect(report.checks.find((c) => c.id === 'tcp_port')).toMatchObject({ status: 'ok' });
  });

  it('skips tcp_subnet for hostnames that cannot be prefix-checked', async () => {
    const report = await runConnectionPreflight(
      { protocol: 'meshcore', transport: 'tcp', host: 'meshcore.local', port: 5000 },
      baseProbes(),
    );
    expect(report.checks.find((c) => c.id === 'tcp_subnet')).toMatchObject({
      status: 'skipped',
      code: 'not_applicable',
    });
  });

  it('suggests a sibling Meshtastic port when the chosen one is closed', async () => {
    const probeTcp = vi.fn((_h: string, port: number) =>
      Promise.resolve(port === 80 ? ('open' as const) : ('refused' as const)),
    );
    const report = await runConnectionPreflight(
      { protocol: 'meshtastic', transport: 'tcp', host: '10.0.0.5', port: 4403 },
      baseProbes({ probeTcp }),
    );
    expect(report.checks.find((c) => c.id === 'tcp_sibling_ports')).toMatchObject({
      status: 'warn',
      code: 'sibling_port_open',
      openPorts: [80],
    });
  });

  it('does not suggest a sibling port when the chosen port is open too', async () => {
    const probeTcp = vi.fn(() => Promise.resolve('open' as const));
    const report = await runConnectionPreflight(
      { protocol: 'meshtastic', transport: 'tcp', host: '10.0.0.5', port: 4403 },
      baseProbes({ probeTcp }),
    );
    expect(report.checks.find((c) => c.id === 'tcp_port')).toMatchObject({ status: 'ok' });
    expect(report.checks.find((c) => c.id === 'tcp_sibling_ports')).toBeUndefined();
    expect(probeTcp).toHaveBeenCalledTimes(1);
  });

  it('flags a .local host that does not resolve', async () => {
    const report = await runConnectionPreflight(
      { protocol: 'meshtastic', transport: 'http', host: 'meshtastic.local' },
      baseProbes({
        platform: 'win32',
        lookupHost: vi.fn().mockRejectedValue(new Error('ENOTFOUND')),
      }),
    );
    expect(report.checks.find((c) => c.id === 'mdns_resolve')).toMatchObject({
      status: 'fail',
      code: 'mdns_unresolved',
      detail: 'win32',
    });
  });

  it('skips the mDNS check for plain IP hosts', async () => {
    const report = await runConnectionPreflight(
      { protocol: 'meshtastic', transport: 'http', host: '192.168.1.20' },
      baseProbes(),
    );
    expect(report.checks.find((c) => c.id === 'mdns_resolve')).toMatchObject({ status: 'skipped' });
  });
});

describe('runConnectionPreflight UDP and BLE', () => {
  it('warns that EXTUDP port 1799 is in use (possibly by this app)', async () => {
    const report = await runConnectionPreflight(
      { protocol: 'meshcom', transport: 'udp' },
      baseProbes({ probeUdpBind: vi.fn().mockResolvedValue('in_use') }),
    );
    expect(report.checks[0]).toMatchObject({
      id: 'udp_port_bind',
      status: 'warn',
      code: 'udp_port_in_use',
      detail: '1799',
    });
  });

  it('reports BLE readiness from the injected sidecar probe', async () => {
    const report = await runConnectionPreflight(
      { protocol: 'meshtastic', transport: 'ble' },
      baseProbes({
        probeBleAdapter: vi.fn().mockResolvedValue({ ok: false, code: 'adapter_missing' }),
      }),
    );
    expect(report.checks[0]).toEqual({
      id: 'ble_adapter',
      status: 'fail',
      code: 'adapter_missing',
    });
  });

  it('skips BLE when no adapter probe is wired', async () => {
    const report = await runConnectionPreflight(
      { protocol: 'meshcore', transport: 'ble' },
      baseProbes(),
    );
    expect(report.checks[0]).toMatchObject({ status: 'skipped', code: 'not_available' });
  });
});

describe('registerConnectionPreflightIpcHandlers', () => {
  function setup(probes: ConnectionPreflightProbes = baseProbes()) {
    const handlers = new Map<string, (...args: unknown[]) => unknown>();
    const assertIpcSender = vi.fn();
    registerConnectionPreflightIpcHandlers({
      ipcMain: {
        handle: (channel, listener) => {
          handlers.set(channel, listener as (...args: unknown[]) => unknown);
        },
      },
      assertIpcSender,
      createProbes: () => probes,
      now: () => 1_700_000_000_000,
    });
    const invoke = handlers.get('connDiag:runPreflight');
    if (!invoke) throw new Error('handler not registered');
    return { invoke, assertIpcSender };
  }

  it('checks the sender and returns a report for a valid request', async () => {
    const { invoke, assertIpcSender } = setup();
    const result = await invoke(
      {},
      {
        protocol: 'meshcore',
        transport: 'tcp',
        host: '10.0.0.5',
        port: 5000,
      },
    );
    expect(assertIpcSender).toHaveBeenCalledWith({}, 'connDiag:runPreflight');
    expect(result).toMatchObject({ ok: true, report: { checkedAt: 1_700_000_000_000 } });
  });

  it('rejects invalid requests without running probes', async () => {
    const probes = baseProbes();
    const { invoke } = setup(probes);
    const result = await invoke({}, { protocol: 'bogus', transport: 'tcp' });
    expect(result).toEqual({ ok: false, error: 'invalid_request' });
    expect(probes.probeTcp).not.toHaveBeenCalled();
  });

  it('returns a generic failure when a probe throws', async () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    const { invoke } = setup(
      baseProbes({ probeTcp: vi.fn().mockRejectedValue(new Error('boom')) }),
    );
    const result = await invoke(
      {},
      {
        protocol: 'meshtastic',
        transport: 'http',
        host: '10.0.0.5',
        port: 80,
      },
    );
    expect(result).toEqual({ ok: false, error: 'failed' });
    expect(debug).toHaveBeenCalled();
    debug.mockRestore();
  });
});

describe('runConnectionPreflight Linux serial groups and BLE D-Bus', () => {
  const noAccess = { listSerialDevices: () => ['/dev/ttyACM0'], canReadWrite: () => false };

  it('explains a missing serial group when the device nodes are not accessible', async () => {
    const report = await runConnectionPreflight(
      { protocol: 'meshtastic', transport: 'serial' },
      baseProbes({ platform: 'linux', ...noAccess, listUserGroups: () => ['users', 'wheel'] }),
    );
    expect(report.checks.map((c) => `${c.id}:${c.code}`)).toEqual([
      'serial_device_access:serial_device_not_accessible',
      'serial_group_membership:serial_group_missing',
    ]);
  });

  it('reports group membership when the user is already in dialout', async () => {
    const report = await runConnectionPreflight(
      { protocol: 'meshcom', transport: 'serial' },
      baseProbes({ platform: 'linux', ...noAccess, listUserGroups: () => ['dialout'] }),
    );
    expect(report.checks[1]).toMatchObject({
      id: 'serial_group_membership',
      status: 'ok',
      code: 'serial_group_member',
      detail: 'dialout',
    });
  });

  it('does not blame groups inside a Flatpak sandbox', async () => {
    const report = await runConnectionPreflight(
      { protocol: 'meshcore', transport: 'serial' },
      baseProbes({
        platform: 'linux',
        env: { FLATPAK_ID: 'org.coloradomesh.MeshClient' },
        ...noAccess,
        listUserGroups: () => [],
      }),
    );
    expect(report.checks[1]).toMatchObject({ status: 'skipped', code: 'flatpak_sandbox' });
  });

  it('skips the group check when serial access works', async () => {
    const listUserGroups = vi.fn(() => []);
    const report = await runConnectionPreflight(
      { protocol: 'meshtastic', transport: 'serial' },
      baseProbes({
        platform: 'linux',
        listSerialDevices: () => ['/dev/ttyACM0'],
        canReadWrite: () => true,
        listUserGroups,
      }),
    );
    expect(report.checks).toHaveLength(1);
    expect(listUserGroups).not.toHaveBeenCalled();
  });

  it('checks the system D-Bus socket for Linux BLE and warns when it is missing', async () => {
    const missing = await runConnectionPreflight(
      { protocol: 'meshtastic', transport: 'ble' },
      baseProbes({ platform: 'linux', pathExists: () => false }),
    );
    expect(missing.checks[0]).toMatchObject({
      id: 'ble_dbus',
      status: 'fail',
      code: 'dbus_unreachable',
    });
    const present = await runConnectionPreflight(
      { protocol: 'meshtastic', transport: 'ble' },
      baseProbes({ platform: 'linux', pathExists: () => true }),
    );
    expect(present.checks[0]).toMatchObject({ id: 'ble_dbus', status: 'ok' });
  });

  it.each(['darwin', 'win32'])('never runs Linux-only checks on %s', async (platform) => {
    const serial = await runConnectionPreflight(
      { protocol: 'meshcore', transport: 'serial' },
      baseProbes({ platform, listUserGroups: vi.fn(() => []) }),
    );
    expect(serial.checks.map((c) => c.id)).toEqual(['serial_device_access']);
    const ble = await runConnectionPreflight(
      { protocol: 'meshcore', transport: 'ble' },
      baseProbes({ platform, pathExists: vi.fn(() => false) }),
    );
    expect(ble.checks.map((c) => c.id)).toEqual(['ble_adapter']);
  });
});

describe('userGroupNames', () => {
  it('maps numeric group ids to names from /etc/group text', () => {
    const etcGroup = 'root:x:0:\ndialout:x:20:joey\nusers:x:100:\n';
    expect(userGroupNames(etcGroup, [20, 100])).toEqual(['dialout', 'users']);
    expect(userGroupNames(etcGroup, [999])).toEqual([]);
    expect(userGroupNames('', [0])).toEqual([]);
  });
});
