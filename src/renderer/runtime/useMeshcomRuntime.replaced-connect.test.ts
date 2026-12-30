// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  type MockInstance,
  vi,
} from 'vitest';

import { connectionDriver } from '../lib/drivers/ConnectionDriver';
import { saveLastConnection } from '../lib/lastConnectionStorage';
import { ensureOfflineProtocolIdentities } from '../lib/offlineProtocolIdentities';
import type { MeshComDeviceHandle } from '../lib/protocols/MeshComProtocol';
import { getMeshcomSession } from '../lib/sessions/meshcomSession';
import { useMeshcomRuntime } from './useMeshcomRuntime';

type LinkKind = 'tcp' | 'udp' | 'ble';
type ConnectType = 'tcp' | 'http' | 'netconsole' | 'udp' | 'ble' | 'serial';

/** KISS (`http`, `tcp`) and NET Console are two uses of main's one MeshCom TCP socket. */
const LINK_OF = { tcp: 'tcp', http: 'tcp', netconsole: 'tcp', udp: 'udp', ble: 'ble' } as const;

/** A serial port that opens when the test says so. */
class FakePort extends EventTarget {
  readable: ReadableStream<Uint8Array> | null = null;
  writable: WritableStream<Uint8Array> | null = null;
  private waiting: (() => void)[] = [];
  hold = false;
  unplugged = false;

  constructor(readonly portId: string) {
    super();
  }

  getInfo() {
    return { usbVendorId: 1, usbProductId: 2 };
  }

  async open(): Promise<void> {
    if (this.unplugged) throw new Error('Failed to open serial port');
    if (this.hold) await new Promise<void>((resolve) => this.waiting.push(resolve));
    this.readable = new ReadableStream();
    this.writable = new WritableStream();
  }

  get opening(): boolean {
    return this.waiting.length > 0;
  }

  succeed(): void {
    this.hold = false;
    for (const resolve of this.waiting.splice(0)) resolve();
  }

  setSignals(): Promise<void> {
    return Promise.resolve();
  }

  close(): Promise<void> {
    this.readable = null;
    this.writable = null;
    return Promise.resolve();
  }

  get isOpen(): boolean {
    return this.writable !== null;
  }
}

/**
 * A connect or auto-reconnect that was already replaced can still end long afterwards. That must
 * not take down the connect the user made since.
 */
