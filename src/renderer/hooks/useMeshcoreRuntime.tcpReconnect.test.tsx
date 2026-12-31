/**
 * MeshCore TCP reconnect across several drops, against a stand-in for the main-process bridge.
 *
 * Main reports a refused connect twice: the invoke rejects on the socket's 'error', then
 * `meshcore:tcp-disconnected` follows once the handle has closed. That second report lands between
 * two reconnect attempts and must not be read as "the next socket closed after its init burst".
 */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';

import { touch } from '@/shared/touch';

import {
  isMeshcoreTcpOpenHopDeadAccepted,
  setMeshcoreTcpOpenHopDeadAccepted,
} from '../lib/meshcore/meshcoreTcpInitBurst';
import { meshcoreProtocol } from '../lib/protocols/MeshCoreProtocol';
import { mockConsoleWarn } from '../lib/vitestConsoleMock';
import {
  resetMeshcoreObserverStoreForTests,
  useMeshcoreObserverStore,
} from '../stores/meshcoreObserverStore';

const SELF_PUBKEY = new Uint8Array(32).fill(0x5a);

const rpc = vi.hoisted(() => ({
  getChannels: (): Promise<unknown> => Promise.resolve([]),
  getContacts: (): Promise<unknown> => Promise.resolve([]),
  syncDeviceTime: (): Promise<unknown> => Promise.resolve(),
  syncNextMessage: (): Promise<unknown> => Promise.resolve(null),
  /** The radio stops answering `getSelfInfo`, which is also what the idle-link probe asks. */
  silent: false,
}));

