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

import { usePowerRecovery } from '../hooks/usePowerRecovery';
import { connectionDriver } from '../lib/drivers/ConnectionDriver';
import { saveLastConnection } from '../lib/lastConnectionStorage';
import { ensureOfflineProtocolIdentities } from '../lib/offlineProtocolIdentities';
import type { MeshComDeviceHandle } from '../lib/protocols/MeshComProtocol';
import { ensureMeshcomProtocolLoaded } from '../lib/protocols/meshcomProtocolLoader';
import type { Protocol } from '../lib/protocols/Protocol';
import { sendChatOnIdentity } from '../lib/sendChatOnIdentity';
import { otherProtocolConnects } from '../lib/serialClaimTestHelpers';
import { routeSerialServiceDisconnect } from '../lib/serialDisconnectRouter';
import { releaseConflictingSerialSessionsUnlocked } from '../lib/serialPortClaim';
import { getMeshcomSession } from '../lib/sessions/meshcomSession';
import {
  selectProtocolConnectionDiagnostics,
  useConnectionDiagnosticsStore,
} from '../stores/connectionDiagnosticsStore';
import { useIdentityStore } from '../stores/identityStore';
import { useMeshcomRuntime } from './useMeshcomRuntime';

type LinkKind = 'tcp' | 'udp' | 'ble';
type ConnectType = 'tcp' | 'http' | 'netconsole' | 'udp' | 'ble' | 'serial';

/** KISS (`http`, `tcp`) and NET Console are two uses of main's one MeshCom TCP socket. */
const LINK_OF = { tcp: 'tcp', http: 'tcp', netconsole: 'tcp', udp: 'udp', ble: 'ble' } as const;

/**
 * A serial port that opens when the test says so. Like a real one, it does not open twice, and
 * does not close while something still reads or writes it.
 */
class FakePort extends EventTarget {
  readable: ReadableStream<Uint8Array> | null = null;
  writable: WritableStream<Uint8Array> | null = null;
  private waiting: (() => void)[] = [];
  hold = false;
  unplugged = false;
  closeMs = 0;
  /** How long the port takes to drop what it still has to send. */
  abortMs = 0;
  /** What was written since the port last opened. */
  written: string[] = [];

  constructor(readonly portId: string) {
    super();
  }

  getInfo() {
    return { usbVendorId: 1, usbProductId: 2 };
  }

  async open(): Promise<void> {
    if (this.unplugged) throw new Error('Failed to open serial port');
    if (this.isOpen) throw new DOMException('The port is already open.', 'InvalidStateError');
    if (this.hold) await new Promise<void>((resolve) => this.waiting.push(resolve));
    const written: string[] = [];
    this.written = written;
    this.readable = new ReadableStream();
    this.writable = new WritableStream({
      write: (bytes) => {
        written.push(new TextDecoder().decode(bytes));
      },
      abort: () =>
        this.abortMs > 0
          ? new Promise((resolve) => setTimeout(resolve, this.abortMs))
          : Promise.resolve(),
    });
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

  async close(): Promise<void> {
    if (this.readable?.locked || this.writable?.locked) {
      throw new TypeError('Cannot cancel a locked stream');
    }
    if (this.closeMs > 0) await new Promise((resolve) => setTimeout(resolve, this.closeMs));
    this.readable = null;
    this.writable = null;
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
  let opens: {
    kind: LinkKind;
    peer: string;
    settled: boolean;
    succeed: () => void;
    fail: () => void;
  }[];
  /** Where each write went: the kind of link and the peer it had at that time. */
  let writes: string[];
  let lost: Record<LinkKind, Set<() => void>>;
  /** What a NET Console radio answers to `--info`. Null when it stays silent. */
  let infoReply: string | null;
  let tcpData: Set<(bytes: Uint8Array) => void>;
  /** Pending while main is still closing a Bluetooth link. */
  let bleClose: Promise<void>;
  let finishBleClose: () => void;
  let endOther: () => void;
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
        kind,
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
    await import('../lib/meshcom/meshcomOperatorCallsign');
    await import('../hooks/openMeshComTransport');
    await ensureMeshcomProtocolLoaded();
  });

