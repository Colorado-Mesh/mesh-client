/**
 * MeshCore TCP reconnect across several drops, against a stand-in for the main-process bridge.
 *
 * Main reports a refused connect twice: the invoke rejects on the socket's 'error', then
 * `meshcore:tcp-disconnected` follows once the handle has closed. That second report lands between
 * two reconnect attempts and must not be read as "the next socket closed after its init burst".
 */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';

import { meshProfileMtMcIdentityIds } from '@/shared/meshProfileIdentityIds';
import { touch } from '@/shared/touch';

import { connectionDriver } from '../lib/drivers/ConnectionDriver';
import { getIdentityChatMessages } from '../lib/identityStoreReads';
import {
  isMeshcoreTcpOpenHopDeadAccepted,
  setMeshcoreTcpOpenHopDeadAccepted,
} from '../lib/meshcore/meshcoreTcpInitBurst';
import { ensureMeshProfileIdentitiesForProfile } from '../lib/meshProfiles/ensureMeshProfileIdentities';
import { setMeshProfileState } from '../lib/meshProfiles/meshProfileStore';
import { getOfflineIdentityIdForProtocol } from '../lib/offlineProtocolIdentities';
import { meshcoreProtocol } from '../lib/protocols/MeshCoreProtocol';
import { getMeshcoreSession } from '../lib/sessions/meshcoreSession';
import { MESHCORE_OPENHOP_SEND_TIMEOUT_MS } from '../lib/timeConstants';
import { mockConsoleWarn } from '../lib/vitestConsoleMock';
import {
  resetMeshcoreObserverStoreForTests,
  useMeshcoreObserverStore,
} from '../stores/meshcoreObserverStore';

const SELF_PUBKEY = new Uint8Array(32).fill(0x5a);

