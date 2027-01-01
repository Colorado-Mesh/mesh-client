/**
 * An auto-reconnect attempt that was replaced must release its own link and nothing else.
 *
 * All MeshCore radios of a profile share one driver identity, and main holds one TCP socket, one
 * WebSocket and one GATT session for the protocol, so a careless cleanup closes the newer connect.
 */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';

import { touch } from '@/shared/touch';

/** Every connection object the app created, in order. */
const connections = vi.hoisted(() => [] as object[]);
/** The last setup step. Its `this` is the connection the setup ran on. */
const exportPrivateKey = vi.hoisted(() => vi.fn());
const rpc = vi.hoisted(() => ({
  getContacts: (): Promise<unknown> => Promise.resolve([]),
  getSelfInfo: (): Promise<unknown> => Promise.resolve(null),
}));

vi.mock('@liamcottle/meshcore.js', () => {
  class MockConnection {
    private handlers = new Map<string | number, Set<(...args: unknown[]) => void>>();

    constructor() {
      connections.push(this);
    }
    on(event: string | number, cb: (...args: unknown[]) => void) {
      this.handlers.set(event, (this.handlers.get(event) ?? new Set()).add(cb));
    }
    off(event: string | number, cb: (...args: unknown[]) => void) {
      this.handlers.get(event)?.delete(cb);
    }
    once(event: string | number, cb: (...args: unknown[]) => void) {
      const onceCb = (...args: unknown[]) => {
        this.off(event, onceCb);
        cb(...args);
      };
      this.on(event, onceCb);
    }
    emit(event: string | number, ...args: unknown[]) {
      for (const cb of [...(this.handlers.get(event) ?? [])]) cb(...args);
    }
    // Methods, not fields: the TCP, WebSocket and BLE classes override some of them.
    async close() {
      await Promise.resolve();
    }
    async onConnected() {
      await Promise.resolve();
    }
    onDisconnected() {
      this.emit('disconnected');
    }
    onDataReceived(bytes: Uint8Array) {
      touch(bytes);
    }
    onFrameReceived(frame: Uint8Array) {
      touch(frame);
    }
    getSelfInfo = () => rpc.getSelfInfo();
    getContacts = () => rpc.getContacts();
    getChannels = () =>
      Promise.resolve([{ channelIdx: 0, name: 'Public', secret: new Uint8Array(16) }]);
    syncNextMessage = () => Promise.resolve(null);
    getWaitingMessages = () => Promise.resolve([]);
    sendFloodAdvert = () => Promise.resolve();
    syncDeviceTime = () => Promise.resolve();
    getBatteryVoltage = () => Promise.resolve({ batteryMilliVolts: 4200 });
    deviceQuery = () => Promise.resolve({ firmwareVer: 3 });
    exportPrivateKey = exportPrivateKey;
  }

  /** Like the real one, it reads its port until it is closed. */
  class MockUsbConnection extends MockConnection {
    private readonly reader: ReadableStreamDefaultReader<Uint8Array>;

    constructor(private readonly serialPort: SerialPort) {
      super();
      this.reader = serialPort.readable!.getReader();
    }
    override async close() {
      await this.reader.cancel();
      this.reader.releaseLock();
      await this.serialPort.close();
    }
  }

  return {
    CayenneLpp: { parse: vi.fn().mockReturnValue([]) },
    Connection: MockConnection,
    Constants: {
      SupportedCompanionProtocolVersion: 1,
      SerialFrameTypes: { Outgoing: 0x3c, Incoming: 0x3e },
    },
    SerialConnection: MockConnection,
    WebSerialConnection: MockUsbConnection,
  };
});

import { meshcoreProtocol } from '../lib/protocols/MeshCoreProtocol';
import { releaseReticulumBleRnodeConnect } from '../lib/reticulum/reticulumBleAdapterLease';
import { setReticulumBleBondDesyncActive } from '../lib/reticulum/reticulumBleBondDesync';
import {
  closeSlowly,
  fakeUsbPort,
  leaveUsbPortOpen,
  otherProtocolConnects,
} from '../lib/serialClaimTestHelpers';
import { getRegisteredSerialDisconnectTargets } from '../lib/serialDisconnectRouter';
import { getSerialOpenHold } from '../lib/serialPortClaim';
import { BLE_RECONNECT_ATTEMPT_BUDGET_MS } from '../lib/timeConstants';
import { mockConsoleWarn } from '../lib/vitestConsoleMock';
import { useMeshcoreRuntime } from '../runtime/useMeshcoreRuntime';
import { removeConnection, setConnection } from '../stores/connectionStore';
import { addIdentity, removeIdentity } from '../stores/identityStore';
import { resetMeshcoreRuntimeElectronMocks } from '../vitestClearHelpers';
import { usePowerRecovery } from './usePowerRecovery';

