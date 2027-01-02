/**
 * A connect or auto-reconnect that was already replaced can still end long afterwards (a TCP open to
 * an unreachable radio ends after 10 s). That must not take down the connect the user made since.
 */
import type { MeshDevice } from '@meshtastic/core';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';

import { MESH_PROFILE_DEFAULT_ID } from '@/shared/meshProfileIdentityIds';

import * as connection from '../lib/connection';
import { connectionDriver } from '../lib/drivers/ConnectionDriver';
import { getIdentityIdForProtocol } from '../lib/identityByProtocol';
import { setMeshProfileState } from '../lib/meshProfiles/meshProfileStore';
import { ensureOfflineProtocolIdentities } from '../lib/offlineProtocolIdentities';
import { BLE_ADAPTER_LEASE_RELEASED_EVENT } from '../lib/reticulum/reticulumBleAdapterLease';
import { setReticulumBleBondDesyncActive } from '../lib/reticulum/reticulumBleBondDesync';
import {
  closeSlowly,
  type FakeUsbLink,
  fakeUsbLink,
  fakeUsbPort,
  leaveUsbPortOpen,
  otherProtocolConnects,
} from '../lib/serialClaimTestHelpers';
import { getRegisteredSerialDisconnectTargets } from '../lib/serialDisconnectRouter';
import { getSerialOpenHold, publishSerialOpenHold } from '../lib/serialPortClaim';
import { TransportHttpIpc } from '../lib/transportHttpIpc';
import { TransportSidecarGatt } from '../lib/transportSidecarGatt';
import { TransportTcpIpc } from '../lib/transportTcpIpc';
import { resetWindowsBleReconnectSkipState } from '../lib/windowsBlePairing';
import { useMeshtasticRuntime } from '../runtime/useMeshtasticRuntime';
import { getConnection } from '../stores/connectionStore';
import { usePowerRecovery } from './usePowerRecovery';
import { useProtocolConnect, useProtocolDisconnect } from './useProtocolConnection';

vi.mock('../lib/connection', () => ({
  createBleConnection: vi.fn(),
  createConnection: vi.fn(),
  getBlePeripheralIdFromMeshTransport: vi.fn().mockReturnValue(null),
  getSerialPortFromMeshTransport: vi.fn().mockReturnValue(null),
  reconnectSerial: vi.fn(),
  safeDisconnect: vi.fn().mockResolvedValue(undefined),
}));

const DEVICE_CONFIGURED = 7;

/** Reports itself configured when the app asks for its configuration. */
function radio(): MeshDevice {
  const statusListeners = new Set<(status: number) => void>();
  const events = new Proxy({} as MeshDevice['events'], {
    get: (_target, name) => ({
      subscribe: (cb: (status: number) => void) => {
        if (name !== 'onDeviceStatus') return () => {};
        statusListeners.add(cb);
        return () => statusListeners.delete(cb);
      },
    }),
  });
  const configure = () => {
    for (const cb of [...statusListeners]) cb(DEVICE_CONFIGURED);
    return Promise.resolve();
  };
  return { configure, complete: vi.fn(), events, transport: {} } as unknown as MeshDevice;
}

interface Open {
  succeed: (device: MeshDevice) => void;
  fail: (err: Error) => void;
}

describe('useMeshtasticRuntime when a connect is replaced', () => {
  /** Opens the app has asked for and that have not ended, by address. */
  let opens: Map<string, Open>;
  let gattDisconnected: (sessionId: string) => void;
  let consoleSpies: MockInstance[];

  function openPending(address: string): Promise<MeshDevice> {
    return new Promise((resolve, reject) => {
      opens.set(address, { succeed: resolve, fail: reject });
    });
  }

  beforeEach(() => {
    opens = new Map();
    gattDisconnected = () => {};
    consoleSpies = [
      vi.spyOn(console, 'error').mockImplementation(() => {}),
      vi.spyOn(console, 'warn').mockImplementation(() => {}),
    ];
    vi.mocked(connection.safeDisconnect).mockClear();
    vi.mocked(connection.createConnection).mockImplementation((_type, host) =>
      openPending(host ?? ''),
    );
    vi.mocked(connection.createBleConnection).mockImplementation((id) => openPending(id ?? ''));
    vi.mocked(window.electronAPI.onGattDisconnected).mockImplementation((cb) => {
      gattDisconnected = cb as typeof gattDisconnected;
      return () => {};
    });
  });

  afterEach(() => {
    for (const spy of consoleSpies) spy.mockRestore();
    vi.mocked(window.electronAPI.onGattDisconnected)
      .mockReset()
      .mockReturnValue(() => {});
  });

  function mount() {
    return renderHook(() => ({
      runtime: useMeshtasticRuntime(),
      panelConnect: useProtocolConnect(),
      panelDisconnect: useProtocolDisconnect(),
    }));
  }
  type App = ReturnType<typeof mount>['result'];

  async function start(connect: () => Promise<void>): Promise<() => string> {
    let settled = 'pending';
    await act(async () => {
      void connect().then(
        () => (settled = 'connected'),
        (e: unknown) => (settled = `failed: ${String(e)}`),
      );
      await Promise.resolve();
    });
    return () => settled;
  }

  async function openStarted(address: string): Promise<Open> {
    await waitFor(() => {
      expect(opens.has(address)).toBe(true);
    });
    return opens.get(address)!;
  }

  it.each([
    [
      'the connection panel',
      (app: App, host: string) => app.current.panelConnect('meshtastic', 'tcp', host),
    ],
    ['a direct connect', (app: App, host: string) => app.current.runtime.connect('tcp', host)],
    [
      'an automatic connect',
      (app: App, host: string) => app.current.runtime.connectAutomatic('tcp', host),
    ],
  ])('keeps the newer radio when the cancelled one fails later: %s', async (_name, connectTo) => {
    const { result: app, unmount } = mount();
    const first = await start(() => connectTo(app, '10.0.0.7'));
    const unreachable = await openStarted('10.0.0.7');
    await act(async () => {
      await app.current.panelDisconnect('meshtastic');
    });
    const second = await start(() => connectTo(app, '10.0.0.8'));

    await act(async () => {
      unreachable.fail(new Error('connection timeout'));
      await Promise.resolve();
    });
    const device = radio();
    (await openStarted('10.0.0.8')).succeed(device);
    await waitFor(() => {
      expect(second()).not.toBe('pending');
    });

    expect({ first: first(), second: second() }).toEqual({
      first: 'failed: Error: connection timeout',
      second: 'connected',
    });
    expect(app.current.runtime.state.status).toBe('configured');
    expect(connectionDriver.findTransportIdForHandle(device)).not.toBeNull();
    expect(connection.safeDisconnect).not.toHaveBeenCalledWith(device);

    await act(async () => {
      await app.current.panelDisconnect('meshtastic');
    });
    unmount();
  });

  it.each(
    [
      {
        name: 'a direct connect',
        connectFirst: (app: App) => app.current.runtime.connect('ble', undefined, 'aa:aa'),
      },
      {
        name: 'an automatic connect',
        connectFirst: (app: App) =>
          app.current.runtime.connectAutomatic('ble', undefined, undefined, 'aa:aa'),
      },
    ].flatMap((first) => [
      { ...first, order: 'before' },
      { ...first, order: 'after' },
    ]),
  )(
    'leaves a Bluetooth loss $order the failure to the connect that replaced $name',
    async ({ connectFirst, order }) => {
      const { result: app, unmount } = mount();
      await start(() => connectFirst(app));
      const unreachable = await openStarted('aa:aa');
      const second = await start(() => app.current.runtime.connect('ble', undefined, 'bb:bb'));

      const report = () =>
        act(async () => {
          gattDisconnected('meshtastic');
          await Promise.resolve();
        });
      if (order === 'before') await report();
      await act(async () => {
        unreachable.fail(new Error('connection timeout'));
        await Promise.resolve();
      });
      const newer = await openStarted('bb:bb');
      if (order === 'after') await report();
      newer.succeed(radio());
      await waitFor(() => {
        expect(second()).not.toBe('pending');
      });

      expect(second()).toBe('connected');
      expect(app.current.runtime.state.status).toBe('configured');

      await act(async () => {
        await app.current.panelDisconnect('meshtastic');
      });
      unmount();
    },
  );

  it('still reports a failed connect when only a sleep came in between', async () => {
    const { result: app, unmount } = mount();
    const first = await start(() => app.current.panelConnect('meshtastic', 'tcp', '10.0.0.7'));
    const unreachable = await openStarted('10.0.0.7');
    act(() => {
      app.current.runtime.onPowerSuspend?.();
    });

    await act(async () => {
      unreachable.fail(new Error('connection timeout'));
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(first()).not.toBe('pending');
    });

    expect(app.current.runtime.state.status).toBe('disconnected');
    unmount();
  });
});

