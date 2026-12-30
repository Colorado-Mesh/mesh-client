/**
 * A MeshCore radio that stops answering must not hold up its own connect or the next one.
 *
 * Setup calls: on a silent link the configure stall watchdog reconnects. It never fires while other frames keep
 * arriving, so on a busy mesh each unanswered call needs a limit of its own.
 */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';

import { MANUAL_CONTACTS_KEY } from './meshcore/meshcoreHookPreamble';

const SELF_PUBKEY = new Uint8Array(32).fill(0x5a);

/** Calls the radio does not answer in this test. `onConnected` is the handshake. */
const lost = vi.hoisted(() => new Set<string>());
const exportPrivateKey = vi.hoisted(() => vi.fn());

vi.mock('@liamcottle/meshcore.js', () => {
  const answer = <T,>(call: string, value: T): Promise<T> =>
    lost.has(call) ? new Promise(() => {}) : Promise.resolve(value);

  class MockConnection {
    on = vi.fn();
    off = vi.fn();
    once = vi.fn();
    emit = vi.fn();
    onDisconnected = vi.fn();
    onDataReceived = vi.fn();
    onConnected = () => answer('onConnected', undefined);
    close = () => Promise.resolve();
    getSelfInfo = () =>
      Promise.resolve({
        publicKey: new Uint8Array(32).fill(0x5a),
        name: 'Setup test radio',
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
    getContacts = () => answer('getContacts', []);
    getChannels = () =>
      Promise.resolve([{ channelIdx: 0, name: 'Public', secret: new Uint8Array(16) }]);
    syncNextMessage = () => Promise.resolve(null);
    getWaitingMessages = () => Promise.resolve([]);
    sendFloodAdvert = () => Promise.resolve();
    sendToRadioFrame = () => Promise.reject(new Error('unsupported'));
    setManualAddContacts = () => answer('setManualAddContacts', undefined);
    syncDeviceTime = () => answer('syncDeviceTime', undefined);
    getBatteryVoltage = () => answer('getBatteryVoltage', { batteryMilliVolts: 4200 });
    setFloodScope = () => answer('setFloodScope', undefined);
    deviceQuery = () => answer('deviceQuery', { firmwareVer: 3 });
    exportPrivateKey = exportPrivateKey;
  }

  return {
    CayenneLpp: { parse: vi.fn().mockReturnValue([]) },
    Connection: MockConnection,
    SerialConnection: MockConnection,
    WebSerialConnection: MockConnection,
  };
});

import { mergeAppSetting } from '../lib/appSettingsStorage';
import { meshcoreProtocol } from '../lib/protocols/MeshCoreProtocol';
import { BLE_RECONNECT_ATTEMPT_BUDGET_MS } from '../lib/timeConstants';
import { mockConsoleWarn } from '../lib/vitestConsoleMock';
import { useMeshcoreRuntime } from '../runtime/useMeshcoreRuntime';
import { resetMeshcoreRuntimeElectronMocks } from '../vitestClearHelpers';

describe('useMeshcoreRuntime when the radio stops answering', () => {
  let spies: MockInstance[];
  let unmount: (() => void) | undefined;
  /** Any inbound frame, as the connection driver counts it. */
  let receiveFrame: (() => void) | undefined;
  /** Main's report that the radio closed the socket. */
  const closeListeners = new Set<() => void>();

  beforeEach(() => {
    resetMeshcoreRuntimeElectronMocks();
    lost.clear();
    exportPrivateKey.mockReset().mockResolvedValue(new Uint8Array(64));
    localStorage.setItem(MANUAL_CONTACTS_KEY, 'true');
    mergeAppSetting('meshcoreFloodScopeHashtag', '#colorado', 'test');
    const { tcp } = window.electronAPI.meshcore;
    vi.mocked(tcp.connect).mockResolvedValue(undefined);
    vi.mocked(tcp.disconnect).mockResolvedValue(undefined);
    vi.mocked(tcp.onData).mockReturnValue(() => {});
    closeListeners.clear();
    vi.mocked(tcp.onDisconnected).mockImplementation((cb) => {
      closeListeners.add(cb);
      return () => {
        closeListeners.delete(cb);
      };
    });
    spies = [
      vi.spyOn(meshcoreProtocol, 'subscribe').mockImplementation((_handle, _emit, onActivity) => {
        receiveFrame = onActivity;
        return () => {};
      }),
      vi.spyOn(meshcoreProtocol, 'destroyDevice').mockResolvedValue(undefined),
      vi.spyOn(meshcoreProtocol, 'discoverSelf').mockResolvedValue({ publicKey: SELF_PUBKEY }),
      mockConsoleWarn().spy,
      vi.spyOn(console, 'error').mockImplementation(() => {}),
    ];
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });

  afterEach(() => {
    unmount?.();
    unmount = undefined;
    vi.useRealTimers();
    for (const spy of spies) spy.mockRestore();
    localStorage.clear();
  });

  /** Connect, then run the clock until the connect settles or `seconds` have passed. */
  async function connectFor(seconds: number, link: 'busy' | 'silent') {
    const rendered = renderHook(() => useMeshcoreRuntime());
    unmount = rendered.unmount;
    let settled = 'pending';
    await act(async () => {
      void rendered.result.current.connect('tcp', '10.0.0.7:5000').then(
        () => (settled = 'connected'),
        () => (settled = 'failed'),
      );
      await vi.advanceTimersByTimeAsync(0);
    });
    for (let i = 0; i < seconds && settled === 'pending'; i++) {
      await act(async () => {
        if (link === 'busy' && i % 20 === 0) receiveFrame?.();
        await vi.advanceTimersByTimeAsync(1_000);
      });
    }
    return settled;
  }

  const opens = () => vi.mocked(window.electronAPI.meshcore.tcp.connect).mock.calls.length;

  it.each([
    'setManualAddContacts',
    'syncDeviceTime',
    'getBatteryVoltage',
    'setFloodScope',
    'deviceQuery',
  ])('finishes the setup on a busy link when %s is not answered', async (call) => {
    lost.add(call);

    expect(await connectFor(5 * 60, 'busy')).toBe('connected');
    // The last setup step still ran, on the same link.
    expect(exportPrivateKey).toHaveBeenCalledTimes(1);
    expect(opens()).toBe(1);
  });

  it('still reconnects a link that has gone silent instead of finishing the setup', async () => {
    // The last limited call: after it nothing else would keep the setup and its watchdog running.
    lost.add('deviceQuery');

    expect(await connectFor(5 * 60, 'silent')).toBe('failed');
    expect(exportPrivateKey).not.toHaveBeenCalled();
    lost.clear();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(opens()).toBe(2);
  });

  describe('and the user picks another radio during the auto-reconnect', () => {
    let runtime: { current: ReturnType<typeof useMeshcoreRuntime> };

    async function connect(host: string) {
      let settled = 'pending';
      await act(async () => {
        void runtime.current.connect('tcp', host).then(
          () => (settled = 'connected'),
          () => (settled = 'failed'),
        );
        await vi.advanceTimersByTimeAsync(0);
      });
      return () => settled;
    }

    async function runUntil(done: () => boolean, seconds = 60) {
      for (let i = 0; i < seconds && !done(); i++) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1_000);
        });
      }
    }

    /** Connect, drop the link, and let the auto-reconnect get as far as the `unanswered` call. */
    async function reconnectUntil(unanswered?: string) {
      const rendered = renderHook(() => useMeshcoreRuntime());
      unmount = rendered.unmount;
      runtime = rendered.result;
      const first = await connect('10.0.0.7:5000');
      await runUntil(() => first() !== 'pending');
      expect(first()).toBe('connected');
      if (unanswered) lost.add(unanswered);
      act(() => {
        for (const cb of [...closeListeners]) cb();
      });
      await runUntil(() => opens() === 2);
      lost.clear();
    }

    it('connects to it when the reconnect is waiting for the handshake', async () => {
      await reconnectUntil('onConnected');
      const second = await connect('10.0.0.8:5000');
      await runUntil(() => second() !== 'pending');

      expect({ connect: second(), status: runtime.current.state.status }).toEqual({
        connect: 'connected',
        status: 'configured',
      });
      expect(vi.mocked(window.electronAPI.meshcore.tcp.connect).mock.calls.at(-1)).toEqual([
        '10.0.0.8',
        5000,
      ]);
      expect(opens()).toBe(3);
    });

    describe('connects it on a socket the replaced reconnect leaves open', () => {
      let socketOpen: boolean;

      beforeEach(() => {
        const { tcp } = window.electronAPI.meshcore;
        socketOpen = false;
        vi.mocked(meshcoreProtocol.destroyDevice).mockImplementation(() => tcp.disconnect());
        vi.mocked(tcp.disconnect).mockImplementation(() => {
          socketOpen = false;
          return Promise.resolve();
        });
      });

      function openTakes(ms: () => number) {
        vi.mocked(window.electronAPI.meshcore.tcp.connect).mockImplementation(async () => {
          const delay = ms();
          await new Promise((resolve) => {
            setTimeout(resolve, delay);
          });
          socketOpen = true;
        });
      }

      it('when the reconnect was loading contacts', async () => {
        await reconnectUntil('getContacts');
        // Slow enough that the replaced reconnect notices it was replaced while this one opens.
        openTakes(() => 200);
        const second = await connect('10.0.0.8:5000');
        await runUntil(() => second() !== 'pending');

        expect(opens()).toBe(3);
        expect({ second: second(), socketOpen }).toEqual({ second: 'connected', socketOpen: true });
      });

      it('when the reconnect opens after its time budget', async () => {
        const lateOpenMs = BLE_RECONNECT_ATTEMPT_BUDGET_MS + 10_000;
        openTakes(() => (opens() === 2 ? lateOpenMs : 200));
        await reconnectUntil();
        const second = await connect('10.0.0.8:5000');
        await runUntil(() => second() !== 'pending', lateOpenMs / 1_000 + 60);

        expect(opens()).toBe(3);
        expect({ second: second(), socketOpen }).toEqual({ second: 'connected', socketOpen: true });
      });
    });
  });
});