const SELF = {
  publicKey: new Uint8Array(32).fill(0x5a),
  name: 'Replace test radio',
  type: 1,
  txPower: 20,
  maxTxPower: 22,
  advLat: 0,
  advLon: 0,
  radioFreq: 910525,
  radioBw: 62500,
  radioSf: 7,
  radioCr: 5,
};

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

/**
 * One of main's sessions. A new open replaces the old one. `tcp-bridge.ts` says nothing about a link
 * it closes itself; the Bluetooth proxy (`gatt-sidecar-proxy.ts`) reports every link that ends.
 */
class MainSession {
  constructor(private readonly reportsOwnCloses = false) {}

  /** Address of the link that is up. */
  peer: string | null = null;
  opens: string[] = [];
  /** How long each open takes, by its number (1 is the first). */
  openMs: (nth: number) => number = () => 20;
  closeMs = 0;
  readonly closeListeners = new Set<() => void>();
  private pending: ((err: Error) => void) | null = null;

  async open(peer: string): Promise<void> {
    this.opens.push(peer);
    this.drop();
    const nth = this.opens.length;
    await new Promise<void>((resolve, reject) => {
      this.pending = reject;
      setTimeout(resolve, this.openMs(nth));
    });
    this.pending = null;
    this.peer = peer;
  }

  /** Closing a link that is still connecting rejects its connect. */
  async close(): Promise<void> {
    this.drop();
    // Main reports the end of the link before it answers.
    if (this.reportsOwnCloses) await sleep(1);
    if (this.closeMs > 0) await sleep(this.closeMs);
  }

  /** The radio closes the link. */
  lose(): void {
    this.peer = null;
    this.report();
  }

  private report(): void {
    for (const cb of [...this.closeListeners]) cb();
  }

  listen = (cb: () => void) => {
    this.closeListeners.add(cb);
    return () => {
      this.closeListeners.delete(cb);
    };
  };

  private drop(): void {
    if (this.reportsOwnCloses && this.peer !== null) {
      setTimeout(() => {
        this.report();
      }, 1);
    }
    this.peer = null;
    this.pending?.(new Error('closed before connect'));
    this.pending = null;
  }
}