const DEVICE_CONNECTED = 5;

/** A step that ends when the test says so. */
function pendingStep() {
  let succeed!: () => void;
  let fail!: (e: Error) => void;
  const promise = new Promise<void>((resolve, reject) => {
    succeed = resolve;
    fail = reject;
  });
  return { promise, succeed, fail };
}

type LinkType = 'tcp' | 'http' | 'ble';

/** A radio on a real link object, so closing or dropping it does what it does in the app. */
class LinkedRadio {
  private readonly statusListeners = new Set<(status: number) => void>();
  readonly configure = vi.fn(() => {
    this.report(DEVICE_CONFIGURED);
    return Promise.resolve();
  });
  readonly complete = vi.fn();
  readonly heartbeat = vi.fn(() => Promise.resolve(0));
  readonly getMetadata = vi.fn(() => Promise.resolve(0));
  readonly getConfig = vi.fn(() => Promise.resolve(0));
  readonly transport: FakeUsbLink | TransportHttpIpc | TransportSidecarGatt | TransportTcpIpc;
  readonly events: MeshDevice['events'];

  constructor(type: LinkType | SerialPort, address: string) {
    if (typeof type === 'object') this.transport = fakeUsbLink(type);
    else if (type === 'ble') this.transport = new TransportSidecarGatt('meshtastic');
    else if (type === 'http') this.transport = new TransportHttpIpc(address, false);
    else this.transport = new TransportTcpIpc(address, 4403);
    this.events = new Proxy({} as MeshDevice['events'], {
      get: (_target, name) => ({
        subscribe: (cb: (status: number) => void) => {
          if (name !== 'onDeviceStatus') return () => {};
          this.statusListeners.add(cb);
          return () => this.statusListeners.delete(cb);
        },
        /** It sends packets all the time. */
        one: (cb: () => void) => {
          queueMicrotask(cb);
        },
      }),
    });
  }

  report(status: number): void {
    for (const cb of [...this.statusListeners]) cb(status);
  }

  get device(): MeshDevice {
    return this as unknown as MeshDevice;
  }
}