const rpc = vi.hoisted(() => ({
  getChannels: (): Promise<unknown> => Promise.resolve([]),
  getContacts: (): Promise<unknown> => Promise.resolve([]),
  getWaitingMessages: (): Promise<unknown> => Promise.resolve([]),
  syncDeviceTime: (): Promise<unknown> => Promise.resolve(),
  syncNextMessage: (): Promise<unknown> => Promise.resolve(null),
  /** The radio stops answering `getSelfInfo`, which is also what the idle-link probe asks. */
  silent: false,
  /** Answer each channel message with Ok at once. Otherwise a test does it through `sends`. */
  answersSends: true,
  /** One entry for each channel message the radio was given: answers it with Ok. */
  sends: [] as (() => void)[],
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
    getWaitingMessages = () => rpc.getWaitingMessages();
    getBatteryVoltage = vi.fn().mockResolvedValue({ batteryMilliVolts: 4200 });
    sendFloodAdvert = vi.fn().mockResolvedValue(undefined);
    sendCommandSendChannelTxtMsg = async () => {
      await Promise.resolve();
      const answer = () => {
        this.emit(0); // ResponseCodes.Ok
      };
      rpc.sends.push(answer);
      if (rpc.answersSends) answer();
    };
    /** How reactions are sent. Like the library, it ends with the next Ok. */
    sendChannelTextMessage = async () => {
      const ok = new Promise<void>((resolve) => {
        this.once(0, () => {
          resolve();
        });
      });
      await this.sendCommandSendChannelTxtMsg();
      await ok;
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
    rpc.getWaitingMessages = () => Promise.resolve([]);
    rpc.syncDeviceTime = () => Promise.resolve();
    rpc.syncNextMessage = () => Promise.resolve(null);
    rpc.silent = false;
    rpc.answersSends = true;
    rpc.sends = [];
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

  /** Connect to an OpenHop companion, which closes the socket itself during the contact list. */
  async function connectOpenHop() {
    rpc.getContacts = () => {
      radio.close();
      return new Promise(() => {});
    };
    const result = await connectWithStalledContacts();
    expect(result.current.isRadioLinkClosed()).toBe(true);
    return result;
  }

  it('counts an OpenHop link as closed again once a send has reopened it', async () => {
    const result = await connectOpenHop();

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

  describe('when the reply to an OpenHop send is lost', () => {
    let activity: MockInstance;

    beforeEach(() => {
      // Other frames keep arriving, so the link never looks stalled.
      activity = vi
        .spyOn(connectionDriver, 'getLastDataAtForIdentity')
        .mockImplementation(() => Date.now());
    });

    afterEach(() => {
      activity.mockRestore();
    });

    /** Start `work` and report how it ended, or 'pending'. */
    async function start(work: () => Promise<unknown>): Promise<() => string> {
      let ended = 'pending';
      await act(async () => {
        void work().then(
          () => (ended = 'done'),
          (e: unknown) => (ended = String(e)),
        );
        await vi.advanceTimersByTimeAsync(0);
      });
      return () => ended;
    }

    async function loseReply(result: Awaited<ReturnType<typeof connectOpenHop>>) {
      rpc.answersSends = false;
      const send = await start(() => result.current.sendMessage('lost', 0));
      await runFor(5 * 60, () => send() !== 'pending');
      expect(send()).toMatch(/timed out/);
      // The reopen closes its own socket right after the send.
      await runFor(1, () => false);
      expect({ sends: rpc.sends.length, opens: radio.opens }).toEqual({ sends: 1, opens: 2 });
    }

    it('fails that send once and lets the next one through, whatever arrives late', async () => {
      const result = await connectOpenHop();
      await loseReply(result);
      expect(result.current.state.status).toBe('configured');
      expect(result.current.isRadioLinkClosed()).toBe(true);

      const next = await start(() => result.current.sendMessage('next', 0));
      await runFor(10, () => rpc.sends.length === 2);
      const [answerLost, answerNext] = rpc.sends;
      await act(async () => {
        answerLost();
        await vi.advanceTimersByTimeAsync(1_000);
      });
      expect(next()).toBe('pending');
      await act(async () => {
        answerNext();
        await vi.advanceTimersByTimeAsync(1_000);
      });

      expect(next()).toBe('done');
      expect({ sends: rpc.sends.length, opens: radio.opens }).toEqual({ sends: 2, opens: 3 });
    });

    it.each([
      ['while the link reopens', 0],
      ['while that send waits for its reply', 1],
    ])('sends another one after it, over the same link: %s', async (_name, sent) => {
      const result = await connectOpenHop();
      rpc.answersSends = false;
      const openLink = window.electronAPI.meshcore.tcp.connect;
      const open = vi.mocked(openLink).getMockImplementation();
      vi.mocked(openLink).mockImplementation(async (...args) => {
        await new Promise((resolve) => {
          setTimeout(resolve, 2_000);
        });
        return open?.(...args);
      });
      const first = await start(() => result.current.sendMessage('first', 0));
      await runFor(10, () => vi.mocked(openLink).mock.calls.length === 2);
      if (sent > 0) await runFor(10, () => rpc.sends.length === sent);
      expect(rpc.sends).toHaveLength(sent);
      expect(getMeshcoreSession().isOpenHopReopening?.()).toBe(true);

      const second = await start(() => result.current.sendMessage('second', 0));
      await runFor(5, () => false);

      expect({ sends: rpc.sends.length, second: second() }).toEqual({
        sends: 1,
        second: 'pending',
      });
      await act(async () => {
        rpc.sends[0]();
        await vi.advanceTimersByTimeAsync(1_000);
      });
      expect({ sends: rpc.sends.length, second: second() }).toEqual({
        sends: 2,
        second: 'pending',
      });
      await act(async () => {
        rpc.sends[1]();
        await vi.advanceTimersByTimeAsync(1_000);
      });
      expect({ first: first(), second: second(), opens: radio.opens }).toEqual({
        first: 'done',
        second: 'done',
        opens: 2,
      });
      expect(getMeshcoreSession().isOpenHopReopening?.()).toBe(false);
    });

    it('sends one after reading many waiting messages over the same link', async () => {
      const result = await connectOpenHop();
      let endReading: (() => void) | undefined;
      rpc.getWaitingMessages = () =>
        new Promise((resolve) => {
          endReading = () => {
            resolve([]);
          };
        });
      const reading = await start(() => result.current.syncWaitingMessages());
      await runFor(10, () => endReading !== undefined);

      const sending = await start(() => result.current.sendMessage('hello', 0));
      // Longer than a link may take to open.
      await runFor(30, () => false);
      expect({ reading: reading(), sending: sending() }).toEqual({
        reading: 'pending',
        sending: 'pending',
      });
      await act(async () => {
        endReading?.();
        await vi.advanceTimersByTimeAsync(1_000);
      });

      expect({ reading: reading(), sending: sending(), sends: rpc.sends.length }).toEqual({
        reading: 'done',
        sending: 'done',
        sends: 1,
      });
      expect(radio.opens).toBe(2);
    });

    it('lets a reaction through while the link reopens', async () => {
      const result = await connectOpenHop();
      rpc.answersSends = false;
      const openLink = vi.mocked(window.electronAPI.meshcore.tcp.connect);
      let refuse!: (reason: Error) => void;
      openLink.mockImplementation(
        () =>
          new Promise((_resolve, reject) => {
            refuse = reject;
          }),
      );
      const first = await start(() => result.current.sendMessage('first', 0));
      await runFor(10, () => openLink.mock.calls.length === 2);
      expect(getMeshcoreSession().isOpenHopReopening?.()).toBe(true);

      // There is no such message here. Being refused for that means the link was no obstacle.
      await expect(result.current.sendReaction('👍', 1, 0)).rejects.toThrow(
        'Reaction target message not found',
      );
      await act(async () => {
        refuse(new Error('connect ECONNREFUSED 10.0.0.7:5000'));
        await vi.advanceTimersByTimeAsync(1_000);
      });
      expect(first()).not.toBe('pending');
    });

    describe('a reaction picked while another one reopens the link', () => {
      afterEach(() => {
        setMeshProfileState({ profiles: [], activeProfileId: null, loaded: false });
      });

      /** Two reactions to one message. The first is with the radio, the second waits its turn. */
      async function reactTwice(
        result: Awaited<ReturnType<typeof connectOpenHop>>,
        when: 'before' | 'after' = 'after',
        failsBefore = false,
      ) {
        const message = await start(() => result.current.sendMessage('hello', 0));
        await runFor(10, () => message() !== 'pending');
        const target = result.current.messages.at(-1);
        expect(target?.payload).toBe('hello');
        const react = (glyph: string) =>
          start(() => result.current.sendReaction(glyph, target?.timestamp ?? 0, 0));
        // The link of the first send closes when it is done.
        await runFor(3, () => false);
        if (failsBefore) {
          radio.reachable = false;
          const failed = await react('👍');
          await runFor(60, () => failed() !== 'pending');
          expect(failed()).toMatch(/Error/);
          radio.reachable = true;
        }
        rpc.answersSends = false;
        const sent = rpc.sends.length;
        const openLink = vi.mocked(window.electronAPI.meshcore.tcp.connect);
        const open = openLink.getMockImplementation();
        openLink.mockImplementation(async (...args) => {
          await new Promise((resolve) => {
            setTimeout(resolve, 2_000);
          });
          return open?.(...args);
        });
        const opened = openLink.mock.calls.length;
        const first = await react('👍');
        if (when === 'after') await runFor(10, () => openLink.mock.calls.length > opened);
        expect(getMeshcoreSession().isOpenHopReopening?.()).toBe(true);
        expect(openLink.mock.calls.length - opened).toBe(when === 'after' ? 1 : 0);
        const second = await react('🎉');
        await runFor(10, () => rpc.sends.length > sent);
        expect(second()).toBe('pending');
        return { first, second, sent };
      }

      it.each([
        { when: 'before', profile: null, failsBefore: false },
        { when: 'after', profile: null, failsBefore: false },
        { when: 'after', profile: null, failsBefore: true },
        { when: 'after', profile: 'travel-uuid-1', failsBefore: false },
      ] as const)('is sent after it: %o', async ({ when, profile, failsBefore }) => {
        if (profile) {
          setMeshProfileState({
            profiles: [{ id: profile, name: 'Travel', createdAt: 2 }],
            activeProfileId: profile,
            loaded: true,
          });
          ensureMeshProfileIdentitiesForProfile(profile);
        }
        const result = await connectOpenHop();
        const { first, second, sent } = await reactTwice(result, when, failsBefore);
        if (profile) {
          const { meshcore } = meshProfileMtMcIdentityIds(profile);
          expect(getIdentityChatMessages(meshcore).map((m) => m.payload)).toEqual(['hello']);
        }

        rpc.answersSends = true;
        await act(async () => {
          rpc.sends[sent]();
          await vi.advanceTimersByTimeAsync(1_000);
        });
        await runFor(15, () => second() !== 'pending');

        expect({ first: first(), second: second(), sends: rpc.sends.length - sent }).toEqual({
          first: 'done',
          second: 'done',
          sends: 2,
        });
      });

      it.each([
        [
          'the user disconnects',
          (result: Awaited<ReturnType<typeof connectOpenHop>>) => result.current.disconnect(),
        ],
        [
          'the user picks another radio',
          (result: Awaited<ReturnType<typeof connectOpenHop>>) =>
            result.current.connect('tcp', '10.0.0.8:5000'),
        ],
      ])('is not sent when %s first', async (_name, leave) => {
        const result = await connectOpenHop();
        const { second, sent } = await reactTwice(result);

        rpc.answersSends = true;
        rpc.getContacts = () => Promise.resolve([]);
        await start(() => leave(result));
        await runFor(60, () => second() !== 'pending');

        expect(second()).toMatch(/radio changed/);
        expect(rpc.sends).toHaveLength(sent + 1);
      });
    });

    it.each([
      [
        'a disconnect',
        (result: Awaited<ReturnType<typeof connectOpenHop>>) => result.current.disconnect(),
      ],
      [
        'a connect to another radio',
        (result: Awaited<ReturnType<typeof connectOpenHop>>) => {
          vi.mocked(window.electronAPI.meshcore.tcp.connect).mockImplementation(
            () =>
              new Promise((_resolve, reject) => {
                setTimeout(() => {
                  reject(new Error('connect ETIMEDOUT 10.0.0.8:5000'));
                }, 10_000);
              }),
          );
          return result.current.connect('tcp', '10.0.0.8:5000');
        },
      ],
    ])('no longer writes to the reopened session after %s', async (_name, leave) => {
      const result = await connectOpenHop();
      const send = await start(() => result.current.sendMessage('hello', 0));
      await runFor(10, () => send() !== 'pending');
      expect({ send: send(), opens: radio.opens }).toEqual({ send: 'done', opens: 2 });

      const left = await start(() => leave(result));
      await runFor(5, () => false);
      await act(() => result.current.deleteNode(0x1234));

      expect(vi.mocked(window.electronAPI.db.deleteMeshcoreContact).mock.lastCall).toEqual([
        getOfflineIdentityIdForProtocol('meshcore'),
        0x1234,
      ]);
      await runFor(15, () => left() !== 'pending');
    });

    it('does not hold up the next full connect', async () => {
      const result = await connectOpenHop();
      await loseReply(result);

      rpc.getContacts = () => Promise.resolve([]);
      const connect = await start(() => result.current.connect('tcp', '10.0.0.7:5000'));
      await runFor(60, () => connect() !== 'pending');

      expect(connect()).toBe('done');
      expect(result.current.state.status).toBe('configured');
      expect(result.current.isRadioLinkClosed()).toBe(false);
    });

    /** The user disconnects while the send still waits for its reply. */
    async function disconnectDuringSend(result: Awaited<ReturnType<typeof connectOpenHop>>) {
      rpc.answersSends = false;
      const send = await start(() => result.current.sendMessage('lost', 0));
      await runFor(10, () => rpc.sends.length === 1);
      await act(async () => {
        await result.current.disconnect();
      });
      expect(result.current.state.status).toBe('disconnected');
      return send;
    }

    it('stays disconnected when the user disconnects meanwhile', async () => {
      const result = await connectOpenHop();
      const send = await disconnectDuringSend(result);

      await runFor(60, () => false);

      expect(send()).not.toMatch(/pending|done/);
      expect(result.current.state.status).toBe('disconnected');
      expect(isMeshcoreTcpOpenHopDeadAccepted()).toBe(false);
      expect({ sends: rpc.sends.length, opens: radio.opens }).toEqual({ sends: 1, opens: 2 });
    });

    it('fails the send at once when the user disconnects while the older link is closing', async () => {
      const result = await connectOpenHop();
      let closed = (): void => {};
      vi.mocked(window.electronAPI.meshcore.tcp.disconnect).mockImplementationOnce(
        () => new Promise((resolve) => (closed = resolve)),
      );
      const closes = vi.mocked(window.electronAPI.meshcore.tcp.disconnect).mock.calls.length;
      const send = await start(() => result.current.sendMessage('lost', 0));
      await runFor(
        10,
        () => vi.mocked(window.electronAPI.meshcore.tcp.disconnect).mock.calls.length > closes,
      );

      await act(async () => {
        void result.current.disconnect();
        await vi.advanceTimersByTimeAsync(0);
        closed();
        await vi.advanceTimersByTimeAsync(1_000);
      });

      expect(send()).not.toMatch(/pending|done/);
      expect({ sends: rpc.sends.length, opens: radio.opens }).toEqual({ sends: 0, opens: 1 });
    });

    // The older link can take long to close: another protocol's connect may be ahead of it.
    it.each([1, 5])(
      'does not touch the radio picked while the older link takes %s s to close',
      async (seconds) => {
        const result = await connectOpenHop();
        let closed = (): void => {};
        vi.mocked(window.electronAPI.meshcore.tcp.disconnect).mockImplementationOnce(
          () => new Promise((resolve) => (closed = resolve)),
        );
        rpc.getContacts = () => Promise.resolve([]);
        const connect = await start(() => result.current.connect('tcp', '10.0.0.8:5000'));
        const send = await start(() => result.current.sendMessage('for the older radio', 0));
        await runFor(seconds, () => false);
        closed();
        await runFor(60, () => false);

        expect(send()).not.toMatch(/pending|done/);
        expect({
          connect: connect(),
          status: result.current.state.status,
          linkClosed: result.current.isRadioLinkClosed(),
          address: vi.mocked(window.electronAPI.meshcore.tcp.connect).mock.lastCall?.[0],
          sends: rpc.sends.length,
          opens: radio.opens,
        }).toEqual({
          connect: 'done',
          status: 'configured',
          linkClosed: false,
          address: '10.0.0.8',
          sends: 0,
          opens: 2,
        });
      },
    );

    it('leaves a connect made right after that disconnect alone', async () => {
      const result = await connectOpenHop();
      await disconnectDuringSend(result);

      rpc.getContacts = () => Promise.resolve([]);
      const connect = await start(() => result.current.connect('tcp', '10.0.0.8:5000'));
      await runFor(20, () => connect() !== 'pending');
      const state = () => ({
        connect: connect(),
        status: result.current.state.status,
        // Read from the radio by a full setup only; the disconnect cleared it.
        radio: result.current.selfInfo?.name,
        linkClosed: result.current.isRadioLinkClosed(),
      });
      const live = {
        connect: 'done',
        status: 'configured',
        radio: 'TCP test radio',
        linkClosed: false,
      };
      expect(state()).toEqual(live);

      await runFor(60, () => false);
      expect(state()).toEqual(live);
    });

    // A saved radio can be picked while another one is connected, with no disconnect first.
    it.each([
      ['before the send reopens the link', 0],
      ['while the send waits for its reply', 1],
    ])('stays on the radio the user switches to %s', async (_name, sent) => {
      const result = await connectOpenHop();
      rpc.answersSends = false;
      const send = await start(() => result.current.sendMessage('lost', 0));
      await runFor(sent === 0 ? 1 : 10, () => sent > 0 && rpc.sends.length === sent);
      expect(rpc.sends).toHaveLength(sent);

      rpc.getContacts = () => Promise.resolve([]);
      const connect = await start(() => result.current.connect('tcp', '10.0.0.8:5000'));
      await runFor(60, () => false);

      expect(send()).not.toMatch(/pending|done/);
      expect({
        connect: connect(),
        status: result.current.state.status,
        linkClosed: result.current.isRadioLinkClosed(),
        address: vi.mocked(window.electronAPI.meshcore.tcp.connect).mock.lastCall?.[0],
        sends: rpc.sends.length,
      }).toEqual({
        connect: 'done',
        status: 'configured',
        linkClosed: false,
        address: '10.0.0.8',
        sends: sent,
      });
    });

    it('does not disturb a send of the next session when its time limit ends', async () => {
      const result = await connectOpenHop();
      await disconnectDuringSend(result);
      const limitEnds = Date.now() + MESHCORE_OPENHOP_SEND_TIMEOUT_MS;
      rpc.getContacts = () => {
        radio.close();
        return Promise.resolve([]);
      };
      const connect = await start(() => result.current.connect('tcp', '10.0.0.7:5000'));
      await runFor(20, () => connect() !== 'pending');
      expect(connect()).toBe('done');
      expect(result.current.isRadioLinkClosed()).toBe(true);
      await runFor(60, () => Date.now() >= limitEnds - 2_000);

      // The limit ends while this send waits for its own reopen.
      rpc.answersSends = true;
      const next = await start(() => result.current.sendMessage('next', 0));
      await runFor(60, () => next() !== 'pending');

      expect(next()).toBe('done');
      expect(rpc.sends).toHaveLength(2);
    });

    it('does not cut off a long read of the waiting messages', async () => {
      const result = await connectOpenHop();
      let read = false;
      rpc.getWaitingMessages = () =>
        new Promise((resolve) => {
          setTimeout(() => {
            read = true;
            resolve([]);
          }, MESHCORE_OPENHOP_SEND_TIMEOUT_MS + 10_000);
        });

      const drain = await start(() => result.current.syncWaitingMessages());
      await runFor(120, () => drain() !== 'pending');

      expect({ drain: drain(), read }).toEqual({ drain: 'done', read: true });
    });
  });
});