describe('useMeshcoreRuntime when an auto-reconnect is replaced', () => {
  let tcp: MainSession;
  let ws: MainSession;
  let ble: MainSession;
  /** Ports of the USB radios the user picked. */
  let usbPorts: SerialPort[];
  let spies: MockInstance[];
  let runtime: { current: ReturnType<typeof useMeshcoreRuntime> };
  let unmount: (() => void) | undefined;

  beforeEach(() => {
    resetMeshcoreRuntimeElectronMocks();
    connections.length = 0;
    exportPrivateKey.mockReset().mockResolvedValue(new Uint8Array(64));
    rpc.getContacts = () => Promise.resolve([]);
    rpc.getSelfInfo = () => Promise.resolve(SELF);
    tcp = new MainSession();
    ws = new MainSession();
    ble = new MainSession(true);
    usbPorts = [];
    const requestPort = () => {
      usbPorts.push(fakeUsbPort());
      return Promise.resolve(usbPorts.at(-1)!);
    };
    const getPorts = () => Promise.resolve(usbPorts);
    Object.defineProperty(navigator, 'serial', {
      configurable: true,
      value: { getPorts, requestPort },
    });
    const api = window.electronAPI;
    vi.mocked(api.meshcore.tcp.connect).mockImplementation((host) => tcp.open(host));
    vi.mocked(api.meshcore.tcp.disconnect).mockImplementation(() => tcp.close());
    vi.mocked(api.meshcore.tcp.onDisconnected).mockImplementation(tcp.listen);
    vi.mocked(api.meshcore.tcp.onData).mockReturnValue(() => {});
    vi.mocked(api.meshcore.ws.connect).mockImplementation((url) => ws.open(url));
    vi.mocked(api.meshcore.ws.disconnect).mockImplementation(() => ws.close());
    vi.mocked(api.meshcore.ws.onDisconnected).mockImplementation(ws.listen);
    vi.mocked(api.meshcore.ws.onData).mockReturnValue(() => {});
    vi.mocked(api.connectGatt).mockImplementation(async (_session, id) => {
      await ble.open(id);
      return { ok: true };
    });
    vi.mocked(api.disconnectGatt).mockImplementation(() => ble.close());
    vi.mocked(api.isGattConnected).mockImplementation(() => Promise.resolve(ble.peer !== null));
    vi.mocked(api.onGattDisconnected).mockImplementation((cb) =>
      ble.listen(() => {
        cb('meshcore');
      }),
    );
    spies = [
      vi.spyOn(meshcoreProtocol, 'subscribe').mockReturnValue(() => {}),
      vi.spyOn(meshcoreProtocol, 'discoverSelf').mockResolvedValue({ publicKey: SELF.publicKey }),
      mockConsoleWarn().spy,
      vi.spyOn(console, 'error').mockImplementation(() => {}),
    ];
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const rendered = renderHook(() => useMeshcoreRuntime());
    unmount = rendered.unmount;
    runtime = rendered.result;
  });

  afterEach(async () => {
    unmount?.();
    unmount = undefined;
    // The driver's lifecycle gate is app-wide: a close still waiting on a fake timer would hold
    // it for every later test.
    for (const session of [tcp, ws, ble]) session.closeMs = 0;
    await vi.advanceTimersByTimeAsync(10_000);
    vi.useRealTimers();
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

  /** The user picks a radio. Returns how the connect has settled so far. */
  async function pick(type: 'tcp' | 'ble' | 'serial', address: string): Promise<() => string> {
    let settled = 'pending';
    await act(async () => {
      void runtime.current
        .connect(type, type === 'tcp' ? address : undefined, type === 'ble' ? address : undefined)
        .then(
          () => (settled = 'connected'),
          (e: unknown) => (settled = `failed: ${String(e)}`),
        );
      await vi.advanceTimersByTimeAsync(0);
    });
    return () => settled;
  }

  async function connectTo(type: 'tcp' | 'ble' | 'serial', address: string): Promise<void> {
    const first = await pick(type, address);
    await runUntil(() => first() !== 'pending');
    expect(first()).toBe('connected');
  }

  /** The newer connect finishes, is the only link left, and stays up. */
  async function expectOnlyLink(
    settled: () => string,
    link: { tcp?: string; ws?: string; ble?: string },
  ): Promise<void> {
    await runUntil(() => settled() !== 'pending', 120);
    const state = () => ({
      connect: settled(),
      status: runtime.current.state.status,
      tcp: tcp.peer,
      ws: ws.peer,
      ble: ble.peer,
    });
    const expected = {
      connect: 'connected',
      status: 'configured',
      tcp: link.tcp ?? null,
      ws: link.ws ?? null,
      ble: link.ble ?? null,
    };
    expect(state()).toEqual(expected);
    // Its setup ran on its own connection, not on what the replaced attempt left behind.
    expect(exportPrivateKey.mock.contexts.at(-1)).toBe(connections.at(-1));
    await advance(60_000);
    expect(state()).toEqual(expected);
  }

  it('keeps the newer connect when the reconnect was loading contacts', async () => {
    await connectTo('tcp', '10.0.0.7');
    rpc.getContacts = () => new Promise(() => {});
    act(() => {
      tcp.lose();
    });
    await runUntil(() => tcp.opens.length === 2 && tcp.peer !== null);
    rpc.getContacts = () => Promise.resolve([]);
    // Slow enough that the reconnect notices it was replaced while this one opens.
    tcp.openMs = () => 300;

    const second = await pick('tcp', '10.0.0.8');

    await expectOnlyLink(second, { tcp: '10.0.0.8' });
    expect(tcp.opens).toEqual(['10.0.0.7', '10.0.0.7', '10.0.0.8']);
  });

  it('keeps the newer connect when the reconnect opens after the user picked it', async () => {
    await connectTo('tcp', '10.0.0.7');
    let answerSelf = (): void => {};
    vi.mocked(meshcoreProtocol.discoverSelf).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answerSelf = () => {
            resolve({ publicKey: SELF.publicKey });
          };
        }),
    );
    act(() => {
      tcp.lose();
    });
    await runUntil(() => tcp.opens.length === 2 && tcp.peer !== null);
    await advance(250);

    const second = await pick('tcp', '10.0.0.8');
    await advance(100);
    answerSelf();

    await expectOnlyLink(second, { tcp: '10.0.0.8' });
  });

  it('keeps the newer connect when the user picked it while the reconnect was preparing', async () => {
    await connectTo('tcp', '10.0.0.7');
    tcp.closeMs = 2_000;
    const closes = vi.mocked(window.electronAPI.meshcore.tcp.disconnect).mock.calls.length;
    act(() => {
      tcp.lose();
    });
    // The first close belongs to the lost link, the second to the reconnect's own preparation.
    await runUntil(
      () => vi.mocked(window.electronAPI.meshcore.tcp.disconnect).mock.calls.length >= closes + 2,
    );

    const second = await pick('tcp', '10.0.0.8');

    await expectOnlyLink(second, { tcp: '10.0.0.8' });
  });

  it('does not start while the connect the user picked is still preparing', async () => {
    await connectTo('tcp', '10.0.0.7');
    act(() => {
      tcp.lose();
    });
    await advance(100);
    // Longer than the reconnect's first wait, so that wait ends inside the newer preparation. A
    // reconnect that prepares too would close the WebSocket this connect is opening by then.
    tcp.closeMs = 10_000;
    ws.openMs = () => 8_000;

    const second = await pick('tcp', 'ws://10.0.0.8:8765');

    await expectOnlyLink(second, { ws: 'ws://10.0.0.8:8765/' });
    expect(tcp.opens).toEqual(['10.0.0.7']);
  });

  it.each([
    { oldType: 'tcp', newType: 'tcp', address: '10.0.0.8' },
    { oldType: 'tcp', newType: 'ble', address: 'bb:bb' },
    { oldType: 'ble', newType: 'tcp', address: '10.0.0.8' },
    { oldType: 'ble', newType: 'ble', address: 'bb:bb' },
  ] as const)(
    'a lost $oldType link that takes long to close leaves the newer $newType radio alone',
    async ({ oldType, newType, address }) => {
      await connectTo(oldType, oldType === 'ble' ? 'aa:aa' : '10.0.0.7');
      const session = oldType === 'ble' ? ble : tcp;
      // Only the close of the lost link is slow, not the ones the newer connect asks for.
      const close = session.close.bind(session);
      vi.spyOn(session, 'close').mockImplementationOnce(async () => {
        await sleep(3_000);
        await close();
      });
      act(() => {
        session.lose();
      });
      await advance(500);

      const second = await pick(newType, address);

      await expectOnlyLink(second, { [newType]: address });
    },
  );

  describe.each([
    { oldType: 'tcp', oldAddress: '10.0.0.7' },
    { oldType: 'ble', oldAddress: 'aa:aa' },
  ] as const)('a connect that waits for an older $oldType radio to close', (older) => {
    const types = [
      { type: 'tcp', address: '10.0.0.8' },
      { type: 'ble', address: 'bb:bb' },
    ] as const;
    const opened = () => [...tcp.opens, ...ble.opens];

    /** The older radio is in use and will take 3 s to close. */
    async function connectSlowClosing(): Promise<void> {
      await connectTo(older.oldType, older.oldAddress);
      const session = older.oldType === 'ble' ? ble : tcp;
      const close = session.close.bind(session);
      vi.spyOn(session, 'close').mockImplementationOnce(async () => {
        await sleep(3_000);
        await close();
      });
    }

    async function pickWhileClosing(type: 'tcp' | 'ble', address: string): Promise<() => string> {
      await connectSlowClosing();
      const settled = await pick(type, address);
      await advance(500);
      return settled;
    }

    it.each(types)('stays cancelled: $type', async ({ type, address }) => {
      const cancelled = await pickWhileClosing(type, address);

      await act(async () => {
        void runtime.current.disconnect();
        await vi.advanceTimersByTimeAsync(20_000);
      });

      expect(opened()).toEqual([older.oldAddress]);
      expect(cancelled()).not.toBe('pending');
      expect({
        status: runtime.current.state.status,
        tcp: tcp.peer,
        ble: ble.peer,
      }).toEqual({ status: 'disconnected', tcp: null, ble: null });
    });

    it('stays cancelled: the automatic serial connect', async () => {
      const getPorts = vi.fn().mockResolvedValue([]);
      Object.defineProperty(navigator, 'serial', { configurable: true, value: { getPorts } });
      await connectSlowClosing();
      let ended = false;
      const end = () => {
        ended = true;
      };
      act(() => {
        void runtime.current.connectAutomatic('serial', undefined, 'last-port').then(end, end);
      });
      await advance(500);

      await act(async () => {
        void runtime.current.disconnect();
        await vi.advanceTimersByTimeAsync(20_000);
      });

      expect(getPorts).not.toHaveBeenCalled();
      expect(ended).toBe(true);
      expect(runtime.current.state.status).toBe('disconnected');
    });

    it.each(types)('does not replace a newer $type pick', async ({ type }) => {
      const first = await pickWhileClosing('tcp', '10.0.0.8');

      const address = type === 'tcp' ? '10.0.0.9' : 'cc:cc';
      const second = await pick(type, address);

      await expectOnlyLink(second, { [type]: address });
      expect(opened()).not.toContain('10.0.0.8');
      expect(first()).not.toBe('pending');
    });
  });

  describe('another protocol that takes the USB port of the older radio', () => {
    const picks = [
      { type: 'tcp', address: '10.0.0.8' },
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
      type: 'tcp' | 'ble' | 'serial',
      address: string,
      picked: (typeof when)[number],
    ): Promise<() => string> {
      await connectTo('serial', '');
      const other = otherProtocolConnects('meshtastic', usbPorts[0]);
      if (picked === 'after another one') await pick('tcp', '10.0.0.7');
      if (picked === 'as a reconnect starts' || picked === 'during a reconnect') {
        act(() => {
          runtime.current.onPowerResume();
        });
        await advance(picked === 'during a reconnect' ? 10_000 : 100);
        // The connect is still preparing when the other protocol takes the port.
        tcp.closeMs = 3_000;
      }
      if (picked === 'after a disconnect') {
        act(() => {
          void runtime.current.disconnect();
        });
      }
      const settled = await pick(type, address);
      if (picked === 'before a wake') {
        act(() => {
          runtime.current.onPowerResume();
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

        expect(getSerialOpenHold('meshcore')).toBeNull();
        await expectOnlyLink(settled, { [type]: address });
      },
    );

    it.each(when)('gets it, and another USB radio connects: picked %s', async (picked) => {
      const settled = await takePortWhilePicking('serial', '', picked);

      await expectOnlyLink(settled, {});
      expect(usbPorts.map((port) => port.readable !== null)).toEqual([false, true]);
    });

    const late = ['for a reconnect', 'for the other protocol'] as const;
    it.each(
      [...picks, { type: 'serial', address: '' } as const].flatMap((radio) =>
        late.map((closed) => ({ ...radio, closed })),
      ),
    )(
      'gets it, and the $type radio picked while the port is closed $closed connects',
      async ({ type, address, closed }) => {
        await connectTo('serial', '');
        const other = otherProtocolConnects('meshtastic', usbPorts[0]);
        if (closed === 'for a reconnect') {
          act(() => {
            runtime.current.onPowerResume();
          });
          await advance(10_000);
        }
        closeSlowly(usbPorts[0], 3_000);

        const claimed = other.claim();
        await advance(1_000);
        const settled = await pick(type, address);
        await advance(20_000);

        expect(await claimed).toBe(true);
        await expectOnlyLink(settled, type === 'serial' ? {} : { [type]: address });
        expect(usbPorts.map((port) => port.readable !== null)).toEqual(
          type === 'serial' ? [false, true] : [false],
        );
        // The user did not disconnect, so a lost link still comes back.
        act(() => {
          getRegisteredSerialDisconnectTargets().get('meshcore')?.onDisconnected();
        });
        await advance(500);
        expect(runtime.current.state.status).toBe('reconnecting');
      },
    );

    it('gets it, and the USB radio in use on it is disconnected for good', async () => {
      await connectTo('serial', '');
      const other = otherProtocolConnects('meshtastic', usbPorts[0]);

      const claimed = other.claim();
      await advance(60_000);

      expect(await claimed).toBe(true);
      expect(runtime.current.state.status).toBe('disconnected');
      expect(usbPorts.map((port) => port.readable !== null)).toEqual([false]);
    });

    it.each([
      'before the claim',
      'while its port is closed',
      'while the app closes its port for a reconnect',
    ])(
      'gets it, and the USB radio in use on it does not take it back after a wake %s',
      async (woken) => {
        await connectTo('serial', '');
        const other = otherProtocolConnects('meshtastic', usbPorts[0]);
        const wake = (): void => {
          act(() => {
            runtime.current.onPowerResume();
          });
        };
        if (woken === 'before the claim') {
          wake();
          await advance(10_000);
        } else {
          if (woken === 'while the app closes its port for a reconnect') {
            act(() => {
              getRegisteredSerialDisconnectTargets().get('meshcore')?.onDisconnected();
            });
            await advance(5_000);
          }
          closeSlowly(usbPorts[0], 3_000);
        }

        const claimed = other.claim();
        if (woken !== 'before the claim') {
          await advance(1_000);
          wake();
        }
        await advance(60_000);

        expect(await claimed).toBe(true);
        expect(runtime.current.state.status).toBe('disconnected');
        expect(usbPorts.map((port) => port.readable !== null)).toEqual([false]);
      },
    );

    it('gets it, and the USB radio that was just disconnected stays disconnected', async () => {
      await connectTo('serial', '');
      const other = otherProtocolConnects('meshtastic', usbPorts[0]);
      act(() => {
        void runtime.current.disconnect();
      });

      const claimed = other.claim();
      await advance(60_000);

      expect(await claimed).toBe(true);
      expect(runtime.current.state.status).toBe('disconnected');
      expect(usbPorts.map((port) => port.readable !== null)).toEqual([false]);
    });

    it.each(picks)('gets it, and the $type radio in use stays connected', async (newer) => {
      await connectTo(newer.type, newer.address);
      const other = otherProtocolConnects('meshtastic', await leaveUsbPortOpen('meshcore'));

      const claimed = other.claim();
      await advance(10_000);

      expect(await claimed).toBe(true);
      await expectOnlyLink(() => 'connected', { [newer.type]: newer.address });
      // The claim was no disconnect by the user, so a lost link still comes back.
      const session = newer.type === 'ble' ? ble : tcp;
      act(() => {
        session.lose();
      });
      await runUntil(
        () => session.peer === newer.address && runtime.current.state.status === 'configured',
      );
    });
  });

  it('connects to the BLE radio picked while the older one is still disconnecting', async () => {
    await connectTo('ble', 'aa:aa');
    act(() => {
      void runtime.current.disconnect();
    });

    const settled = await pick('ble', 'bb:bb');

    await expectOnlyLink(settled, { ble: 'bb:bb' });
  });

  it('closes its own BLE link, not the newer TCP one', async () => {
    await connectTo('ble', 'aa:aa');
    ble.openMs = (nth) => (nth === 2 ? 5_000 : 20);
    act(() => {
      ble.lose();
    });
    await runUntil(() => ble.opens.length === 2);

    const second = await pick('tcp', '10.0.0.8');

    await expectOnlyLink(second, { tcp: '10.0.0.8' });
  });

  it('keeps the newer BLE connect when the BLE reconnect opens after the user picked it', async () => {
    await connectTo('ble', 'aa:aa');
    ble.openMs = (nth) => (nth === 2 ? 5_000 : 20);
    act(() => {
      ble.lose();
    });
    await runUntil(() => ble.opens.length === 2);

    const second = await pick('ble', 'bb:bb');

    await expectOnlyLink(second, { ble: 'bb:bb' });
  });

  it('closes its own WebSocket link, not the newer TCP one', async () => {
    // A WebSocket close alone starts no reconnect, so begin on TCP and let the retry use `ws://`.
    await connectTo('tcp', 'ws://10.0.0.7:8765');
    let answerSelf = (): void => {};
    vi.mocked(meshcoreProtocol.discoverSelf).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answerSelf = () => {
            resolve({ publicKey: SELF.publicKey });
          };
        }),
    );
    act(() => {
      runtime.current.onPowerResume();
    });
    await runUntil(() => ws.opens.length === 2 && ws.peer !== null);
    await advance(250);
    // The renderer has the answer already when main closes the socket, so the open still succeeds.
    vi.mocked(window.electronAPI.meshcore.ws.disconnect).mockImplementationOnce(() =>
      Promise.resolve(),
    );

    const second = await pick('tcp', '10.0.0.8');
    await advance(100);
    answerSelf();

    await expectOnlyLink(second, { tcp: '10.0.0.8' });
  });

  it('leaves a Bluetooth loss to the newer connect when the reconnect fails late', async () => {
    await connectTo('ble', 'aa:aa');
    ble.openMs = (nth) => (nth === 3 ? 5_000 : 20);
    vi.mocked(window.electronAPI.connectGatt).mockImplementationOnce(async (_session, id) => {
      ble.opens.push(id);
      await sleep(5_000);
      throw new Error('No such device');
    });
    act(() => {
      ble.lose();
    });
    await runUntil(() => ble.opens.length === 2);
    const second = await pick('ble', 'bb:bb');
    await runUntil(() => ble.opens.length === 3);
    await advance(500);

    // The first try of the newer connect drops. That connect tries again by itself.
    act(() => {
      ble.lose();
    });

    await expectOnlyLink(second, { ble: 'bb:bb' });
  });

  it('opens the radio again after a pairing recovery of Reticulum held the Bluetooth adapter', async () => {
    await connectTo('ble', 'aa:aa');
    act(() => {
      ble.lose();
    });
    await advance(500);
    setReticulumBleBondDesyncActive(true);
    await advance(20_000);
    expect(ble.opens).toHaveLength(1);

    setReticulumBleBondDesyncActive(false);
    await act(() => releaseReticulumBleRnodeConnect());
    await advance(30_000);

    expect({ status: runtime.current.state.status, ble: ble.peer }).toEqual({
      status: 'configured',
      ble: 'aa:aa',
    });
  });

  describe('a connect that opens after the user picked another radio', () => {
    /** The lost link takes 3 s to close, and every open waits for that. */
    async function loseSlowly(): Promise<void> {
      await connectTo('tcp', '10.0.0.7');
      const close = tcp.close.bind(tcp);
      vi.spyOn(tcp, 'close').mockImplementationOnce(async () => {
        await sleep(3_000);
        await close();
      });
      act(() => {
        tcp.lose();
      });
      await advance(500);
    }

    it.each([
      { older: '10.0.0.8', type: 'ble', address: 'bb:bb', link: { ble: 'bb:bb' } },
      {
        older: '10.0.0.8',
        type: 'tcp',
        address: 'ws://10.0.0.9:8765',
        link: { ws: 'ws://10.0.0.9:8765/' },
      },
      { older: 'ws://10.0.0.8:8765', type: 'ble', address: 'bb:bb', link: { ble: 'bb:bb' } },
      { older: 'ws://10.0.0.8:8765', type: 'tcp', address: '10.0.0.9', link: { tcp: '10.0.0.9' } },
    ] as const)('closes its own link: $older, then $address', async (pair) => {
      await loseSlowly();
      const first = await pick('tcp', pair.older);
      await advance(500);

      const second = await pick(pair.type, pair.address);

      await expectOnlyLink(second, pair.link);
      expect(first()).not.toBe('pending');
      expect([...tcp.opens, ...ws.opens].join()).toContain(
        new URL(`x://${pair.older.replace('ws://', '')}`).hostname,
      );
    });

    it('closes its link once, before the newer one opens', async () => {
      await connectTo('tcp', '10.0.0.7');
      let answerSelf = (): void => {};
      vi.mocked(meshcoreProtocol.discoverSelf).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            answerSelf = () => {
              resolve({ publicKey: SELF.publicKey });
            };
          }),
      );
      const first = await pick('tcp', '10.0.0.8');
      await runUntil(() => tcp.peer === '10.0.0.8');
      tcp.closeMs = 2_000;
      tcp.openMs = () => 5_000;
      const second = await pick('tcp', '10.0.0.9');
      await advance(100);

      answerSelf();

      await runUntil(() => first() !== 'pending');
      await expectOnlyLink(second, { tcp: '10.0.0.9' });
    });
  });

  it('does not close the retry that followed when it opens after its time budget', async () => {
    await connectTo('ble', 'aa:aa');
    // One attempt: a first try that stalls until its 120 s limit, then a slow second one.
    const slowOpenMs: Record<number, number> = { 2: 600_000, 3: 70_000 };
    ble.openMs = (nth) => slowOpenMs[nth] ?? 20;
    act(() => {
      ble.lose();
    });
    // The retry opens twice: main reports the late link it replaced, which ends its first try.
    await runUntil(() => ble.opens.length === 5, BLE_RECONNECT_ATTEMPT_BUDGET_MS / 1_000 + 60);
    await runUntil(() => runtime.current.state.status === 'configured');
    await advance(60_000);

    expect({
      status: runtime.current.state.status,
      ble: ble.peer,
      opens: ble.opens.length,
    }).toEqual({ status: 'configured', ble: 'aa:aa', opens: 5 });
  });

  it('still closes its own link when the attempt fails and nothing replaced it', async () => {
    await connectTo('tcp', '10.0.0.7');
    rpc.getSelfInfo = () => Promise.reject(new Error('getSelfInfo timed out'));
    const failed = vi.fn();
    vi.mocked(window.electronAPI.meshcore.tcp.disconnect).mockImplementation(() => {
      if (tcp.peer) failed(tcp.opens.length);
      return tcp.close();
    });
    act(() => {
      tcp.lose();
    });
    await runUntil(() => failed.mock.calls.length > 0);

    expect(failed).toHaveBeenCalledWith(2);
    expect(tcp.peer).toBeNull();
    rpc.getSelfInfo = () => Promise.resolve(SELF);
    await runUntil(() => tcp.opens.length === 3 && runtime.current.state.status === 'configured');
    expect(tcp.peer).toBe('10.0.0.7');
  });

  describe('a wake recovery that comes while the app waits to try the lost radio again', () => {
    let suspend: () => void;
    let resume: () => void;
    let unmountRecovery: () => void;

    beforeEach(() => {
      const api = window.electronAPI;
      vi.mocked(api.onPowerSuspend).mockImplementation((cb) => {
        suspend = cb;
        return () => {};
      });
      vi.mocked(api.onPowerResume).mockImplementation((cb) => {
        resume = cb;
        return () => {};
      });
      const other = { onPowerSuspend: () => {}, onPowerResume: () => {} };
      // As in App.tsx: MeshCore's recovery runs 12 s after the wake.
      unmountRecovery = renderHook(() => {
        usePowerRecovery({
          callbacksByProtocol: {
            meshtastic: other,
            meshcore: {
              onPowerSuspend: () => {
                runtime.current.onPowerSuspend();
              },
              onPowerResume: () => {
                runtime.current.onPowerResume();
              },
            },
            reticulum: other,
            meshcom: other,
          },
        });
      }).unmount;
    });
    afterEach(() => {
      unmountRecovery();
      removeConnection('mt');
      removeIdentity('mt');
      vi.mocked(window.electronAPI.onPowerSuspend).mockReturnValue(() => {});
      vi.mocked(window.electronAPI.onPowerResume).mockReturnValue(() => {});
    });

    /** The newest connection has run its setup to the end. */
    async function setupDone(): Promise<void> {
      await runUntil(
        () =>
          runtime.current.state.status === 'configured' &&
          exportPrivateKey.mock.contexts.at(-1) === connections.at(-1),
      );
    }

    it.each([
      { type: 'tcp', address: '10.0.0.7' },
      { type: 'ble', address: 'aa:aa' },
    ] as const)('opens the $type radio again after the first wait', async ({ type, address }) => {
      const api = window.electronAPI;
      await connectTo(type, address);
      const session = type === 'ble' ? ble : tcp;
      let reachable = false;
      vi.mocked(api.meshcore.tcp.connect).mockImplementation((host) =>
        reachable ? tcp.open(host) : Promise.reject(new Error('connection timeout')),
      );
      vi.mocked(api.connectGatt).mockImplementation(async (_session, id) => {
        if (!reachable) return { ok: false, error: 'connection timeout' };
        await ble.open(id);
        return { ok: true };
      });
      act(() => {
        suspend();
        resume();
      });
      act(() => {
        session.lose();
      });
      await runUntil(() => runtime.current.state.reconnectAttempt === 3);
      reachable = true;
      await runUntil(() => runtime.current.state.reconnectAttempt === 1, 7);

      await advance(1_500);
      expect(session.opens).toHaveLength(1);
      await setupDone();

      await expectOnlyLink(() => 'connected', { [type]: address });
      expect(session.opens).toEqual([address, address]);
    });

    it('opens the radio once Meshtastic is done with the Bluetooth adapter', async () => {
      const api = window.electronAPI;
      addIdentity({
        id: 'mt',
        protocol: { type: 'meshtastic' } as never,
        signature: 'mt',
        transports: [],
        createdAt: 0,
        lastSeenAt: 0,
      });
      await connectTo('ble', 'aa:aa');
      vi.mocked(api.connectGatt).mockResolvedValue({ ok: false, error: 'connection timeout' });
      setConnection('mt', { connectionType: 'ble', status: 'connecting' });
      act(() => {
        suspend();
        resume();
      });
      act(() => {
        ble.lose();
      });
      await advance(20_000);
      const tries = vi.mocked(api.connectGatt).mock.calls.length;
      vi.mocked(api.connectGatt).mockImplementation(async (_session, id) => {
        await ble.open(id);
        return { ok: true };
      });

      act(() => {
        setConnection('mt', { status: 'configured' });
      });
      await advance(1_500);
      expect(api.connectGatt).toHaveBeenCalledTimes(tries);
      await setupDone();

      await expectOnlyLink(() => 'connected', { ble: 'aa:aa' });
      expect(ble.opens).toEqual(['aa:aa', 'aa:aa']);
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
      await connectTo('ble', 'aa:aa');
      act(() => {
        suspend();
        resume();
      });
      await advance(8_500);
      act(() => {
        ble.lose();
      });
      await runUntil(() => answer !== undefined, 3);
      await advance(3_000);

      answer?.();
      await advance(1_500);
      expect(ble.opens).toHaveLength(1);
      await setupDone();

      await expectOnlyLink(() => 'connected', { ble: 'aa:aa' });
      expect(ble.opens).toEqual(['aa:aa', 'aa:aa']);
      expect(pairState).toHaveBeenCalledTimes(2);
    });
  });
});