vi.mock('@liamcottle/meshcore.js', () => {
  class MockEvents {
    private handlers = new Map<string | number, Set<(...args: unknown[]) => void>>();

    on(event: string | number, cb: (...args: unknown[]) => void) {
      const set = this.handlers.get(event) ?? new Set();
      this.handlers.set(event, set.add(cb));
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
    async close() {
      await Promise.resolve();
    }
  }

  class MockConnection extends MockEvents {
    async onConnected() {
      await Promise.resolve();
    }
    onDisconnected() {
      this.emit('disconnected');
    }
    onDataReceived(bytes: Uint8Array) {
      touch(bytes);
    }
    getSelfInfo = () =>
      rpc.silent
        ? Promise.reject(new Error('getSelfInfo timed out'))
        : Promise.resolve({
            publicKey: new Uint8Array(32).fill(0x5a),
            name: 'TCP test radio',
            type: 1,
            txPower: 20,
            maxTxPower: 22,
            advLat: 0,
            advLon: 0,
            radioFreq: 910525,
            radioBw: 62500,
            radioSf: 7,
            radioCr: 5,
          });
    getContacts = () => rpc.getContacts();
    getChannels = () => rpc.getChannels();
    syncDeviceTime = () => rpc.syncDeviceTime();
    syncNextMessage = () => rpc.syncNextMessage();
    getWaitingMessages = vi.fn().mockResolvedValue([]);
    getBatteryVoltage = vi.fn().mockResolvedValue({ batteryMilliVolts: 4200 });
    sendFloodAdvert = vi.fn().mockResolvedValue(undefined);
    sendCommandSendChannelTxtMsg = async () => {
      await Promise.resolve();
      this.emit(0); // ResponseCodes.Ok
    };
    // No indexed channel reads: the init falls back to getChannels() above.
    sendToRadioFrame = vi
      .fn()
      .mockRejectedValue(new Error('Radio did not report a supported channel capacity'));
  }

  return {
    CayenneLpp: { parse: vi.fn().mockReturnValue([]) },
    Connection: MockConnection,
    SerialConnection: MockConnection,
    WebSerialConnection: MockConnection,
  };
});

import { useMeshcoreRuntime } from '../runtime/useMeshcoreRuntime';
import { resetMeshcoreRuntimeElectronMocks } from '../vitestClearHelpers';
import { useMeshcoreObserver } from './useMeshcoreObserver';

const PUBLIC_CHANNEL = [{ channelIdx: 0, name: 'Public', secret: new Uint8Array(16) }];

/** The radio as main's TCP bridge (`src/main/ipc/tcp-bridge.ts`) presents it to the renderer. */
class TcpRadio {
  reachable = true;
  /** Every connect main was asked for, refused ones included. */
  opens = 0;
  private up = false;
  private listeners = new Set<() => void>();
  private wsListeners = new Set<() => void>();

  install(): void {
    const tcp = window.electronAPI.meshcore.tcp;
    vi.mocked(tcp.connect).mockImplementation(() => {
      this.opens += 1;
      this.up = this.reachable;
      if (this.up) return Promise.resolve();
      // 'error' rejects the invoke; 'close' comes in a later turn of main's event loop.
      setTimeout(() => {
        this.reportClosed();
      }, 5);
      return Promise.reject(new Error('connect ECONNREFUSED 10.0.0.7:5000'));
    });
    // A close main asked for itself is never reported.
    vi.mocked(tcp.disconnect).mockResolvedValue(undefined);
    vi.mocked(tcp.write).mockResolvedValue(undefined);
    vi.mocked(tcp.onData).mockReturnValue(() => {});
    vi.mocked(tcp.onDisconnected).mockImplementation((cb) => {
      this.listeners.add(cb);
      return () => {
        this.listeners.delete(cb);
      };
    });
    // A WebSocket companion (`ws://`) has its own bridge, with its own close event.
    const { ws } = window.electronAPI.meshcore;
    vi.mocked(ws.connect).mockImplementation(() => {
      this.opens += 1;
      return Promise.resolve();
    });
    vi.mocked(ws.disconnect).mockResolvedValue(undefined);
    vi.mocked(ws.onData).mockReturnValue(() => {});
    vi.mocked(ws.onDisconnected).mockImplementation((cb) => {
      this.wsListeners.add(cb);
      return () => {
        this.wsListeners.delete(cb);
      };
    });
  }

  closeWebSocket(): void {
    for (const cb of [...this.wsListeners]) cb();
  }

  /** The radio closes its side of a live link. */
  close(): void {
    if (!this.up) return;
    this.up = false;
    this.reportClosed();
  }

  private reportClosed(): void {
    for (const cb of [...this.listeners]) cb();
  }
}

describe('useMeshcoreRuntime TCP reconnect across several drops', () => {
  let radio: TcpRadio;
  let spies: MockInstance[];
  let unmount: (() => void) | undefined;

  beforeEach(() => {
    resetMeshcoreRuntimeElectronMocks();
    setMeshcoreTcpOpenHopDeadAccepted(false);
    rpc.getChannels = () => Promise.resolve(PUBLIC_CHANNEL);
    rpc.getContacts = () => Promise.resolve([]);
    rpc.syncDeviceTime = () => Promise.resolve();
    rpc.syncNextMessage = () => Promise.resolve(null);
    rpc.silent = false;
    radio = new TcpRadio();
    radio.install();
    spies = [
      vi.spyOn(meshcoreProtocol, 'subscribe').mockReturnValue(() => {}),
      vi.spyOn(meshcoreProtocol, 'destroyDevice').mockResolvedValue(undefined),
      vi.spyOn(meshcoreProtocol, 'discoverSelf').mockResolvedValue({ publicKey: SELF_PUBKEY }),
      mockConsoleWarn().spy,
      vi.spyOn(console, 'error').mockImplementation(() => {}),
    ];
    // Fake clock that still moves with real time, so connect setup timers run normally.
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });

  afterEach(() => {
    unmount?.();
    unmount = undefined;
    vi.useRealTimers();
    for (const spy of spies) spy.mockRestore();
    setMeshcoreTcpOpenHopDeadAccepted(false);
    resetMeshcoreObserverStoreForTests();
  });

  async function connectRadio() {
    const rendered = renderHook(() => useMeshcoreRuntime());
    unmount = rendered.unmount;
    await act(async () => {
      await rendered.result.current.connect('tcp', '10.0.0.7:5000');
    });
    expect(rendered.result.current.state.status).toBe('configured');
    expect(radio.opens).toBe(1);
    return rendered.result;
  }

  /** Run the clock in one-second steps until `done`, for at most `seconds`. */
  async function runFor(seconds: number, done: () => boolean): Promise<void> {
    for (let i = 0; i < seconds && !done(); i++) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000);
      });
    }
  }

  async function dropLink(): Promise<void> {
    await act(async () => {
      radio.close();
      await vi.advanceTimersByTimeAsync(0);
    });
  }

  /** Drop the link, let `refused` reconnect tries fail, then make the radio reachable again. */
  async function loseRadioFor(refused: number): Promise<void> {
    const before = radio.opens;
    radio.reachable = false;
    await dropLink();
    await runFor(60, () => radio.opens === before + refused);
    expect({ triesAfterDrop: radio.opens - before }).toEqual({ triesAfterDrop: refused });
    // The refused try's own close report, before the radio is back.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    radio.reachable = true;
  }

  it.each([0, 1, 3])(
    'reconnects after each drop when %i tries failed in between',
    async (refused) => {
      const result = await connectRadio();

      for (const drop of ['first', 'second', 'third']) {
        const opens = radio.opens + refused + 1;
        await loseRadioFor(refused);
        await runFor(
          60,
          () => radio.opens === opens && result.current.state.status === 'configured',
        );
        expect({ drop, opens: radio.opens, status: result.current.state.status }).toEqual({
          drop,
          opens,
          status: 'configured',
        });
      }
    },
  );

  it('treats the link as live, not as closed after the burst, once a later try succeeds', async () => {
    const result = await connectRadio();
    const opens = radio.opens + 3;
    await loseRadioFor(2);
    await runFor(60, () => radio.opens === opens && result.current.state.status === 'configured');

    expect(result.current.state.status).toBe('configured');
    // While this mark is set, stats polling is off and every send reopens and closes the socket.
    expect(isMeshcoreTcpOpenHopDeadAccepted()).toBe(false);
  });

  it.each([
    { closes: 'while the stored contacts load', refused: 0 },
    { closes: 'while the stored contacts load', refused: 2 },
    { closes: 'at the first channel read', refused: 0 },
    { closes: 'at the first channel read', refused: 2 },
  ])(
    'keeps an OpenHop session that closes $closes configured, after $refused failed tries',
    async ({ closes, refused }) => {
      const result = await connectRadio();

      // OpenHop: from here on the companion closes the socket itself during every init.
      if (closes === 'at the first channel read') {
        rpc.getChannels = () => {
          radio.close();
          return new Promise(() => {});
        };
      } else {
        vi.mocked(window.electronAPI.db.getMeshcoreContacts).mockImplementation(() => {
          radio.close();
          return Promise.resolve([]);
        });
      }
      const opens = radio.opens + refused + 1;
      await loseRadioFor(refused);
      await runFor(60, () => radio.opens === opens && result.current.state.status === 'configured');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5 * 60_000);
      });

      expect(result.current.state.status).toBe('configured');
      expect(isMeshcoreTcpOpenHopDeadAccepted()).toBe(true);
      expect(radio.opens).toBe(opens);
    },
  );

  /** Connect to a radio whose contact list never finishes. */
  async function connectWithStalledContacts(address = '10.0.0.7:5000') {
    const rendered = renderHook(() => useMeshcoreRuntime());
    unmount = rendered.unmount;
    let settled = false;
    const settle = () => {
      settled = true;
    };
    await act(async () => {
      void rendered.result.current.connect('tcp', address).then(settle, settle);
      await vi.advanceTimersByTimeAsync(0);
    });
    await runFor(120, () => settled);
    expect({ settled, status: rendered.result.current.state.status, opens: radio.opens }).toEqual({
      settled: true,
      status: 'configured',
      opens: 1,
    });
    return rendered.result;
  }

  // The built-in Observer reports nothing for as long as the link counts as closed.
  describe('when the contact list stalls', () => {
    beforeEach(() => {
      rpc.getContacts = () => new Promise(() => {});
    });

    it('keeps counting the link as open while the socket is', async () => {
      const result = await connectWithStalledContacts();

      expect(result.current.isRadioLinkClosed()).toBe(false);
    });

    it.each([0, 1, 3])(
      'keeps counting the link as open after a reconnect with %i failed tries',
      async (refused) => {
        rpc.getContacts = () => Promise.resolve([]);
        const result = await connectRadio();
        rpc.getContacts = () => new Promise(() => {});

        const opens = radio.opens + refused + 1;
        await loseRadioFor(refused);
        await runFor(
          120,
          () => radio.opens === opens && result.current.state.status === 'configured',
        );
        // Past the contact list timeouts, so the setup has ended.
        await runFor(90, () => false);

        expect({ opens: radio.opens, status: result.current.state.status }).toEqual({
          opens,
          status: 'configured',
        });
        expect(result.current.isRadioLinkClosed()).toBe(false);
        expect(isMeshcoreTcpOpenHopDeadAccepted()).toBe(false);
      },
    );

    it('reconnects when the socket closes later', async () => {
      const result = await connectWithStalledContacts();

      await dropLink();
      await runFor(120, () => radio.opens > 1 && result.current.state.status === 'configured');

      expect({ opens: radio.opens, status: result.current.state.status }).toEqual({
        opens: 2,
        status: 'configured',
      });
    });

    it('still finishes connecting when the radio answers nothing more', async () => {
      const neverAnswers = () => new Promise(() => {});
      rpc.getChannels = neverAnswers;
      rpc.syncDeviceTime = neverAnswers;
      rpc.syncNextMessage = neverAnswers;

      const result = await connectWithStalledContacts();

      expect(result.current.isRadioLinkClosed()).toBe(false);
    });

    /** The radio closed the link itself. The app keeps the session, and the idle-link probe is off. */
    async function expectClosedAndLeftAlone(result: {
      current: ReturnType<typeof useMeshcoreRuntime>;
    }) {
      rpc.silent = true;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5 * 60_000);
      });
      expect(result.current.isRadioLinkClosed()).toBe(true);
      expect({ opens: radio.opens, status: result.current.state.status }).toEqual({
        opens: 1,
        status: 'configured',
      });
    }

    it('counts a TCP link as closed if the radio closed it during the contact list', async () => {
      rpc.getContacts = () => {
        radio.close();
        return new Promise(() => {});
      };

      await expectClosedAndLeftAlone(await connectWithStalledContacts());
    });

    describe('on a WebSocket link', () => {
      const ADDRESS = 'ws://10.0.0.7:8765';

      it('counts it as closed if the radio closed it before the setup', async () => {
        vi.mocked(meshcoreProtocol.discoverSelf).mockImplementation(() => {
          radio.closeWebSocket();
          return Promise.resolve({ publicKey: SELF_PUBKEY });
        });

        await expectClosedAndLeftAlone(await connectWithStalledContacts(ADDRESS));
      });

      it('counts it as closed if the radio closed it during the contact list', async () => {
        rpc.getContacts = () => {
          radio.closeWebSocket();
          return new Promise(() => {});
        };

        await expectClosedAndLeftAlone(await connectWithStalledContacts(ADDRESS));
      });

      it('counts it as closed if the radio closes it after the setup', async () => {
        const result = await connectWithStalledContacts(ADDRESS);
        expect(result.current.isRadioLinkClosed()).toBe(false);

        act(() => {
          radio.closeWebSocket();
        });

        await expectClosedAndLeftAlone(result);
      });
    });
  });

  it('tells the Observer at once when a WebSocket companion closes a healthy link', async () => {
    const address = 'ws://10.0.0.7:8765';
    const rendered = renderHook(() => {
      const runtime = useMeshcoreRuntime();
      useMeshcoreObserver(runtime);
      return runtime;
    });
    unmount = rendered.unmount;
    const { result } = rendered;
    const linkSeenByObserver = () => useMeshcoreObserverStore.getState().radio?.isLinkClosed();
    await act(async () => {
      await result.current.connect('tcp', address);
    });
    expect(result.current.state.status).toBe('configured');
    expect(linkSeenByObserver()).toBe(false);

    // The Observer looks again as soon as this view of the radio is replaced.
    const viewBefore = useMeshcoreObserverStore.getState().radio;
    act(() => {
      radio.closeWebSocket();
    });

    expect(useMeshcoreObserverStore.getState().radio).not.toBe(viewBefore);
    expect(linkSeenByObserver()).toBe(true);
    expect({ opens: radio.opens, status: result.current.state.status }).toEqual({
      opens: 1,
      status: 'configured',
    });

    await act(async () => {
      await result.current.connect('tcp', address);
    });

    expect({ opens: radio.opens, status: result.current.state.status }).toEqual({
      opens: 2,
      status: 'configured',
    });
    expect(linkSeenByObserver()).toBe(false);
  });

  it('counts an OpenHop link as closed again once a send has reopened it', async () => {
    rpc.getContacts = () => {
      radio.close();
      return new Promise(() => {});
    };
    const result = await connectWithStalledContacts();
    expect(result.current.isRadioLinkClosed()).toBe(true);

    // The app reopens the socket for the send, then closes it itself, which main never reports.
    let send = 'pending';
    await act(async () => {
      void result.current.sendMessage('hello', 0).then(
        () => (send = 'sent'),
        () => (send = 'failed'),
      );
      await vi.advanceTimersByTimeAsync(0);
    });
    await runFor(30, () => send !== 'pending');
    await runFor(5, () => false);

    expect(send).toBe('sent');
    expect(radio.opens).toBe(2);
    expect(result.current.isRadioLinkClosed()).toBe(true);
  });
});