describe('useMeshcomRuntime when a connect is replaced', () => {
  /** What main has open: one session of each kind for MeshCom, whatever the address. */
  let links: Record<LinkKind, string | null>;
  /** Opens that have started, in order. The driver runs them one at a time. */
  let opens: { peer: string; settled: boolean; succeed: () => void; fail: () => void }[];
  /** Where each write went: the kind of link and the peer it had at that time. */
  let writes: string[];
  let lost: Record<LinkKind, Set<() => void>>;
  let spies: MockInstance[];
  let driverConnect: MockInstance<typeof connectionDriver.connect>;
  let app: { current: ReturnType<typeof useMeshcomRuntime> };
  let unmount: () => void;

  function endBle(): void {
    if (links.ble === null) return;
    links.ble = null;
    // Bluetooth reports every link that ends, also when the app closed it. TCP and UDP do not.
    setTimeout(() => {
      for (const cb of [...lost.ble]) cb();
    }, 1);
  }

  function open(kind: LinkKind, peer: string): Promise<void> {
    // A new link replaces the one main had.
    if (kind === 'ble') endBle();
    else links[kind] = null;
    return new Promise((resolve, reject) => {
      const entry = {
        peer,
        settled: false,
        succeed: () => {
          entry.settled = true;
          links[kind] = peer;
          resolve();
        },
        fail: () => {
          entry.settled = true;
          reject(new Error('connection timeout'));
        },
      };
      opens.push(entry);
    });
  }

  function listen(kind: LinkKind) {
    return (cb: () => void) => {
      lost[kind].add(cb);
      return () => lost[kind].delete(cb);
    };
  }

  function write(kind: LinkKind) {
    writes.push(`${kind} ${String(links[kind])}`);
    return Promise.resolve();
  }

  beforeAll(async () => {
    // Loaded on first use. That takes real time, which the fake clock does not wait for.
    await import('../lib/meshcom/meshcomDeviceCommands');
    await import('../lib/meshcom/refreshMeshcomDeviceSettings');
  });

  beforeEach(() => {
    links = { tcp: null, udp: null, ble: null };
    opens = [];
    writes = [];
    lost = { tcp: new Set(), udp: new Set(), ble: new Set() };
    const api = window.electronAPI;
    const { tcp, udp } = api.meshcom;
    spies = [
      vi.spyOn(console, 'error').mockImplementation(() => {}),
      vi.spyOn(console, 'warn').mockImplementation(() => {}),
      vi.spyOn(tcp, 'connect').mockImplementation((host) => open('tcp', host)),
      vi.spyOn(tcp, 'write').mockImplementation(() => write('tcp')),
      vi.spyOn(tcp, 'onDisconnected').mockImplementation(listen('tcp')),
      vi.spyOn(tcp, 'disconnect').mockImplementation(() => {
        links.tcp = null;
        return Promise.resolve();
      }),
      vi.spyOn(udp, 'connect').mockImplementation((host) => open('udp', host)),
      vi.spyOn(udp, 'write').mockImplementation(() => write('udp')),
      vi.spyOn(udp, 'onDisconnected').mockImplementation(listen('udp')),
      vi.spyOn(udp, 'disconnect').mockImplementation(() => {
        links.udp = null;
        return Promise.resolve();
      }),
      vi.spyOn(api, 'connectGatt').mockImplementation(async (_session, id) => {
        await open('ble', id);
        return { ok: true };
      }),
      vi.spyOn(api, 'gattToRadio').mockImplementation(() => write('ble')),
      vi.spyOn(api, 'disconnectGatt').mockImplementation(() => {
        endBle();
        return Promise.resolve();
      }),
      vi.spyOn(api, 'onGattDisconnected').mockImplementation((cb) =>
        listen('ble')(() => {
          cb('meshcom');
        }),
      ),
    ];
    driverConnect = vi.spyOn(connectionDriver, 'connect');
    ensureOfflineProtocolIdentities();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const rendered = renderHook(() => useMeshcomRuntime());
    app = rendered.result;
    unmount = rendered.unmount;
  });

  afterEach(async () => {
    // The driver's lifecycle gate is app-wide: an open that never ends would hold it for good.
    for (let i = 0; i < 5; i++) {
      for (const entry of opens) if (!entry.settled) entry.fail();
      await advance(4_000);
    }
    await cancel();
    await advance(10_000);
    unmount();
    vi.useRealTimers();
    Reflect.deleteProperty(navigator, 'serial');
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
  async function openNumber(nth: number, peer: string): Promise<(typeof opens)[number]> {
    await runUntil(() => opens.length >= nth);
    expect(opens[nth - 1].peer).toBe(peer);
    return opens[nth - 1];
  }

  /** The user picks a radio. Returns how the connect has settled so far. */
  async function pick(type: ConnectType, peer: string): Promise<() => string> {
    let settled = 'pending';
    await act(async () => {
      void getMeshcomSession()
        .connect(type, type === 'ble' ? undefined : peer, type === 'ble' ? peer : undefined)
        .then(
          () => (settled = 'done'),
          (e: unknown) => (settled = `failed: ${String(e)}`),
        );
      await vi.advanceTimersByTimeAsync(0);
    });
    return () => settled;
  }

  /** The user cancels. While an auto-reconnect is opening, this ends only after that open does. */
  async function cancel(): Promise<void> {
    await act(async () => {
      void app.current.disconnect();
      await vi.advanceTimersByTimeAsync(0);
    });
  }

  /** How a new connect can take over from an auto-reconnect. */
  const takeovers = [
    { how: 'after a cancel', before: cancel },
    { how: 'directly', before: () => Promise.resolve() },
  ];

  /** The radio at `peer` is in use, loses its link, and the app starts to open it again. */
  async function reconnectOpening(
    type: Exclude<ConnectType, 'serial' | 'ble'>,
    peer: string,
  ): Promise<(typeof opens)[number]> {
    const first = await pick(type, peer);
    (await openNumber(1, peer)).succeed();
    await runUntil(() => first() !== 'pending');
    expect(app.current.state.status).toBe('configured');
    links[LINK_OF[type]] = null;
    act(() => {
      for (const cb of [...lost[LINK_OF[type]]]) cb();
    });
    return openNumber(2, peer);
  }

  async function driverOpens() {
    const results = await Promise.allSettled(
      driverConnect.mock.results.map((r) => r.value as ReturnType<typeof connectionDriver.connect>),
    );
    return results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
  }

  /** The newest open is set up, is the only link main has, is the only one listening, and stays. */
  async function expectOnlyLink(
    settled: () => string,
    link: Partial<Record<LinkKind, string>>,
  ): Promise<void> {
    await runUntil(() => settled() !== 'pending');
    await advance(5_000);
    const newest = (await driverOpens()).at(-1);
    const expected = {
      connect: 'done',
      status: 'configured',
      links: { tcp: null, udp: null, ble: null, ...link },
      // The driver's own list: the newest link comes first, so commands go to it.
      usesNewest: true,
      retired: false,
    };
    const state = () => {
      const handle = connectionDriver.getSlot(newest?.transportId ?? '')?.handle as
        MeshComDeviceHandle | undefined;
      return {
        connect: settled(),
        status: app.current.state.status,
        links,
        usesNewest:
          handle !== undefined && connectionDriver.getHandle(newest?.identityId ?? '') === handle,
        retired: handle?.retired,
      };
    };
    expect(state()).toEqual(expected);
    const opened = opens.length;
    await advance(60_000);
    expect(state()).toEqual(expected);
    expect(opens).toHaveLength(opened);
  }

  const sameKind = [
    { oldType: 'tcp', newType: 'tcp', kind: 'tcp' },
    { oldType: 'http', newType: 'http', kind: 'tcp' },
    { oldType: 'http', newType: 'netconsole', kind: 'tcp' },
    { oldType: 'netconsole', newType: 'tcp', kind: 'tcp' },
    { oldType: 'udp', newType: 'udp', kind: 'udp' },
  ] as const;
  const otherKind = [
    { oldType: 'tcp', newType: 'udp', kind: 'udp' },
    { oldType: 'udp', newType: 'netconsole', kind: 'tcp' },
    { oldType: 'http', newType: 'ble', kind: 'ble' },
  ] as const;

  describe('a cancelled connect', () => {
    it('that fails late leaves the newer connect alone', async () => {
      const first = await pick('tcp', '10.0.0.7');
      const cancelled = await openNumber(1, '10.0.0.7');
      await cancel();
      const second = await pick('tcp', '10.0.0.8');

      cancelled.fail();
      await runUntil(() => first() !== 'pending');

      expect(first()).toContain('connection timeout');
      expect(second()).toBe('pending');
      expect(app.current.state.status).toBe('connecting');
      (await openNumber(2, '10.0.0.8')).succeed();
      await expectOnlyLink(second, { tcp: '10.0.0.8' });
    });

    it.each(sameKind)(
      'that opens $oldType late keeps the newer $newType radio',
      async ({ oldType, newType, kind }) => {
        await pick(oldType, '10.0.0.7');
        const cancelled = await openNumber(1, '10.0.0.7');
        await cancel();
        const second = await pick(newType, '10.0.0.8');

        cancelled.succeed();
        (await openNumber(2, '10.0.0.8')).succeed();

        await expectOnlyLink(second, { [kind]: '10.0.0.8' });
      },
    );

    it.each([...otherKind, { oldType: 'ble', newType: 'tcp', kind: 'tcp' } as const])(
      'that opens $oldType late closes it and keeps the newer $newType radio',
      async ({ oldType, newType, kind }) => {
        await pick(oldType, '10.0.0.7');
        const cancelled = await openNumber(1, '10.0.0.7');
        await cancel();
        const second = await pick(newType, '10.0.0.8');

        cancelled.succeed();
        (await openNumber(2, '10.0.0.8')).succeed();

        await expectOnlyLink(second, { [kind]: '10.0.0.8' });
      },
    );

    it.each([
      { newType: 'ble', link: 'ble 10.0.0.8' },
      { newType: 'netconsole', link: 'tcp 10.0.0.8' },
    ] as const)('that opens late leaves the $newType setup alone', async ({ newType, link }) => {
      const toNewer = () => writes.filter((to) => to === link).length;
      const healthy = await pick(newType, '10.0.0.8');
      (await openNumber(1, '10.0.0.8')).succeed();
      await expectOnlyLink(healthy, { [link.split(' ')[0]]: '10.0.0.8' });
      const healthyWrites = toNewer();
      // The hello and the settings requests.
      expect(healthyWrites).toBeGreaterThan(2);
      await cancel();
      // Main reports the closed Bluetooth link before the user picks again.
      await advance(1_000);
      writes = [];

      await pick('udp', '10.0.0.7');
      const cancelled = await openNumber(2, '10.0.0.7');
      await cancel();
      const second = await pick(newType, '10.0.0.8');
      cancelled.succeed();
      (await openNumber(3, '10.0.0.8')).succeed();

      await expectOnlyLink(second, { [link.split(' ')[0]]: '10.0.0.8' });
      expect(toNewer()).toBe(healthyWrites);
    });

    it.each(['tcp', 'http', 'netconsole', 'udp', 'ble'] as const)(
      'that opens %s late closes it when nothing replaced it',
      async (type) => {
        await pick(type, '10.0.0.7');
        const cancelled = await openNumber(1, '10.0.0.7');
        await cancel();

        cancelled.succeed();
        await advance(5_000);

        expect(links).toEqual({ tcp: null, udp: null, ble: null });
        expect(app.current.state.status).toBe('disconnected');
      },
    );
  });

  describe.each(takeovers)('an auto-reconnect replaced $how', ({ before }) => {
    it.each([...sameKind, ...otherKind])(
      'that opens $oldType late keeps only the newer $newType radio',
      async ({ oldType, newType, kind }) => {
        const reconnect = await reconnectOpening(oldType, '10.0.0.7');
        await before();
        const second = await pick(newType, '10.0.0.8');

        reconnect.succeed();
        (await openNumber(3, '10.0.0.8')).succeed();

        await expectOnlyLink(second, { [kind]: '10.0.0.8' });
      },
    );
  });

  describe('with serial ports', () => {
    let portA: FakePort;
    let portB: FakePort;

    beforeEach(() => {
      portA = new FakePort('port-a');
      portB = new FakePort('port-b');
      Object.defineProperty(navigator, 'serial', {
        configurable: true,
        value: Object.assign(new EventTarget(), {
          getPorts: () => Promise.resolve([portA, portB]),
          requestPort: () => Promise.reject(new Error('no picker in this test')),
        }),
      });
    });

    /** The connect the app makes on its own for the last used port. */
    async function pickAutomatic(port: FakePort): Promise<() => string> {
      let settled = 'pending';
      await act(async () => {
        void getMeshcomSession()
          .connectAutomatic('serial', undefined, port.portId)
          .then(
            () => (settled = 'done'),
            (e: unknown) => (settled = `failed: ${String(e)}`),
          );
        await vi.advanceTimersByTimeAsync(0);
      });
      return () => settled;
    }

    it('an automatic serial connect closes the network link it replaced', async () => {
      await pick('tcp', '10.0.0.7');
      const replaced = await openNumber(1, '10.0.0.7');
      const second = await pickAutomatic(portB);

      replaced.succeed();
      await runUntil(() => second() !== 'pending');
      await advance(5_000);

      expect({ connect: second(), tcp: links.tcp, b: portB.isOpen }).toEqual({
        connect: 'done',
        tcp: null,
        b: true,
      });
    });

    it('a replaced automatic serial connect leaves the port to the newer connect', async () => {
      saveLastConnection('meshcom', { type: 'serial', serialPortId: 'port-a' });
      portA.hold = true;
      await pickAutomatic(portA);
      await runUntil(() => portA.opening);
      await cancel();
      const second = await pick('serial', '');

      portA.succeed();
      await runUntil(() => second() !== 'pending');
      await advance(5_000);

      expect({ connect: second(), a: portA.isOpen }).toEqual({ connect: 'done', a: true });
    });

    describe.each(takeovers)('a serial auto-reconnect replaced $how', ({ before }) => {
      /** Port A is unplugged at first. The wake reconnect then finds it, and is opening it. */
      async function reconnectOpeningPortA(): Promise<void> {
        saveLastConnection('meshcom', { type: 'serial', serialPortId: 'port-a' });
        portA.unplugged = true;
        const first = await pick('serial', '');
        await runUntil(() => first() !== 'pending');
        expect(first()).toContain('Failed to open serial port');
        portA.unplugged = false;
        portA.hold = true;
        act(() => {
          app.current.onPowerResume?.();
        });
        await runUntil(() => portA.opening);
        await before();
      }

      it('closes its port when the newer connect uses another one', async () => {
        await reconnectOpeningPortA();
        saveLastConnection('meshcom', { type: 'serial', serialPortId: 'port-b' });
        const second = await pick('serial', '');

        portA.succeed();
        await runUntil(() => second() !== 'pending');
        await advance(5_000);

        const [own, newer] = (await driverOpens()).slice(-2);
        expect(newer.identityId).toBe(own.identityId);
        expect({ connect: second(), a: portA.isOpen, b: portB.isOpen }).toEqual({
          connect: 'done',
          a: false,
          b: true,
        });
      });

      it('leaves the port open when the newer connect uses the same one', async () => {
        await reconnectOpeningPortA();
        const second = await pick('serial', '');

        portA.succeed();
        await runUntil(() => second() !== 'pending');
        await advance(5_000);

        expect({ connect: second(), a: portA.isOpen }).toEqual({ connect: 'done', a: true });
      });
    });
  });
});