  beforeEach(() => {
    links = { tcp: null, udp: null, ble: null };
    opens = [];
    writes = [];
    lost = { tcp: new Set(), udp: new Set(), ble: new Set() };
    infoReply = null;
    bleClose = Promise.resolve();
    finishBleClose = () => {};
    endOther = () => {};
    tcpData = new Set();
    const api = window.electronAPI;
    const { tcp, udp } = api.meshcom;
    spies = [
      vi.spyOn(console, 'error').mockImplementation(() => {}),
      vi.spyOn(console, 'warn').mockImplementation(() => {}),
      vi.spyOn(tcp, 'connect').mockImplementation((host) => open('tcp', host)),
      vi.spyOn(tcp, 'write').mockImplementation((bytes) => {
        const command = new TextDecoder().decode(new Uint8Array(bytes));
        if (infoReply !== null && links.tcp !== null && command.includes('--info')) {
          const reply = new TextEncoder().encode(`...Call: <${infoReply}> ...ID 00AABBCC\r\n`);
          setTimeout(() => {
            for (const cb of [...tcpData]) cb(reply);
          }, 5);
        }
        return write('tcp');
      }),
      vi.spyOn(tcp, 'onData').mockImplementation((cb) => {
        tcpData.add(cb);
        return () => tcpData.delete(cb);
      }),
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
      vi.spyOn(api, 'disconnectGatt').mockImplementation(async () => {
        endBle();
        for (const entry of opens) if (entry.kind === 'ble' && !entry.settled) entry.fail();
        // Main reports the end of the link before it answers.
        await new Promise((resolve) => setTimeout(resolve, 1));
        await bleClose;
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
    // The driver's lifecycle gate is app-wide: an open or close that never ends would hold it.
    finishBleClose();
    endOther();
    for (let i = 0; i < 5; i++) {
      for (const entry of opens) if (!entry.settled) entry.fail();
      await advance(4_000);
    }
    await cancel();
    await advance(10_000);
    unmount();
    vi.useRealTimers();
    // A leaked link stays in the app-wide driver, where the next test would find it.
    for (const id of Object.keys(useIdentityStore.getState().identities)) {
      await connectionDriver.removeIdentity(id);
    }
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

  /** The user picks a radio and it connects. `nth` is which open that is. */
  async function connectTo(type: Exclude<ConnectType, 'serial'>, peer: string, nth: number) {
    const settled = await pick(type, peer);
    (await openNumber(nth, peer)).succeed();
    await runUntil(() => settled() !== 'pending');
    expect(app.current.state.status).toBe('configured');
  }

  function loseLink(kind: LinkKind): void {
    links[kind] = null;
    act(() => {
      for (const cb of [...lost[kind]]) cb();
    });
  }

  /** The radio at `peer` is in use, loses its link, and the app starts to open it again. */
  async function reconnectOpening(
    type: Exclude<ConnectType, 'serial' | 'ble'>,
    peer: string,
  ): Promise<(typeof opens)[number]> {
    await connectTo(type, peer, 1);
    loseLink(LINK_OF[type]);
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

  describe.each(['in use', 'lost'] as const)('with an older tcp radio %s', (older) => {
    it.each(['udp', 'ble'] as const)(
      'closes a %s link that opens after a wake, before the reconnect',
      async (type) => {
        await connectTo('tcp', '10.0.0.6', 1);
        await pick(type, '10.0.0.7');
        const pending = await openNumber(2, '10.0.0.7');
        if (older === 'lost') links.tcp = null;
        act(() => {
          app.current.onPowerResume?.();
        });
        pending.succeed();
        await advance(500);
        await cancel();
        await advance(20_000);

        expect({ links, status: app.current.state.status }).toEqual({
          links: { tcp: null, udp: null, ble: null },
          status: 'disconnected',
        });
      },
    );
  });

  /** Another protocol waits its turn in the driver, and then holds it until the test ends that. */
  function queueOtherProtocol(): () => void {
    const [identityId] = Object.entries(useIdentityStore.getState().identities).find(
      ([, identity]) => identity.protocol.type === 'meshtastic',
    )!;
    const handle = {};
    const protocol = {
      type: 'meshtastic',
      identitySignature: () => null,
      destroyDevice: () => new Promise<void>((resolve) => (endOther = resolve)),
    } as unknown as Protocol;
    connectionDriver.registerExternalTransport(
      identityId,
      protocol,
      handle,
      'http',
      { type: 'http', host: '10.0.0.9' },
      () => {},
    );
    void connectionDriver.disconnectTransport(connectionDriver.findTransportIdForHandle(handle)!);
    return () => {
      endOther();
    };
  }

  /** The user sends a chat message, the way the chat panel does. */
  async function chat(text: string): Promise<void> {
    const identityId = useIdentityStore.getState().activeIdentityId ?? '';
    await act(async () => {
      sendChatOnIdentity(identityId, { text, channelIndex: 0 });
      await vi.advanceTimersByTimeAsync(500);
    });
  }

  describe('while the Bluetooth link it replaced is still closing', () => {
    async function pickNewer(type: Exclude<ConnectType, 'serial'>): Promise<() => string> {
      await connectTo('ble', '10.0.0.7', 1);
      bleClose = new Promise((resolve) => (finishBleClose = resolve));
      const second = await pick(type, '10.0.0.8');
      (await openNumber(2, '10.0.0.8')).succeed();
      await runUntil(() => links.ble === null);
      return second;
    }

    const network = [
      { type: 'tcp', kind: 'tcp' },
      { type: 'http', kind: 'tcp' },
      { type: 'netconsole', kind: 'tcp' },
      { type: 'udp', kind: 'udp' },
    ] as const;

    it.each(network)('a newer $type radio is already in use', async ({ type, kind }) => {
      const second = await pickNewer(type);

      expect({ connect: second(), status: app.current.state.status }).toEqual({
        connect: 'done',
        status: 'configured',
      });
      finishBleClose();
      await expectOnlyLink(second, { [kind]: '10.0.0.8' });
    });

    it.each(network)('a newer $type radio that drops is opened again', async ({ type, kind }) => {
      const second = await pickNewer(type);

      loseLink(kind);
      finishBleClose();
      (await openNumber(3, '10.0.0.8')).succeed();
      await runUntil(() => app.current.state.status === 'configured');

      await expectOnlyLink(second, { [kind]: '10.0.0.8' });
    });

    it('a cancelled connect stays cancelled', async () => {
      const second = await pickNewer('tcp');

      await cancel();
      finishBleClose();
      await runUntil(() => second() !== 'pending');
      await advance(20_000);

      expect({ links, status: app.current.state.status }).toEqual({
        links: { tcp: null, udp: null, ble: null },
        status: 'disconnected',
      });
    });
  });

  it('a Bluetooth radio is replaced by the Bluetooth radio the user picks next', async () => {
    await connectTo('ble', 'aa:aa', 1);
    const second = await pick('ble', 'bb:bb');
    await advance(500);
    (await openNumber(2, 'bb:bb')).succeed();

    await expectOnlyLink(second, { ble: 'bb:bb' });
  });

  describe.each(takeovers)('a Bluetooth radio is picked $how', ({ before }) => {
    it('while another one is opening', async () => {
      await pick('ble', 'aa:aa');
      const first = await openNumber(1, 'aa:aa');
      await before();
      const second = await pick('ble', 'bb:bb');

      first.succeed();
      (await openNumber(2, 'bb:bb')).succeed();

      await expectOnlyLink(second, { ble: 'bb:bb' });
    });

    it('while a lost one is opened again', async () => {
      await connectTo('ble', 'aa:aa', 1);
      loseLink('ble');
      const reconnect = await openNumber(2, 'aa:aa');
      await before();
      const second = await pick('ble', 'bb:bb');

      reconnect.succeed();
      (await openNumber(3, 'bb:bb')).succeed();

      await expectOnlyLink(second, { ble: 'bb:bb' });
    });
  });

  it.each([...otherKind, { oldType: 'udp', newType: 'udp', kind: 'udp' } as const])(
    'the older $oldType radio drops while the picked $newType radio is opening',
    async ({ oldType, newType, kind }) => {
      await connectTo(oldType, '10.0.0.7', 1);
      const second = await pick(newType, '10.0.0.8');
      const newer = await openNumber(2, '10.0.0.8');

      loseLink(LINK_OF[oldType]);
      await advance(10_000);

      expect({ status: app.current.state.status, opens: opens.length }).toEqual({
        status: 'connecting',
        opens: 2,
      });
      newer.succeed();
      await expectOnlyLink(second, { [kind]: '10.0.0.8' });
    },
  );

  it.each([
    { inUse: 'tcp', peer: '10.0.0.7' },
    { inUse: 'ble', peer: 'aa:aa' },
  ] as const)(
    'a radio picked after a cancel survives a wake while the cancelled one is still opening ($inUse)',
    async ({ inUse, peer }) => {
      await connectTo(inUse, peer, 1);
      await pick('ble', 'bb:bb');
      const cancelled = await openNumber(2, 'bb:bb');
      await cancel();
      await pick('tcp', '10.0.0.8');
      act(() => {
        app.current.onPowerResume?.();
      });
      await advance(500);

      cancelled.fail();
      // The wake replaced the pick itself. Its own reconnect then opens the same radio.
      (await openNumber(3, '10.0.0.8')).succeed();
      (await openNumber(4, '10.0.0.8')).succeed();
      await runUntil(() => app.current.state.status === 'configured');

      await expectOnlyLink(() => 'done', { tcp: '10.0.0.8' });
    },
  );

  it('a failed connect that ends late does not end the one the user made since', async () => {
    await connectTo('tcp', '10.0.0.7', 1);
    const [failed] = await driverOpens();
    const otherConnectEnds = queueOtherProtocol();
    let ended = false;
    act(() => {
      void getMeshcomSession()
        .handleRfConnectFailure('tcp', failed.identityId)
        .then(() => (ended = true));
    });
    const second = await pick('udp', '10.0.0.8');

    otherConnectEnds();
    const newer = await openNumber(2, '10.0.0.8');
    expect({ ended, status: app.current.state.status }).toEqual({
      ended: true,
      status: 'connecting',
    });
    newer.succeed();
    await expectOnlyLink(second, { udp: '10.0.0.8' });
  });

  it('the radio in use drops after a second pick has replaced the first', async () => {
    await connectTo('tcp', '10.0.0.7', 1);
    await pick('udp', '10.0.0.8');
    const first = await openNumber(2, '10.0.0.8');
    const second = await pick('ble', '10.0.0.9');
    first.fail();
    const newer = await openNumber(3, '10.0.0.9');

    loseLink('tcp');
    await advance(10_000);

    expect({ status: app.current.state.status, opens: opens.length }).toEqual({
      status: 'connecting',
      opens: 3,
    });
    newer.succeed();
    await expectOnlyLink(second, { ble: '10.0.0.9' });
  });

  describe('a picked radio that cannot be opened', () => {
    it.each([
      ...sameKind,
      ...otherKind,
      { oldType: 'ble', newType: 'udp' } as const,
      { oldType: 'ble', newType: 'ble' } as const,
    ])('leaves nothing connected: $newType instead of $oldType', async ({ oldType, newType }) => {
      await connectTo(oldType, '10.0.0.7', 1);
      const second = await pick(newType, '10.0.0.8');

      (await openNumber(2, '10.0.0.8')).fail();
      await runUntil(() => second() !== 'pending');
      await advance(5_000);

      expect({ status: app.current.state.status, links }).toEqual({
        status: 'disconnected',
        links: { tcp: null, udp: null, ble: null },
      });
    });

    it('leaves the radio alone that the user picks while the older one is still closing', async () => {
      await connectTo('ble', 'aa:aa', 1);
      bleClose = new Promise((resolve) => (finishBleClose = resolve));
      const second = await pick('udp', '10.0.0.8');
      (await openNumber(2, '10.0.0.8')).fail();
      await runUntil(() => second() !== 'pending');
      const third = await pick('tcp', '10.0.0.9');
      await advance(1_000);

      finishBleClose();
      (await openNumber(3, '10.0.0.9')).succeed();
      await expectOnlyLink(third, { tcp: '10.0.0.9' });
    });
  });

  it('a message the older KISS radio never confirms does not close the newer one', async () => {
    await connectTo('http', '10.0.0.7', 1);
    act(() => {
      const handle = connectionDriver.getHandle(
        useIdentityStore.getState().activeIdentityId ?? '',
      ) as MeshComDeviceHandle;
      handle.operatorCallsign = 'N0CALL-1';
    });
    writes = [];
    await chat('hello');
    expect(writes).toEqual(['tcp 10.0.0.7']);
    const second = await pick('http', '10.0.0.8');
    const newer = await openNumber(2, '10.0.0.8');
    const otherConnectEnds = queueOtherProtocol();
    newer.succeed();
    await runUntil(() => second() !== 'pending');

    await advance(10_000);

    expect({ connect: second(), tcp: links.tcp }).toEqual({ connect: 'done', tcp: '10.0.0.8' });
    otherConnectEnds();
    await expectOnlyLink(second, { tcp: '10.0.0.8' });
  });

  describe('a chat message', () => {
    it.each([
      { oldType: 'udp', newType: 'ble', kind: 'ble' },
      { oldType: 'ble', newType: 'udp', kind: 'udp' },
      { oldType: 'http', newType: 'udp', kind: 'udp' },
    ] as const)(
      'goes to the $newType radio picked while a $oldType radio was in use',
      async ({ oldType, newType, kind }) => {
        await connectTo(oldType, '10.0.0.7', 1);
        const second = await pick(newType, '10.0.0.8');
        (await openNumber(2, '10.0.0.8')).succeed();
        await expectOnlyLink(second, { [kind]: '10.0.0.8' });
        writes = [];

        await chat('hello');

        expect(writes).toEqual([`${kind} 10.0.0.8`]);
      },
    );

    it('goes to the radio the user picked again right after its link dropped', async () => {
      await connectTo('udp', '10.0.0.7', 1);
      loseLink('udp');
      const second = await pick('udp', '10.0.0.7');
      (await openNumber(2, '10.0.0.7')).succeed();
      await expectOnlyLink(second, { udp: '10.0.0.7' });
      writes = [];

      await chat('hello');

      expect(writes).toEqual(['udp 10.0.0.7']);
    });

    it('still goes to the radio in use while a newer connect is opening', async () => {
      await connectTo('udp', '10.0.0.7', 1);
      await pick('ble', '10.0.0.8');
      await openNumber(2, '10.0.0.8');
      writes = [];

      await chat('hello');

      expect(writes).toEqual(['udp 10.0.0.7']);
    });
  });

  describe('the settings of a NET Console radio', () => {
    const shown = () => app.current.deviceCommands.settings?.callsign;

    it('are read again when the user returns to it from another radio', async () => {
      infoReply = 'N0CALL-1';
      await connectTo('netconsole', '10.0.0.7', 1);
      await runUntil(() => shown() === 'N0CALL-1');
      infoReply = 'N0CALL-2';
      await connectTo('netconsole', '10.0.0.8', 2);
      await runUntil(() => shown() === 'N0CALL-2');
      infoReply = 'N0CALL-3';
      await connectTo('netconsole', '10.0.0.7', 3);

      await runUntil(() => shown() === 'N0CALL-3');
    });

    it('are read again when the user picks it right after its link dropped', async () => {
      infoReply = 'N0CALL-1';
      await connectTo('netconsole', '10.0.0.7', 1);
      await runUntil(() => shown() === 'N0CALL-1');
      loseLink('tcp');
      infoReply = 'N0CALL-2';
      await connectTo('netconsole', '10.0.0.7', 2);

      await runUntil(() => shown() === 'N0CALL-2');
    });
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

    /** The radio on port A is in use. */
    async function connectPortA(): Promise<void> {
      saveLastConnection('meshcom', { type: 'serial', serialPortId: 'port-a' });
      const first = await pick('serial', '');
      await runUntil(() => first() !== 'pending');
      expect({ first: first(), a: portA.isOpen }).toEqual({ first: 'done', a: true });
    }

    async function dropPortA(): Promise<void> {
      act(() => {
        portA.dispatchEvent(new Event('disconnect'));
      });
      await advance(100);
      expect(portA.isOpen).toBe(false);
    }

    it('is opened again when it drops after the app connected it by itself', async () => {
      const settled = await pickAutomatic(portA);
      await runUntil(() => settled() !== 'pending');
      expect({ settled: settled(), a: portA.isOpen }).toEqual({ settled: 'done', a: true });

      await dropPortA();

      await runUntil(() => portA.isOpen && app.current.state.status === 'configured');
    });

    it('is opened again after a wake that its USB link survived', async () => {
      await connectPortA();
      const { written } = portA;

      act(() => {
        app.current.onPowerResume?.();
      });
      await runUntil(() => app.current.state.status === 'configured', 120);

      // Opened anew, not the link from before.
      expect({ a: portA.isOpen, anew: portA.written !== written }).toEqual({ a: true, anew: true });
      await advance(60_000);
      expect({ a: portA.isOpen, status: app.current.state.status }).toEqual({
        a: true,
        status: 'configured',
      });
    });

    it('is opened again when the user picks the radio in use once more', async () => {
      await connectPortA();

      const second = await pick('serial', '');
      await runUntil(() => second() !== 'pending');
      await advance(60_000);

      expect({ second: second(), a: portA.isOpen, status: app.current.state.status }).toEqual({
        second: 'done',
        a: true,
        status: 'configured',
      });
      await cancel();
      await advance(5_000);
      expect(portA.isOpen).toBe(false);
    });

    it('a USB radio in use is closed when the picked network radio cannot be opened', async () => {
      await connectPortA();
      const second = await pick('tcp', '10.0.0.8');

      (await openNumber(1, '10.0.0.8')).fail();
      await runUntil(() => second() !== 'pending');
      await advance(5_000);

      expect({ a: portA.isOpen, status: app.current.state.status }).toEqual({
        a: false,
        status: 'disconnected',
      });
    });

    describe('the last used USB radio cannot be opened', () => {
      it.each([
        { inUse: 'ble', why: 'its port is gone', port: 'port-gone', reselect: true },
        { inUse: 'ble', why: 'its port does not open', port: 'port-b', reselect: false },
        { inUse: 'tcp', why: 'its port is gone', port: 'port-gone', reselect: true },
        { inUse: 'tcp', why: 'its port does not open', port: 'port-b', reselect: false },
      ] as const)(
        'because $why: the $inUse radio it replaces stays closed',
        async ({ inUse, port, reselect }) => {
          await connectTo(inUse, '10.0.0.7', 1);
          portB.unplugged = true;

          const settled = await pickAutomatic(new FakePort(port));
          await runUntil(() => settled() !== 'pending');
          await advance(60_000);

          expect(settled()).toContain('failed');
          const { status, serialNeedsReselect } = app.current.state;
          expect({ status, serialNeedsReselect, opens: opens.length, links }).toEqual({
            status: 'disconnected',
            serialNeedsReselect: reselect,
            opens: 1,
            links: { tcp: null, udp: null, ble: null },
          });
        },
      );

      it.each([
        { how: 'picked', inUse: 'tcp' },
        { how: 'picked', inUse: 'ble' },
        { how: 'picked', inUse: 'usb' },
        { how: 'automatic', inUse: 'tcp' },
        { how: 'automatic', inUse: 'ble' },
        { how: 'automatic', inUse: 'usb' },
      ] as const)(
        '($how) and the computer wakes meanwhile: the $inUse radio it replaces is closed',
        async ({ how, inUse }) => {
          if (inUse === 'usb') await connectPortA();
          else await connectTo(inUse, '10.0.0.7', 1);
          saveLastConnection('meshcom', { type: 'serial', serialPortId: 'port-b' });
          portB.hold = true;
          const settled = how === 'picked' ? await pick('serial', '') : await pickAutomatic(portB);
          await runUntil(() => portB.opening);

          act(() => {
            app.current.onPowerResume?.();
          });
          portB.unplugged = true;
          portB.succeed();
          await runUntil(() => settled() !== 'pending');
          await runUntil(() => app.current.state.status === 'disconnected', 400);
          await advance(5_000);

          expect({ a: portA.isOpen, b: portB.isOpen, links }).toEqual({
            a: false,
            b: false,
            links: { tcp: null, udp: null, ble: null },
          });
        },
      );

      it('and no USB radio is opened later by itself', async () => {
        await connectPortA();
        portB.unplugged = true;
        const settled = await pickAutomatic(portB);
        await runUntil(() => settled() !== 'pending');
        portB.unplugged = false;
        const state = () => ({
          a: portA.isOpen,
          b: portB.isOpen,
          status: app.current.state.status,
        });
        expect(state()).toEqual({ a: false, b: false, status: 'disconnected' });

        // Longer than a USB radio may be silent before the app opens it again.
        await advance(400_000);

        expect(state()).toEqual({ a: false, b: false, status: 'disconnected' });
      });
    });

    describe.each(['is opening', 'has just opened'] as const)(
      'while the network radio that replaces a USB radio %s',
      (when) => {
        /** Another protocol's connect holds the driver, so the older link is not released yet. */
        async function replacePortA() {
          await connectPortA();
          const settled = await pick('tcp', '10.0.0.8');
          const newer = await openNumber(1, '10.0.0.8');
          const otherConnectEnds = queueOtherProtocol();
          if (when === 'has just opened') {
            newer.succeed();
            await runUntil(() => settled() !== 'pending');
          }
          return {
            finish: async () => {
              newer.succeed();
              otherConnectEnds();
              await expectOnlyLink(settled, { tcp: '10.0.0.8' });
              expect({ a: portA.isOpen, opens: opens.length }).toEqual({ a: false, opens: 1 });
            },
          };
        }

        it('unplugging the USB radio changes nothing', async () => {
          const { finish } = await replacePortA();

          act(() => {
            portA.dispatchEvent(new Event('disconnect'));
            routeSerialServiceDisconnect(portA as unknown as SerialPort);
          });
          await advance(10_000);

          await finish();
        });

        it('another protocol can take the USB port', async () => {
          portA.closeMs = 2_000;
          const { finish } = await replacePortA();

          let freeWhenClaimed: boolean | undefined;
          void releaseConflictingSerialSessionsUnlocked(
            'meshtastic',
            portA as unknown as SerialPort,
          ).then(() => (freeWhenClaimed = !portA.isOpen));
          await advance(5_000);

          expect(freeWhenClaimed).toBe(true);
          await finish();
        });
      },
    );

    it('another protocol that takes the port of the USB radio in use ends it for good', async () => {
      await connectPortA();
      const other = otherProtocolConnects('meshtastic', portA as unknown as SerialPort);

      const claimed = other.claim();
      await advance(60_000);

      expect(await claimed).toBe(true);
      expect({ a: portA.isOpen, status: app.current.state.status }).toEqual({
        a: false,
        status: 'disconnected',
      });
    });

    it('a USB radio whose port another protocol takes does not take it back after a wake', async () => {
      await connectPortA();
      const other = otherProtocolConnects('meshtastic', portA as unknown as SerialPort);
      act(() => {
        app.current.onPowerResume?.();
      });
      await advance(10_000);

      const claimed = other.claim();
      await advance(60_000);

      expect(await claimed).toBe(true);
      expect({ a: portA.isOpen, status: app.current.state.status }).toEqual({
        a: false,
        status: 'disconnected',
      });
    });

    it('a USB radio that was just disconnected stays so when another protocol takes its port', async () => {
      await connectPortA();
      const other = otherProtocolConnects('meshtastic', portA as unknown as SerialPort);
      await cancel();

      const claimed = other.claim();
      await advance(60_000);

      expect(await claimed).toBe(true);
      expect({ a: portA.isOpen, status: app.current.state.status }).toEqual({
        a: false,
        status: 'disconnected',
      });
    });

    it.each(takeovers)(
      'a USB radio that opens late is closed when another one was picked twice, $how',
      async ({ before }) => {
        const pickPort = (port: FakePort) => {
          saveLastConnection('meshcom', { type: 'serial', serialPortId: port.portId });
          return pick('serial', '');
        };
        portB.hold = true;
        await pickPort(portB);
        await runUntil(() => portB.opening);
        await before();
        await pickPort(portA);
        await before();
        const last = await pickPort(portA);

        portB.succeed();
        await runUntil(() => last() !== 'pending');
        await advance(30_000);

        expect({ connect: last(), a: portA.isOpen, b: portB.isOpen }).toEqual({
          connect: 'done',
          a: true,
          b: false,
        });
      },
    );

    it('another protocol that opens another USB radio keeps the one picked during a reconnect', async () => {
      // MeshCom last used the port that the other protocol opens now.
      const signature = { usbVendorId: 7, usbProductId: 8 };
      portB.getInfo = () => signature;
      localStorage.setItem('mesh-client:lastSerialPortSignature', JSON.stringify(signature));
      await connectTo('tcp', '10.0.0.7', 1);
      loseLink('tcp');
      const reconnect = await openNumber(2, '10.0.0.7');
      const other = otherProtocolConnects('meshtastic', portB as unknown as SerialPort);
      saveLastConnection('meshcom', { type: 'serial', serialPortId: 'port-a' });
      const settled = await pick('serial', '');
      await advance(500);

      reconnect.succeed();
      void other.claim();
      await runUntil(() => settled() !== 'pending');
      await advance(30_000);

      expect({ a: portA.isOpen, status: app.current.state.status }).toEqual({
        a: true,
        status: 'configured',
      });
    });

    describe('another protocol takes the port of the USB radio in use while a newer one is picked', () => {
      async function pickWhileClosing(pickNewer: () => Promise<() => string>) {
        await connectPortA();
        const other = otherProtocolConnects('meshtastic', portA as unknown as SerialPort);
        portA.closeMs = 3_000;
        const claimed = other.claim();
        await advance(1_000);
        const settled = await pickNewer();
        await advance(20_000);
        expect(await claimed).toBe(true);
        expect(portA.isOpen).toBe(false);
        return settled;
      }

      it.each([
        { type: 'tcp', kind: 'tcp', peer: '10.0.0.8' },
        { type: 'udp', kind: 'udp', peer: '10.0.0.8' },
        { type: 'ble', kind: 'ble', peer: 'bb:bb' },
      ] as const)('a $type radio connects', async ({ type, kind, peer }) => {
        const settled = await pickWhileClosing(() => pick(type, peer));

        await runUntil(() => opens.at(-1)?.peer === peer);
        opens.at(-1)!.succeed();
        await expectOnlyLink(settled, { [kind]: peer });
      });

      it('another USB radio connects', async () => {
        const settled = await pickWhileClosing(() => {
          saveLastConnection('meshcom', { type: 'serial', serialPortId: 'port-b' });
          return pick('serial', '');
        });

        await expectOnlyLink(settled, {});
        expect(portB.isOpen).toBe(true);
      });
    });

    describe('another protocol takes the port of the USB radio in use at the same moment', () => {
      /** `start` and the claim run in one go, before the connect gets to open anything. */
      async function claimPortAWith(start: () => void): Promise<void> {
        await connectPortA();
        const other = otherProtocolConnects('meshtastic', portA as unknown as SerialPort);
        saveLastConnection('meshcom', { type: 'serial', serialPortId: 'port-b' });
        let portFree: boolean | undefined;
        await act(async () => {
          start();
          void other.claim().then((free) => (portFree = free));
          await vi.advanceTimersByTimeAsync(0);
        });
        await advance(20_000);
        expect(portFree).toBe(true);
      }

      describe.each([0, 5])('and closing it takes %i ms', (abortMs) => {
        it.each(['user', 'app'] as const)(
          'the USB radio that the %s picks connects, and is opened again when it drops',
          async (who) => {
            portA.abortMs = abortMs;
            let settled = 'pending';
            await claimPortAWith(() => {
              const connect =
                who === 'user'
                  ? getMeshcomSession().connect('serial')
                  : getMeshcomSession().connectAutomatic('serial', undefined, 'port-b');
              void connect.then(
                () => (settled = 'done'),
                (e: unknown) => (settled = `failed: ${String(e)}`),
              );
            });
            const state = () => ({
              settled,
              a: portA.isOpen,
              b: portB.isOpen,
              status: app.current.state.status,
            });
            const inUse = { settled: 'done', a: false, b: true, status: 'configured' };
            expect(state()).toEqual(inUse);

            act(() => {
              portB.dispatchEvent(new Event('disconnect'));
            });
            await advance(100);
            expect(portB.isOpen).toBe(false);
            await advance(60_000);
            expect(state()).toEqual(inUse);
          },
        );
      });

      it('after a wake ended the connect just picked, the port stays free', async () => {
        await connectPortA();
        await act(async () => {
          void getMeshcomSession().connect('serial');
          app.current.onPowerResume?.();
          await vi.advanceTimersByTimeAsync(0);
        });
        await runUntil(() => app.current.state.status === 'configured', 120);
        const other = otherProtocolConnects('meshtastic', portA as unknown as SerialPort);

        const claimed = other.claim();
        await advance(60_000);

        expect(await claimed).toBe(true);
        expect({ a: portA.isOpen, status: app.current.state.status }).toEqual({
          a: false,
          status: 'disconnected',
        });
      });
    });

    it('a radio picked while the port closes for another protocol connects', async () => {
      await connectPortA();
      const other = otherProtocolConnects('meshtastic', portA as unknown as SerialPort);
      portA.abortMs = 500;
      let portFree: boolean | undefined;
      void other.claim().then((free) => (portFree = free));
      await advance(100);
      const settled = await pick('tcp', '10.0.0.8');
      await advance(5_000);

      (await openNumber(1, '10.0.0.8')).succeed();
      await expectOnlyLink(settled, { tcp: '10.0.0.8' });
      expect(portFree).toBe(true);
    });

    it('another protocol can take the port when a wake comes after another USB radio is picked', async () => {
      await connectPortA();
      const other = otherProtocolConnects('meshtastic', portA as unknown as SerialPort);
      saveLastConnection('meshcom', { type: 'serial', serialPortId: 'port-b' });
      const settled = await pick('serial', '');
      act(() => {
        app.current.onPowerResume?.();
      });
      await advance(10_000);

      const claimed = other.claim();
      await advance(10_000);

      expect(await claimed).toBe(true);
      await expectOnlyLink(settled, {});
      expect({ a: portA.isOpen, b: portB.isOpen }).toEqual({ a: false, b: true });
    });

    // The other protocol's turn in the driver comes before the newer connect may open its link.
    describe.each([
      'right away',
      'after another one',
      'after a disconnect',
      'as a reconnect starts',
      'during a reconnect',
    ] as const)(
      'another protocol can take the port of the USB radio in use while a connect waits, picked %s',
      (when) => {
        async function takePortA(pickNewer: () => Promise<() => string>): Promise<() => string> {
          await connectPortA();
          const other = otherProtocolConnects('meshtastic', portA as unknown as SerialPort);
          if (when === 'after another one') await pick('tcp', '10.0.0.7');
          if (when === 'after a disconnect') await cancel();
          if (when === 'as a reconnect starts' || when === 'during a reconnect') {
            act(() => {
              app.current.onPowerResume?.();
            });
            await advance(when === 'during a reconnect' ? 10_000 : 100);
          }
          const settled = await pickNewer();

          const claimed = other.claim();
          await advance(10_000);

          expect(await claimed).toBe(true);
          if (when === 'after another one') (await openNumber(1, '10.0.0.7')).succeed();
          return settled;
        }

        it.each([
          { type: 'tcp', kind: 'tcp', peer: '10.0.0.8' },
          { type: 'udp', kind: 'udp', peer: '10.0.0.8' },
          { type: 'ble', kind: 'ble', peer: 'bb:bb' },
        ] as const)('for a $type radio', async ({ type, kind, peer }) => {
          const settled = await takePortA(() => pick(type, peer));

          await runUntil(() => opens.at(-1)?.peer === peer);
          opens.at(-1)!.succeed();
          await expectOnlyLink(settled, { [kind]: peer });
          expect(portA.isOpen).toBe(false);
        });

        it('for another USB radio', async () => {
          const settled = await takePortA(() => {
            saveLastConnection('meshcom', { type: 'serial', serialPortId: 'port-b' });
            return pick('serial', '');
          });

          await expectOnlyLink(settled, {});
          expect({ a: portA.isOpen, b: portB.isOpen }).toEqual({ a: false, b: true });
        });
      },
    );

    describe('after the radio dropped and the app opened it again', () => {
      beforeEach(async () => {
        await connectPortA();
        await dropPortA();
        await runUntil(() => portA.isOpen && app.current.state.status === 'configured');
        await advance(5_000);
      });

      it.each([
        { what: 'a chat message', send: () => chat('hello'), wire: 'hello' },
        {
          what: 'a position',
          send: () => app.current.sendPositionToDevice(40, -105),
          wire: '--setlat 40',
        },
        {
          what: 'a new owner',
          send: () =>
            app.current.setOwner({ longName: 'N0CALL-1', shortName: 'Test', isLicensed: true }),
          wire: '--setcall N0CALL-1',
        },
        {
          what: 'an MHEARD request',
          send: () => app.current.requestMeshcomMheard(1),
          wire: '--mheard',
        },
      ])('$what reaches it', async ({ send, wire }) => {
        let result = 'pending';
        const before = portA.written.length;
        await act(async () => {
          void send().then(
            () => (result = 'done'),
            (e: unknown) => (result = String(e)),
          );
          await vi.advanceTimersByTimeAsync(20_000);
        });

        expect({ result, sent: portA.written.slice(before).join('') }).toEqual({
          result: 'done',
          sent: expect.stringContaining(wire) as string,
        });
      });
    });

    it('a chat message reaches the port opened again while another protocol connects', async () => {
      await connectPortA();
      portA.hold = true;
      await dropPortA();
      await runUntil(() => portA.opening);
      const otherConnectEnds = queueOtherProtocol();
      portA.succeed();
      await runUntil(() => portA.isOpen);
      await advance(5_000);
      const before = portA.written.length;

      await chat('hello');

      expect({
        status: app.current.state.status,
        sent: portA.written.slice(before).join(''),
      }).toEqual({ status: 'configured', sent: expect.stringContaining('hello') as string });
      otherConnectEnds();
    });

    describe('the port is free for another protocol after a newer tcp connect', () => {
      /** Meshtastic opens port A, and asks the other protocols to let go of it first. */
      async function meshtasticTakesPortA(): Promise<void> {
        await act(async () => {
          await releaseConflictingSerialSessionsUnlocked(
            'meshtastic',
            portA as unknown as SerialPort,
          );
          await vi.advanceTimersByTimeAsync(1_000);
        });
      }

      it.each([
        { when: 'it was in use', drop: () => Promise.resolve() },
        { when: 'it had dropped', drop: dropPortA },
      ])('when $when', async ({ drop }) => {
        await connectPortA();
        await drop();
        const second = await pick('tcp', '10.0.0.8');
        (await openNumber(1, '10.0.0.8')).succeed();
        await expectOnlyLink(second, { tcp: '10.0.0.8' });

        await meshtasticTakesPortA();

        expect({ a: portA.isOpen, tcp: links.tcp, status: app.current.state.status }).toEqual({
          a: false,
          tcp: '10.0.0.8',
          status: 'configured',
        });
      });

      it('when it opened late', async () => {
        saveLastConnection('meshcom', { type: 'serial', serialPortId: 'port-a' });
        portA.hold = true;
        await pick('serial', '');
        await runUntil(() => portA.opening);
        const second = await pick('tcp', '10.0.0.8');
        portA.succeed();
        (await openNumber(1, '10.0.0.8')).succeed();
        await expectOnlyLink(second, { tcp: '10.0.0.8' });

        await meshtasticTakesPortA();

        expect({ a: portA.isOpen, tcp: links.tcp, status: app.current.state.status }).toEqual({
          a: false,
          tcp: '10.0.0.8',
          status: 'configured',
        });
      });
    });

    it('device commands are not offered after a switch to KISS', async () => {
      await connectPortA();
      expect(app.current.deviceCommands.available).toBe(true);

      const second = await pick('http', '10.0.0.8');
      (await openNumber(1, '10.0.0.8')).succeed();
      await expectOnlyLink(second, { tcp: '10.0.0.8' });

      expect(app.current.deviceCommands.available).toBe(false);
    });

    describe.each(['the user', 'the app'] as const)(
      'a port that dropped, and that %s opens again',
      (who) => {
        it.each(['tcp', 'serial'] as const)(
          'is closed when it opens after a newer %s connect',
          async (newType) => {
            saveLastConnection('meshcom', { type: 'serial', serialPortId: 'port-a' });
            const first = await pick('serial', '');
            await runUntil(() => first() !== 'pending');
            expect({ first: first(), a: portA.isOpen }).toEqual({ first: 'done', a: true });
            portA.hold = true;
            act(() => {
              portA.dispatchEvent(new Event('disconnect'));
            });
            if (who === 'the user') await pick('serial', '');
            await runUntil(() => portA.opening);

            saveLastConnection('meshcom', { type: 'serial', serialPortId: 'port-b' });
            const second = await pick(newType, newType === 'tcp' ? '10.0.0.8' : '');
            portA.succeed();
            if (newType === 'tcp') (await openNumber(1, '10.0.0.8')).succeed();
            await runUntil(() => second() !== 'pending');
            await advance(5_000);

            expect({
              connect: second(),
              a: portA.isOpen,
              b: portB.isOpen,
              tcp: links.tcp,
            }).toEqual({
              connect: 'done',
              a: false,
              b: newType === 'serial',
              tcp: newType === 'tcp' ? '10.0.0.8' : null,
            });
          },
        );
      },
    );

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

  describe('while an auto-reconnect still searches for its Bluetooth radio', () => {
    let scanEnds: (() => void) | undefined;

    beforeEach(() => {
      scanEnds = undefined;
      spies.push(
        vi.spyOn(window.electronAPI, 'startGattScanning').mockImplementation(
          () =>
            new Promise((resolve) => {
              scanEnds = () => {
                resolve({ ok: true });
              };
            }),
        ),
      );
    });

    /** Waits for the next scan. Returns what ends it. */
    async function nextScan(): Promise<() => void> {
      await runUntil(() => scanEnds !== undefined);
      const end = scanEnds!;
      scanEnds = undefined;
      return end;
    }

    const newer = [
      { type: 'ble', peer: 'bb:bb' },
      { type: 'ble', peer: 'aa:aa' },
      { type: 'tcp', peer: '10.0.0.8' },
      { type: 'udp', peer: '10.0.0.8' },
    ] as const;

    it.each(takeovers.flatMap((takeover) => newer.map((radio) => ({ ...takeover, ...radio }))))(
      'keeps a newer $type radio at $peer picked $how',
      async ({ before, type, peer }) => {
        await connectTo('ble', 'aa:aa', 1);
        loseLink('ble');
        await runUntil(() => scanEnds !== undefined);
        await before();
        const second = await pick(type, peer);
        (await openNumber(2, peer)).succeed();
        await runUntil(() => second() !== 'pending');

        scanEnds?.();
        await advance(10_000);

        expect(opens.map((o) => o.peer)).toEqual(['aa:aa', peer]);
        await expectOnlyLink(second, { [type]: peer });
      },
    );

    it.each(newer)('opens a newer $type radio at $peer again when it drops', async (radio) => {
      const { type, peer } = radio;
      await connectTo('ble', 'aa:aa', 1);
      loseLink('ble');
      const endOldScan = await nextScan();
      await connectTo(type, peer, 2);

      loseLink(type);
      await advance(1_000);
      expect(app.current.state.status).toBe('reconnecting');
      endOldScan();
      if (type === 'ble') (await nextScan())();
      (await openNumber(3, peer)).succeed();
      await runUntil(() => app.current.state.status === 'configured');

      await expectOnlyLink(() => 'done', { [type]: peer });
    });

    it('still opens the radio when nothing replaced it', async () => {
      await connectTo('ble', 'aa:aa', 1);
      loseLink('ble');
      await runUntil(() => scanEnds !== undefined);

      scanEnds?.();
      (await openNumber(2, 'aa:aa')).succeed();

      await expectOnlyLink(() => 'done', { ble: 'aa:aa' });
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
      // As in App.tsx: MeshCom's recovery runs 24 s after the wake.
      unmountRecovery = renderHook(() => {
        usePowerRecovery({
          callbacksByProtocol: {
            meshtastic: other,
            meshcore: other,
            reticulum: other,
            meshcom: {
              onPowerSuspend: () => {
                app.current.onPowerSuspend?.();
              },
              onPowerResume: () => {
                app.current.onPowerResume?.();
              },
            },
          },
        });
      }).unmount;
    });
    afterEach(() => {
      unmountRecovery();
    });

    /** The "attempt n of m" that the app shows. */
    function shownProgress() {
      return selectProtocolConnectionDiagnostics(
        useConnectionDiagnosticsStore.getState(),
        'meshcom',
      ).reconnect;
    }

    /** Lets time pass. Every open fails at once. Returns when, and what the app showed then. */
    async function failOpensFor(seconds: number) {
      const failed: { at: number; shown: string }[] = [];
      for (let i = 0; i < seconds * 4; i++) {
        await advance(250);
        for (const entry of opens) {
          if (entry.settled) continue;
          const progress = shownProgress();
          failed.push({
            at: Date.now(),
            shown: `${progress?.attempt} of ${progress?.maxAttempts}`,
          });
          entry.fail();
        }
      }
      return failed;
    }

    /** The radio loses its link at the wake. Returns once the recovery began a new first wait. */
    async function recoveryDuringFourthWait(type: 'tcp' | 'udp' | 'ble', peer: string) {
      await connectTo(type, peer, 1);
      act(() => {
        suspend();
        resume();
      });
      loseLink(type);
      await failOpensFor(20);
      expect(opens).toHaveLength(4);
      expect(shownProgress()?.attempt).toBe(4);
      await runUntil(() => shownProgress()?.attempt === 1, 6);
      expect(app.current.state.status).toBe('reconnecting');
    }

    it.each([
      { type: 'tcp', peer: '10.0.0.7' },
      { type: 'udp', peer: '10.0.0.7' },
      { type: 'ble', peer: 'aa:aa' },
    ] as const)('opens the $type radio again after the first wait', async ({ type, peer }) => {
      await recoveryDuringFourthWait(type, peer);

      await advance(1_500);
      expect(opens).toHaveLength(4);
      (await openNumber(5, peer)).succeed();

      await expectOnlyLink(() => 'done', { [type]: peer });
      expect(opens).toHaveLength(5);
    });

    it('tries a radio that stays away the usual number of times, then stops', async () => {
      await recoveryDuringFourthWait('tcp', '10.0.0.7');
      const began = Date.now();

      const failed = await failOpensFor(70);

      expect(failed.map(({ shown }) => shown)).toEqual([
        '1 of 5',
        '2 of 5',
        '3 of 5',
        '4 of 5',
        '5 of 5',
      ]);
      const waits = failed.map(({ at }, i) => at - (failed[i - 1]?.at ?? began));
      expect(waits.map((ms) => Math.round(ms / 1_000))).toEqual([2, 4, 8, 16, 32]);
      expect(app.current.state.status).toBe('disconnected');
      expect(await failOpensFor(300)).toEqual([]);
    });

    // The wait looks for a change twice a second, so it ends a moment after the recovery.
    describe.each([
      { moment: 'before that wait has ended', laterMs: 0, attempt: 3 },
      { moment: 'after that wait has ended', laterMs: 600, attempt: 1 },
    ])('and the user acts $moment', ({ laterMs, attempt }) => {
      beforeEach(async () => {
        await connectTo('tcp', '10.0.0.7', 1);
        loseLink('tcp');
        for (let i = 0; i < 40 && shownProgress()?.attempt !== 3; i++) await failOpensFor(0.25);
        act(() => {
          app.current.onPowerResume?.();
        });
        await advance(laterMs);
        expect(opens).toHaveLength(3);
        expect(shownProgress()?.attempt).toBe(attempt);
      });

      it('stays cancelled', async () => {
        await cancel();

        expect(await failOpensFor(120)).toEqual([]);
        expect(app.current.state.status).toBe('disconnected');
      });

      it.each([
        { type: 'tcp', peer: '10.0.0.8' },
        { type: 'udp', peer: '10.0.0.8' },
      ] as const)('keeps the $type radio just picked', async ({ type, peer }) => {
        const second = await pick(type, peer);
        (await openNumber(4, peer)).succeed();

        await expectOnlyLink(second, { [type]: peer });
        expect(opens).toHaveLength(4);
      });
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
      await connectTo('ble', 'aa:aa', 1);
      act(() => {
        suspend();
        resume();
      });
      await advance(20_500);
      loseLink('ble');
      await runUntil(() => answer !== undefined, 3);
      await advance(3_000);

      answer?.();
      await advance(1_500);
      expect(opens).toHaveLength(1);
      (await openNumber(2, 'aa:aa')).succeed();

      await expectOnlyLink(() => 'done', { ble: 'aa:aa' });
      expect(opens).toHaveLength(2);
      expect(pairState).toHaveBeenCalledTimes(2);
    });
  });
});