describe('useMeshtasticRuntime when an older open ends after the newer connect started', () => {
  /** What main has open. It keeps one session of each kind for Meshtastic, whatever the address. */
  let links: Record<LinkType, string | null>;
  /** Opens that have started, in order. The driver runs them one at a time. */
  let opens: {
    address: string;
    settled: boolean;
    succeed: () => LinkedRadio;
    fail: () => void;
  }[];
  let bleClosed: Set<(sessionId: string) => void>;
  let tcpClosed: Set<() => void>;
  /** Pending while the app is still closing a link. */
  let closing: ReturnType<typeof pendingStep>;
  let spies: MockInstance[];
  let driverConnect: MockInstance<typeof connectionDriver.connect>;
  let app: App;
  let unmount: (() => void) | undefined;

  function mount() {
    return renderHook(() => ({
      runtime: useMeshtasticRuntime(),
      panelConnect: useProtocolConnect(),
      panelDisconnect: useProtocolDisconnect(),
    }));
  }
  type App = ReturnType<typeof mount>['result'];

  /** Bluetooth reports every link that ends (`gatt-sidecar-proxy.ts`), also when the app closed it. */
  function endBle(): void {
    if (links.ble === null) return;
    links.ble = null;
    setTimeout(() => {
      for (const cb of [...bleClosed]) cb('meshtastic');
    }, 1);
  }

  function open(type: LinkType, address: string): Promise<MeshDevice> {
    // A new link replaces the one main had. `tcp-bridge.ts` says nothing about that.
    if (type === 'ble') endBle();
    else links[type] = null;
    return new Promise((resolve, reject) => {
      const entry = {
        address,
        settled: false,
        succeed: () => {
          entry.settled = true;
          links[type] = address;
          const linked = new LinkedRadio(type, address);
          resolve(linked.device);
          return linked;
        },
        fail: () => {
          entry.settled = true;
          reject(new Error('connection timeout'));
        },
      };
      opens.push(entry);
    });
  }

  /** USB radios open at once, each on its own port. */
  let usbRadios: { port: SerialPort; linked: LinkedRadio }[];
  async function openUsb(): Promise<MeshDevice> {
    const port = fakeUsbPort();
    await port.open({ baudRate: 115200 });
    publishSerialOpenHold('meshtastic', port);
    const linked = new LinkedRadio(port, '');
    usbRadios.push({ port, linked });
    return linked.device;
  }

  beforeEach(() => {
    usbRadios = [];
    links = { tcp: null, http: null, ble: null };
    opens = [];
    bleClosed = new Set();
    tcpClosed = new Set();
    closing = pendingStep();
    closing.succeed();
    const api = window.electronAPI;
    vi.mocked(connection.createConnection).mockImplementation((type, host) =>
      type === 'serial' ? openUsb() : open(type as LinkType, host ?? ''),
    );
    vi.mocked(connection.createBleConnection).mockImplementation((id) => open('ble', id ?? ''));
    vi.mocked(connection.safeDisconnect)
      .mockReset()
      .mockImplementation(async (device) => {
        await closing.promise;
        await (device.transport as { disconnect?: () => Promise<void> }).disconnect?.();
      });
    spies = [
      vi.spyOn(console, 'error').mockImplementation(() => {}),
      vi.spyOn(console, 'warn').mockImplementation(() => {}),
      vi.spyOn(api.meshtastic.tcp, 'disconnect').mockImplementation(() => {
        links.tcp = null;
        return Promise.resolve();
      }),
      vi.spyOn(api.meshtastic.tcp, 'onDisconnected').mockImplementation((cb) => {
        tcpClosed.add(cb);
        return () => tcpClosed.delete(cb);
      }),
      vi.spyOn(api.http, 'disconnect').mockImplementation(() => {
        links.http = null;
        return Promise.resolve();
      }),
      vi.spyOn(api, 'disconnectGatt').mockImplementation(() => {
        endBle();
        return Promise.resolve();
      }),
      vi
        .spyOn(api, 'isGattConnected')
        .mockImplementation(() => Promise.resolve(links.ble !== null)),
      vi.spyOn(api, 'onGattDisconnected').mockImplementation((cb) => {
        bleClosed.add(cb as (sessionId: string) => void);
        return () => bleClosed.delete(cb as (sessionId: string) => void);
      }),
    ];
    driverConnect = vi.spyOn(connectionDriver, 'connect');
    // As in the app: every radio of the loaded mesh profile is on one identity.
    ensureOfflineProtocolIdentities();
    setMeshProfileState({ activeProfileId: MESH_PROFILE_DEFAULT_ID, loaded: true });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const rendered = mount();
    app = rendered.result;
    unmount = rendered.unmount;
  });

  afterEach(async () => {
    // The driver's lifecycle gate is app-wide: an open or close that never ends would hold it.
    closing.succeed();
    for (let i = 0; i < 5; i++) {
      for (const entry of opens) if (!entry.settled) entry.fail();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });
    }
    await act(async () => {
      await app.current.panelDisconnect('meshtastic');
      await vi.advanceTimersByTimeAsync(10_000);
    });
    unmount?.();
    vi.useRealTimers();
    setMeshProfileState({ activeProfileId: null, loaded: false });
    driverConnect.mockRestore();
    for (const spy of spies) spy.mockRestore();
    localStorage.clear();
  });

  async function advance(ms: number): Promise<void> {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  }

  async function runUntil(done: () => boolean, seconds = 60): Promise<void> {
    for (let i = 0; i < seconds * 4 && !done(); i++) await advance(250);
    expect(done()).toBe(true);
  }

  /** Waits for the nth open (1 is the first) and returns it, still pending. */
  async function openNumber(nth: number, address: string): Promise<(typeof opens)[number]> {
    await runUntil(() => opens.length >= nth);
    expect(opens[nth - 1].address).toBe(address);
    return opens[nth - 1];
  }

  const connectVia = {
    'the connection panel': (type: LinkType | 'serial', address: string) =>
      app.current.panelConnect(
        'meshtastic',
        type,
        type === 'ble' ? undefined : address,
        type === 'ble' ? address : undefined,
      ),
    'a direct connect': (type: LinkType | 'serial', address: string) =>
      app.current.runtime.connect(
        type,
        type === 'ble' ? undefined : address,
        type === 'ble' ? address : undefined,
      ),
    'an automatic connect': (type: LinkType | 'serial', address: string) =>
      app.current.runtime.connectAutomatic(
        type,
        type === 'ble' ? undefined : address,
        undefined,
        type === 'ble' ? address : undefined,
      ),
  };
  type ConnectPath = keyof typeof connectVia;
  const paths = Object.keys(connectVia) as ConnectPath[];

  /** The user picks a radio. Returns how the connect has settled so far. */
  async function pick(
    type: LinkType | 'serial',
    address: string,
    via: ConnectPath = 'the connection panel',
  ): Promise<() => string> {
    let settled = 'pending';
    await act(async () => {
      void connectVia[via](type, address).then(
        () => (settled = 'connected'),
        (e: unknown) => (settled = `failed: ${String(e)}`),
      );
      await vi.advanceTimersByTimeAsync(0);
    });
    return () => settled;
  }

  async function cancel(): Promise<void> {
    await act(async () => {
      await app.current.panelDisconnect('meshtastic');
    });
  }

  /** The first radio the user picks is in use. */
  async function inUse(type: LinkType, address: string): Promise<LinkedRadio> {
    const first = await pick(type, address);
    const linked = (await openNumber(1, address)).succeed();
    await runUntil(() => first() !== 'pending');
    expect(app.current.runtime.state.status).toBe('configured');
    return linked;
  }

  function loseLink(type: LinkType): void {
    links[type] = null;
    act(() => {
      if (type === 'ble') for (const cb of [...bleClosed]) cb('meshtastic');
      else for (const cb of [...tcpClosed]) cb();
    });
  }

  /** The radio at `address` is in use, loses its link, and the app starts to open it again. */
  async function reconnectOpening(
    type: LinkType,
    address: string,
  ): Promise<(typeof opens)[number]> {
    await inUse(type, address);
    loseLink(type);
    return openNumber(2, address);
  }

  /** Chat takes the oldest link of the radio's identity, so a dead one left behind gets it all. */
  function isUsedForSending(linked: LinkedRadio): boolean {
    const slot = connectionDriver.getSlot(
      connectionDriver.findTransportIdForHandle(linked.device) ?? '',
    );
    return slot !== undefined && connectionDriver.getHandle(slot.identityId) === linked.device;
  }

  /** `radio` is set up, is the only link main has open, is what the app listens to, and stays so. */
  async function expectOnlyLink(
    settled: () => string,
    linked: LinkedRadio,
    link: Partial<Record<LinkType, string>>,
  ): Promise<void> {
    await runUntil(() => settled() !== 'pending');
    await advance(5_000);
    const state = () => ({
      connect: settled(),
      status: app.current.runtime.state.status,
      links,
      getsMessages: isUsedForSending(linked),
      setUps: linked.configure.mock.calls.length,
    });
    const expected = {
      connect: 'connected',
      status: 'configured',
      links: { tcp: null, http: null, ble: null, ...link },
      getsMessages: true,
      setUps: 1,
    };
    expect(state()).toEqual(expected);
    const opened = opens.length;
    await advance(60_000);
    expect(state()).toEqual(expected);
    expect(opens).toHaveLength(opened);
    act(() => {
      linked.report(DEVICE_CONNECTED);
    });
    expect(app.current.runtime.state.status).toBe('connected');
  }

  /** The bugs need both radios on one identity. */
  async function expectOneIdentity(): Promise<void> {
    const results = await Promise.allSettled(
      driverConnect.mock.results.map((r) => r.value as ReturnType<typeof connectionDriver.connect>),
    );
    const ids = results.flatMap((r) => (r.status === 'fulfilled' ? [r.value.identityId] : []));
    expect(ids.length).toBeGreaterThan(1);
    expect(new Set(ids).size).toBe(1);
  }

  const otherKind = [
    { oldType: 'tcp', oldAddress: '10.0.0.7', newType: 'ble', newAddress: 'bb:bb' },
    { oldType: 'ble', oldAddress: 'aa:aa', newType: 'tcp', newAddress: '10.0.0.8' },
  ] as const;

  describe('an auto-reconnect', () => {
    it.each(paths)('that opens late keeps the newer radio: %s', async (via) => {
      const reconnect = await reconnectOpening('tcp', '10.0.0.7');
      await cancel();
      const second = await pick('tcp', '10.0.0.8', via);

      reconnect.succeed();
      const newer = (await openNumber(3, '10.0.0.8')).succeed();

      await expectOnlyLink(second, newer, { tcp: '10.0.0.8' });
      await expectOneIdentity();
    });

    it.each(otherKind)(
      'that opens late closes its $oldType link and keeps the newer $newType one',
      async ({ oldType, oldAddress, newType, newAddress }) => {
        const reconnect = await reconnectOpening(oldType, oldAddress);
        const second = await pick(newType, newAddress);

        reconnect.succeed();
        const newer = (await openNumber(3, newAddress)).succeed();

        await expectOnlyLink(second, newer, { [newType]: newAddress });
        await expectOneIdentity();
      },
    );

    it.each(otherKind.flatMap((kinds) => paths.map((via) => ({ ...kinds, via }))))(
      'that is done still has its $oldType link closed for a $newType radio: $via',
      async ({ oldType, oldAddress, newType, newAddress, via }) => {
        (await reconnectOpening(oldType, oldAddress)).succeed();
        await runUntil(() => app.current.runtime.state.status === 'configured');

        const second = await pick(newType, newAddress, via);
        const newer = (await openNumber(3, newAddress)).succeed();

        await expectOnlyLink(second, newer, { [newType]: newAddress });
        await expectOneIdentity();
      },
    );

    it('that opens late and has no newer connect closes its link', async () => {
      const reconnect = await reconnectOpening('tcp', '10.0.0.7');
      await cancel();

      reconnect.succeed();
      await advance(1_000);

      expect(links.tcp).toBeNull();
      expect(app.current.runtime.state.status).toBe('disconnected');
    });

    it.each([
      [
        'fails',
        (setup: ReturnType<typeof pendingStep>) => {
          setup.fail(new Error('link closed'));
        },
      ],
      [
        'ends',
        (setup: ReturnType<typeof pendingStep>) => {
          setup.succeed();
        },
      ],
    ])('whose setup %s late keeps the newer radio', async (_name, end) => {
      const reconnect = await reconnectOpening('tcp', '10.0.0.7');
      const setup = pendingStep();
      const older = reconnect.succeed();
      older.configure.mockReturnValue(setup.promise);
      await runUntil(() => older.configure.mock.calls.length > 0);
      const second = await pick('tcp', '10.0.0.8');
      const newer = (await openNumber(3, '10.0.0.8')).succeed();
      await runUntil(() => second() !== 'pending');

      end(setup);

      await expectOnlyLink(second, newer, { tcp: '10.0.0.8' });
    });

    it('whose setup fails during a sleep lets go of its radio', async () => {
      const reconnect = await reconnectOpening('tcp', '10.0.0.7');
      const setup = pendingStep();
      const older = reconnect.succeed();
      older.configure.mockReturnValue(setup.promise);
      await runUntil(() => older.configure.mock.calls.length > 0);
      act(() => {
        app.current.runtime.onPowerSuspend?.();
      });

      setup.fail(new Error('link closed'));
      await advance(1_000);

      expect(links.tcp).toBeNull();
      act(() => {
        older.report(DEVICE_CONFIGURED);
      });
      expect(app.current.runtime.state.status).not.toBe('configured');
    });

    it('that fails late leaves a Bluetooth loss to the newer connect', async () => {
      const reconnect = await reconnectOpening('ble', 'aa:aa');
      const second = await pick('ble', 'bb:bb');
      reconnect.fail();
      const newerOpen = await openNumber(3, 'bb:bb');

      // The first try of the newer connect drops. Its own open goes on and succeeds.
      act(() => {
        for (const cb of [...bleClosed]) cb('meshtastic');
      });
      const newer = newerOpen.succeed();

      await expectOnlyLink(second, newer, { ble: 'bb:bb' });
    });

    it('still tries again after a failed attempt', async () => {
      const reconnect = await reconnectOpening('tcp', '10.0.0.7');
      reconnect.fail();

      const again = (await openNumber(3, '10.0.0.7')).succeed();

      await expectOnlyLink(() => 'connected', again, { tcp: '10.0.0.7' });
    });

    it('still tries again when the link drops during its setup', async () => {
      const reconnect = await reconnectOpening('tcp', '10.0.0.7');
      const older = reconnect.succeed();
      const setup = pendingStep();
      older.configure.mockReturnValue(setup.promise);
      await runUntil(() => older.configure.mock.calls.length > 0);

      links.tcp = null;
      act(() => {
        for (const cb of [...tcpClosed]) cb();
      });
      setup.fail(new Error('link closed'));

      const again = (await openNumber(3, '10.0.0.7')).succeed();
      await expectOnlyLink(() => 'connected', again, { tcp: '10.0.0.7' });
    });
  });

  describe('a lost link that takes long to close', () => {
    const newer = [
      { oldType: 'tcp', newType: 'tcp', newAddress: '10.0.0.8' },
      { oldType: 'tcp', newType: 'ble', newAddress: 'bb:bb' },
      { oldType: 'ble', newType: 'tcp', newAddress: '10.0.0.8' },
      { oldType: 'ble', newType: 'ble', newAddress: 'bb:bb' },
    ] as const;

    it.each(
      newer.flatMap((radios) => [
        { ...radios, order: 'before' },
        { ...radios, order: 'after' },
      ]),
    )(
      'leaves the newer $newType radio alone when the old $oldType one closed $order it opened',
      async ({ oldType, newType, newAddress, order }) => {
        await inUse(oldType, oldType === 'ble' ? 'aa:aa' : '10.0.0.7');
        closing = pendingStep();
        loseLink(oldType);
        const second = await pick(newType, newAddress);
        await advance(500);

        // Only an app that does not wait for the old link has asked for the new one already.
        const early = order === 'after' ? opens.at(1)?.succeed() : undefined;
        await advance(500);
        closing.succeed();
        const linked = early ?? (await openNumber(2, newAddress)).succeed();

        await expectOnlyLink(second, linked, { [newType]: newAddress });
      },
    );

    it('is closed for good after a cancel', async () => {
      const lost = await inUse('tcp', '10.0.0.7');
      closing = pendingStep();
      loseLink('tcp');
      await cancel();

      closing.succeed();
      await advance(20_000);

      expect(connectionDriver.findTransportIdForHandle(lost.device)).toBeNull();
      expect(opens).toHaveLength(1);
      expect(app.current.runtime.state.status).toBe('disconnected');
    });

    it('starts no reconnect to a newer radio that then fails', async () => {
      const older = (await reconnectOpening('tcp', '10.0.0.7')).succeed();
      older.configure.mockReturnValue(new Promise(() => {}));
      await runUntil(() => older.configure.mock.calls.length > 0);
      closing = pendingStep();
      loseLink('tcp');
      const second = await pick('ble', 'bb:bb', 'a direct connect');

      closing.succeed();
      (await openNumber(3, 'bb:bb')).fail();
      await runUntil(() => second() !== 'pending');
      await advance(20_000);

      expect(app.current.runtime.state.status).toBe('disconnected');
      expect(opens).toHaveLength(3);
    });
  });

  describe('a connect that still waits for the older radio to close', () => {
    it.each(paths)('does not replace the one the user picked after a cancel: %s', async (via) => {
      await inUse('tcp', '10.0.0.6');
      closing = pendingStep();
      const cancelled = await pick('tcp', '10.0.0.7', via);
      await cancel();
      const second = await pick('tcp', '10.0.0.8');

      closing.succeed();
      await runUntil(() => opens.length > 1);
      expect(opens.map((o) => o.address)).toEqual(['10.0.0.6', '10.0.0.8']);
      const linked = (await openNumber(2, '10.0.0.8')).succeed();

      await expectOnlyLink(second, linked, { tcp: '10.0.0.8' });
      expect(cancelled()).not.toBe('pending');
    });

    it.each(paths)('does not replace a newer pick: %s', async (via) => {
      await inUse('tcp', '10.0.0.6');
      closing = pendingStep();
      await pick('tcp', '10.0.0.7', via);
      const second = await pick('tcp', '10.0.0.8');

      closing.succeed();
      await runUntil(() => opens.length > 1);
      expect(opens.map((o) => o.address)).toEqual(['10.0.0.6', '10.0.0.8']);
      const linked = (await openNumber(2, '10.0.0.8')).succeed();

      await expectOnlyLink(second, linked, { tcp: '10.0.0.8' });
    });

    it.each(paths)('does not connect after a cancel: %s', async (via) => {
      await inUse('tcp', '10.0.0.6');
      closing = pendingStep();
      const cancelled = await pick('tcp', '10.0.0.7', via);
      await cancel();

      closing.succeed();
      await advance(20_000);

      expect(opens.map((o) => o.address)).toEqual(['10.0.0.6']);
      expect(cancelled()).not.toBe('pending');
      expect(shown()).toBe('disconnected');
      expect({ links, status: app.current.runtime.state.status }).toEqual({
        links: { tcp: null, http: null, ble: null },
        status: 'disconnected',
      });
    });

    /** What the header and the connection panel show, and what turning a protocol off looks at. */
    const shown = () => getConnection(getIdentityIdForProtocol('meshtastic') ?? '')?.status;

    it.each(paths)('is shown as connecting once that radio has closed: %s', async (via) => {
      await inUse('tcp', '10.0.0.6');
      closing = pendingStep();
      await pick('tcp', '10.0.0.7', via);
      closing.succeed();
      await openNumber(2, '10.0.0.7');

      expect(shown()).toBe('connecting');
    });

    it.each(paths)('leaves a newer pick shown as connecting: %s', async (via) => {
      await inUse('tcp', '10.0.0.6');
      closing = pendingStep();
      await pick('tcp', '10.0.0.7', via);
      await pick('tcp', '10.0.0.8');
      closing.succeed();
      await openNumber(2, '10.0.0.8');

      expect(shown()).toBe('connecting');
    });

    it.each(paths)('leaves its radio to the reconnect after a sleep: %s', async (via) => {
      await inUse('tcp', '10.0.0.6');
      closing = pendingStep();
      await pick('tcp', '10.0.0.7', via);
      await sleepAndWake();

      closing.succeed();
      const woken = (await openNumber(2, '10.0.0.7')).succeed();

      await expectOnlyLink(() => 'connected', woken, { tcp: '10.0.0.7' });
    });
  });

  describe('another protocol that takes the USB port of the older radio', () => {
    const picks = [
      { type: 'tcp', address: '10.0.0.8' },
      { type: 'http', address: '10.0.0.8' },
      { type: 'ble', address: 'bb:bb' },
    ] as const;
    const when = [
      'right away',
      'after another one',
      'after a disconnect',
      'as a reconnect starts',
      'during a reconnect',
      'before a wake',
    ] as const;

    /** The other protocol's turn in the driver comes before the older radio is closed. */
    async function takePortWhilePicking(
      type: LinkType | 'serial',
      address: string,
      picked: (typeof when)[number],
    ): Promise<() => string> {
      const first = await pick('serial', '');
      await runUntil(() => first() !== 'pending');
      expect(app.current.runtime.state.status).toBe('configured');
      const other = otherProtocolConnects('meshcore', usbRadios[0].port);
      if (picked === 'after another one') await pick('tcp', '10.0.0.7');
      if (picked === 'as a reconnect starts' || picked === 'during a reconnect') {
        act(() => {
          app.current.runtime.onPowerResume();
        });
        await advance(picked === 'during a reconnect' ? 10_000 : 100);
      }
      if (picked === 'after a disconnect') {
        act(() => {
          void app.current.panelDisconnect('meshtastic');
        });
      }
      const settled = await pick(type, address);
      if (picked === 'before a wake') {
        act(() => {
          app.current.runtime.onPowerResume();
        });
        await advance(10_000);
      }
      const claimed = other.claim();
      await advance(10_000);
      expect(await claimed).toBe(true);
      return settled;
    }

    it.each(picks.flatMap((radio) => when.map((picked) => ({ ...radio, picked }))))(
      'gets it, and the $type radio picked meanwhile connects: picked $picked',
      async ({ type, address, picked }) => {
        const settled = await takePortWhilePicking(type, address, picked);

        expect(getSerialOpenHold('meshtastic')).toBeNull();
        await runUntil(() => opens.at(-1)?.address === address);
        await expectOnlyLink(settled, opens.at(-1)!.succeed(), { [type]: address });
      },
    );

    // After a wake, the app opens the last USB radio again instead, which is the one on that port.
    const whenUsb = when.filter((picked) => picked !== 'before a wake');
    it.each(whenUsb)('gets it, and another USB radio connects: picked %s', async (picked) => {
      const settled = await takePortWhilePicking('serial', '', picked);
      await runUntil(() => usbRadios.length === 2);

      await expectOnlyLink(settled, usbRadios[1].linked, {});
    });

    it('gets it, and a USB radio picked before a wake leaves no link open', async () => {
      await takePortWhilePicking('serial', '', 'before a wake');
      await advance(60_000);

      expect(app.current.runtime.state.status).toBe('disconnected');
      expect(usbRadios.filter(({ port }) => port.readable !== null)).toEqual([]);
    });

    const late = ['for a reconnect', 'for the other protocol'] as const;
    it.each(
      [...picks, { type: 'serial', address: '' } as const].flatMap((radio) =>
        late.map((closed) => ({ ...radio, closed })),
      ),
    )(
      'gets it, and the $type radio picked while the port is closed $closed connects',
      async ({ type, address, closed }) => {
        const first = await pick('serial', '');
        await runUntil(() => first() !== 'pending');
        const other = otherProtocolConnects('meshcore', usbRadios[0].port);
        if (closed === 'for a reconnect') {
          act(() => {
            app.current.runtime.onPowerResume();
          });
          await advance(10_000);
        }
        closeSlowly(usbRadios[0].port, 3_000);

        const claimed = other.claim();
        await advance(1_000);
        const settled = await pick(type, address);
        await advance(20_000);

        expect(await claimed).toBe(true);
        if (type === 'serial') {
          await runUntil(() => usbRadios.length === 2);
          await expectOnlyLink(settled, usbRadios[1].linked, {});
        } else {
          await runUntil(() => opens.at(-1)?.address === address);
          await expectOnlyLink(settled, opens.at(-1)!.succeed(), { [type]: address });
        }
        // The user did not disconnect, so a lost link still comes back.
        act(() => {
          getRegisteredSerialDisconnectTargets().get('meshtastic')?.onDisconnected();
        });
        await advance(500);
        expect(app.current.runtime.state.status).toBe('reconnecting');
      },
    );

    it('gets it, and the USB radio in use on it is disconnected for good', async () => {
      const first = await pick('serial', '');
      await runUntil(() => first() !== 'pending');
      const other = otherProtocolConnects('meshcore', usbRadios[0].port);

      const claimed = other.claim();
      await advance(60_000);

      expect(await claimed).toBe(true);
      expect(app.current.runtime.state.status).toBe('disconnected');
      expect(usbRadios).toHaveLength(1);
    });

    it.each([
      'before the claim',
      'while its port is closed',
      'while the app closes its port for a reconnect',
    ])(
      'gets it, and the USB radio in use on it does not take it back after a wake %s',
      async (woken) => {
        const first = await pick('serial', '');
        await runUntil(() => first() !== 'pending');
        const other = otherProtocolConnects('meshcore', usbRadios[0].port);
        const wake = (): void => {
          act(() => {
            app.current.runtime.onPowerResume();
          });
        };
        if (woken === 'before the claim') {
          wake();
          await advance(10_000);
        } else {
          if (woken === 'while the app closes its port for a reconnect') {
            act(() => {
              getRegisteredSerialDisconnectTargets().get('meshtastic')?.onDisconnected();
            });
            await advance(5_000);
          }
          closeSlowly(usbRadios[0].port, 3_000);
        }

        const claimed = other.claim();
        if (woken !== 'before the claim') {
          await advance(1_000);
          wake();
        }
        await advance(60_000);

        expect(await claimed).toBe(true);
        expect(app.current.runtime.state.status).toBe('disconnected');
        expect(usbRadios).toHaveLength(1);
      },
    );

    it('gets it, and the USB radio that was just disconnected stays disconnected', async () => {
      const first = await pick('serial', '');
      await runUntil(() => first() !== 'pending');
      const other = otherProtocolConnects('meshcore', usbRadios[0].port);
      act(() => {
        void app.current.panelDisconnect('meshtastic');
      });

      const claimed = other.claim();
      await advance(60_000);

      expect(await claimed).toBe(true);
      expect(app.current.runtime.state.status).toBe('disconnected');
      expect(usbRadios).toHaveLength(1);
    });

    it.each(picks)('gets it, and the $type radio in use stays connected', async (newer) => {
      const linked = await inUse(newer.type, newer.address);
      const other = otherProtocolConnects('meshcore', await leaveUsbPortOpen('meshtastic'));

      const claimed = other.claim();
      await advance(10_000);

      expect(await claimed).toBe(true);
      await expectOnlyLink(() => 'connected', linked, { [newer.type]: newer.address });
    });
  });

  // Each failed connect and each sleep moves the app's own count of connects by another amount.
  describe.each([1, 2, 3, 4])(
    'a connect from before a sleep, after %i failed ones,',
    (failures) => {
      async function olderThroughSleep(): Promise<(typeof opens)[number]> {
        for (let nth = 1; nth <= failures; nth++) {
          const failed = await pick('tcp', '10.0.0.6');
          (await openNumber(nth, '10.0.0.6')).fail();
          await runUntil(() => failed() !== 'pending');
        }
        await pick('tcp', '10.0.0.7');
        const older = await openNumber(failures + 1, '10.0.0.7');
        await sleepAndWake();
        return older;
      }

      it.each(['fail', 'succeed'] as const)('that %ss late keeps the newer radio', async (end) => {
        const older = await olderThroughSleep();
        const second = await pick('tcp', '10.0.0.8');

        older[end]();
        const linked = (await openNumber(failures + 2, '10.0.0.8')).succeed();

        await expectOnlyLink(second, linked, { tcp: '10.0.0.8' });
      });

      it('that succeeds late leaves the radio to the reconnect', async () => {
        const older = await olderThroughSleep();

        older.succeed();
        const woken = (await openNumber(failures + 2, '10.0.0.7')).succeed();

        await expectOnlyLink(() => 'connected', woken, { tcp: '10.0.0.7' });
      });
    },
  );

  it.each(paths)('a switch from Bluetooth to TCP ignores the closed link: %s', async (via) => {
    const first = await pick('ble', 'aa:aa', via);
    (await openNumber(1, 'aa:aa')).succeed();
    await runUntil(() => first() !== 'pending');

    const second = await pick('tcp', '10.0.0.8', via);
    await advance(100);
    const newer = (await openNumber(2, '10.0.0.8')).succeed();

    await expectOnlyLink(second, newer, { tcp: '10.0.0.8' });
  });

  describe('a cancelled connect that opens late', () => {
    it.each([
      ['tcp', '10.0.0.7'],
      ['http', '10.0.0.7'],
      ['ble', 'aa:aa'],
    ] as const)('closes its %s link when nothing replaced it', async (type, address) => {
      for (const via of paths) {
        const nth = opens.length + 1;
        await pick(type, address, via);
        const cancelled = await openNumber(nth, address);
        await cancel();

        cancelled.succeed();
        await advance(1_000);

        expect({ via, links }).toEqual({ via, links: { tcp: null, http: null, ble: null } });
        expect(app.current.runtime.state.status).toBe('disconnected');
      }
    });

    it.each(paths)('keeps the newer radio on the same kind of link: %s', async (via) => {
      await pick('tcp', '10.0.0.7', via);
      const cancelled = await openNumber(1, '10.0.0.7');
      await cancel();
      const second = await pick('tcp', '10.0.0.8', via);

      cancelled.succeed();
      const newer = (await openNumber(2, '10.0.0.8')).succeed();

      await expectOnlyLink(second, newer, { tcp: '10.0.0.8' });
      await expectOneIdentity();
    });

    it.each(otherKind)(
      'closes its $oldType link and keeps the newer $newType one',
      async ({ oldType, oldAddress, newType, newAddress }) => {
        await pick(oldType, oldAddress);
        const cancelled = await openNumber(1, oldAddress);
        await cancel();
        const second = await pick(newType, newAddress);

        cancelled.succeed();
        const newer = (await openNumber(2, newAddress)).succeed();

        await expectOnlyLink(second, newer, { [newType]: newAddress });
      },
    );
  });

  async function sleepAndWake(): Promise<void> {
    act(() => {
      app.current.runtime.onPowerSuspend?.();
    });
    await advance(1_000);
    act(() => {
      app.current.runtime.onPowerResume?.();
    });
  }

  it.each(paths)(
    'a connect that loses its link during its setup leaves the display to the reconnect: %s',
    async (via) => {
      const first = await pick('tcp', '10.0.0.7', via);
      const linked = (await openNumber(1, '10.0.0.7')).succeed();
      const setup = pendingStep();
      linked.configure.mockReturnValue(setup.promise);
      await runUntil(() => linked.configure.mock.calls.length > 0);
      loseLink('tcp');

      setup.fail(new Error('link closed'));
      await runUntil(() => first() !== 'pending');

      expect(app.current.runtime.state.status).toBe('reconnecting');
      const again = (await openNumber(2, '10.0.0.7')).succeed();
      await expectOnlyLink(() => 'connected', again, { tcp: '10.0.0.7' });
    },
  );

  it.each(
    paths.flatMap((via) => (['fails', 'succeeds'] as const).map((end) => [end, via] as const)),
  )(
    'a connect whose setup %s after the reconnect has opened that radio leaves it connected: %s',
    async (end, via) => {
      const first = await pick('tcp', '10.0.0.7', via);
      const linked = (await openNumber(1, '10.0.0.7')).succeed();
      const setup = pendingStep();
      linked.configure.mockReturnValue(setup.promise);
      await runUntil(() => linked.configure.mock.calls.length > 0);
      loseLink('tcp');
      const again = (await openNumber(2, '10.0.0.7')).succeed();
      await runUntil(() => app.current.runtime.state.status === 'configured');

      if (end === 'fails') setup.fail(new Error('Packet does not exist'));
      else setup.succeed();
      await runUntil(() => first() !== 'pending');

      await expectOnlyLink(() => 'connected', again, { tcp: '10.0.0.7' });
    },
  );

  describe('a connect still pending from before a sleep', () => {
    it.each([
      ['', 0],
      [' after an earlier connect failed', 1],
    ])('leaves the wake reconnect running when it fails%s', async (_name, earlierFailures) => {
      for (let i = 1; i <= earlierFailures; i++) {
        const earlier = await pick('tcp', '10.0.0.6');
        (await openNumber(i, '10.0.0.6')).fail();
        await runUntil(() => earlier() !== 'pending');
      }
      const first = await pick('tcp', '10.0.0.7');
      const pending = await openNumber(earlierFailures + 1, '10.0.0.7');
      await sleepAndWake();

      pending.fail();
      await runUntil(() => first() !== 'pending');
      const woken = (await openNumber(earlierFailures + 2, '10.0.0.7')).succeed();

      await expectOnlyLink(() => 'connected', woken, { tcp: '10.0.0.7' });
    });

    it('is still reported as failed when the wake started no reconnect', async () => {
      const first = await pick('ble', 'aa:aa');
      const pending = await openNumber(1, 'aa:aa');
      setReticulumBleBondDesyncActive(true);
      try {
        await sleepAndWake();
      } finally {
        setReticulumBleBondDesyncActive(false);
      }

      pending.fail();
      await runUntil(() => first() !== 'pending');

      expect(app.current.runtime.state.status).toBe('disconnected');
    });

    it.each(paths)(
      'is no longer shown as connecting when it opens after a wake that started no reconnect: %s',
      async (via) => {
        const first = await pick('ble', 'aa:aa', via);
        const pending = await openNumber(1, 'aa:aa');
        setReticulumBleBondDesyncActive(true);
        try {
          await sleepAndWake();
          pending.succeed();
          await runUntil(() => first() !== 'pending');
          await advance(1000);
        } finally {
          setReticulumBleBondDesyncActive(false);
        }

        expect(links.ble).toBeNull();
        expect(app.current.runtime.state.status).toBe('disconnected');

        // Reticulum has let go of the adapter, so the app tries again.
        act(() => {
          window.dispatchEvent(new Event(BLE_ADAPTER_LEASE_RELEASED_EVENT));
        });
        await openNumber(2, 'aa:aa');
      },
    );

    it('stays cancelled when it opens after the cancel', async () => {
      const first = await pick('ble', 'aa:aa');
      const pending = await openNumber(1, 'aa:aa');
      await act(async () => {
        await app.current.panelDisconnect('meshtastic');
      });
      pending.succeed();
      await runUntil(() => first() !== 'pending');
      await advance(60_000);

      expect({ opens: opens.length, status: app.current.runtime.state.status }).toEqual({
        opens: 1,
        status: 'disconnected',
      });
    });
  });

  it('a wake reconnect that loses its Bluetooth link during setup tries again', async () => {
    const first = await pick('ble', 'aa:aa');
    (await openNumber(1, 'aa:aa')).succeed();
    await runUntil(() => first() === 'connected');
    await sleepAndWake();
    const woken = (await openNumber(2, 'aa:aa')).succeed();
    const setup = pendingStep();
    woken.configure.mockReturnValue(setup.promise);
    await runUntil(() => woken.configure.mock.calls.length > 0);

    endBle();
    await advance(100);
    // The radio had answered before the link went away.
    woken.report(DEVICE_CONFIGURED);
    setup.succeed();

    const again = (await openNumber(3, 'aa:aa')).succeed();
    await expectOnlyLink(() => 'connected', again, { ble: 'aa:aa' });
  });

  // OS-specific: only Windows checks the pairing before an auto-reconnect.
  describe('on Windows, when a wake reconnect stops because it cannot read the pairing', () => {
    let pairState: MockInstance<typeof window.electronAPI.gattPairState>;

    beforeEach(() => {
      const api = window.electronAPI;
      pairState = vi
        .spyOn(api, 'gattPairState')
        .mockResolvedValue({ ok: false, code: 'connect_timeout', error: 'timeout' });
      spies.push(vi.spyOn(api, 'getPlatform').mockReturnValue('win32'), pairState);
    });
    afterEach(() => {
      resetWindowsBleReconnectSkipState();
    });

    /** Reticulum gives the Bluetooth adapter back, and the pairing can be read again. */
    async function expectRetryAfterAdapterRelease(nth: number): Promise<void> {
      pairState.mockResolvedValue({ ok: true, paired: true });
      act(() => {
        window.dispatchEvent(new Event(BLE_ADAPTER_LEASE_RELEASED_EVENT));
      });
      const retried = (await openNumber(nth, 'aa:aa')).succeed();
      await expectOnlyLink(() => 'connected', retried, { ble: 'aa:aa' });
    }

    it.each([
      [
        'failed',
        (open: (typeof opens)[number]) => {
          open.fail();
        },
      ],
      ['opened late', (open: (typeof opens)[number]) => open.succeed()],
    ])(
      'a connect from before the sleep that %s first does not block a later retry',
      async (_how, end) => {
        const first = await pick('ble', 'aa:aa');
        const pending = await openNumber(1, 'aa:aa');
        await sleepAndWake();
        end(pending);
        await runUntil(() => first() !== 'pending' && pairState.mock.calls.length > 0);
        await advance(1_000);
        expect(app.current.runtime.state.status).toBe('disconnected');
        expect(opens).toHaveLength(1);

        await expectRetryAfterAdapterRelease(2);
      },
    );

    it('a connect from before the sleep that waited for an older radio to close does not block it', async () => {
      await inUse('tcp', '10.0.0.6');
      closing = pendingStep();
      const first = await pick('ble', 'aa:aa');
      await sleepAndWake();
      await runUntil(() => pairState.mock.calls.length > 0);
      await advance(1_000);

      closing.succeed();
      await runUntil(() => first() !== 'pending');
      expect(opens).toHaveLength(1);

      await expectRetryAfterAdapterRelease(2);
    });

    describe('while a connect from before the sleep is still opening', () => {
      /** After a disconnect the wake reconnect does not wait for the older open. */
      async function stoppedWithOlderOpenPending() {
        const earlier = await pick('ble', 'aa:aa');
        (await openNumber(1, 'aa:aa')).succeed();
        await runUntil(() => earlier() === 'connected');
        await cancel();
        await advance(1_000);
        const older = await pick('ble', 'aa:aa');
        const pending = await openNumber(2, 'aa:aa');
        await sleepAndWake();
        await runUntil(() => pairState.mock.calls.length > 0);
        await advance(1_000);
        expect(app.current.runtime.state.status).toBe('disconnected');
        return { older, pending };
      }

      it('its failure does not block a later retry', async () => {
        const { older, pending } = await stoppedWithOlderOpenPending();

        pending.fail();
        await runUntil(() => older() !== 'pending');

        await expectRetryAfterAdapterRelease(3);
      });

      it('its late success is closed, starts no reconnect and does not block a later retry', async () => {
        const { older, pending } = await stoppedWithOlderOpenPending();

        pending.succeed();
        await runUntil(() => older() !== 'pending');
        await advance(10_000);

        expect(links.ble).toBeNull();
        expect(app.current.runtime.state.status).toBe('disconnected');
        expect(pairState).toHaveBeenCalledTimes(1);
        expect(opens).toHaveLength(2);

        await expectRetryAfterAdapterRelease(3);
      });
    });
  });

  describe('a connect that fails while its radio is still being closed', () => {
    it.each(paths)('leaves the newer connect connecting: %s', async (via) => {
      const first = await pick('ble', 'aa:aa', via);
      const failing = (await openNumber(1, 'aa:aa')).succeed();
      failing.configure.mockRejectedValue(new Error('configure failed'));
      const closing = pendingStep();
      vi.mocked(connection.safeDisconnect).mockImplementationOnce(() => closing.promise);
      await runUntil(() => vi.mocked(connection.safeDisconnect).mock.calls.length > 0);
      const second = await pick('ble', 'bb:bb', via);
      expect(app.current.runtime.state.status).toBe('connecting');

      closing.succeed();
      await runUntil(() => first() !== 'pending');

      const newerOpen = await openNumber(2, 'bb:bb');
      expect(app.current.runtime.state).toMatchObject({
        status: 'connecting',
        connectionType: 'ble',
      });
      act(() => {
        for (const cb of [...bleClosed]) cb('meshtastic');
      });
      await expectOnlyLink(second, newerOpen.succeed(), { ble: 'bb:bb' });
    });
  });

  describe('a wake recovery that comes while the app waits to try the lost radio again', () => {
    let suspend: () => void;
    let resume: () => void;
    let unmountRecovery: () => void;

    beforeEach(() => {
      const api = window.electronAPI;
      spies.push(
        vi.spyOn(api, 'onPowerSuspend').mockImplementation((cb) => {
          suspend = cb;
          return () => {};
        }),
        vi.spyOn(api, 'onPowerResume').mockImplementation((cb) => {
          resume = cb;
          return () => {};
        }),
      );
      const other = { onPowerSuspend: () => {}, onPowerResume: () => {} };
      // As in App.tsx: Meshtastic's recovery runs 4 s after the wake.
      unmountRecovery = renderHook(() => {
        usePowerRecovery({
          callbacksByProtocol: {
            meshtastic: {
              onPowerSuspend: () => {
                app.current.runtime.onPowerSuspend?.();
              },
              onPowerResume: () => {
                app.current.runtime.onPowerResume?.();
              },
            },
            meshcore: other,
            reticulum: other,
            meshcom: other,
          },
        });
      }).unmount;
    });
    afterEach(() => {
      unmountRecovery();
    });

    it.each([
      { type: 'tcp', address: '10.0.0.7' },
      { type: 'ble', address: 'aa:aa' },
    ] as const)('opens the $type radio again after the first wait', async ({ type, address }) => {
      await inUse(type, address);
      act(() => {
        suspend();
        resume();
      });
      loseLink(type);
      (await openNumber(2, address)).fail();
      await runUntil(() => app.current.runtime.state.reconnectAttempt === 2, 1);
      await runUntil(() => app.current.runtime.state.reconnectAttempt === 1, 3);

      await advance(1_500);
      expect(opens).toHaveLength(2);
      const again = (await openNumber(3, address)).succeed();

      await expectOnlyLink(() => 'connected', again, { [type]: address });
      expect(opens).toHaveLength(3);
    });

    // OS-specific: only Windows checks the pairing before an auto-reconnect.
    it('opens the radio after a wait when it comes during the Windows pairing check', async () => {
      const api = window.electronAPI;
      let answer: (() => void) | undefined;
      const paired = { ok: true, paired: true } as const;
      const pairState = vi
        .spyOn(api, 'gattPairState')
        .mockResolvedValue(paired)
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              answer = () => {
                resolve(paired);
              };
            }),
        );
      spies.push(vi.spyOn(api, 'getPlatform').mockReturnValue('win32'), pairState);
      await inUse('ble', 'aa:aa');
      act(() => {
        suspend();
        resume();
      });
      await advance(500);
      loseLink('ble');
      await runUntil(() => answer !== undefined, 3);
      await advance(3_000);

      answer?.();
      await advance(1_500);
      expect(opens).toHaveLength(1);
      const again = (await openNumber(2, 'aa:aa')).succeed();

      await expectOnlyLink(() => 'connected', again, { ble: 'aa:aa' });
      expect(opens).toHaveLength(2);
      expect(pairState).toHaveBeenCalledTimes(2);
    });
  });
});
