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

const SELF_PUBKEY = new Uint8Array(32).fill(0x5a);

const rpc = vi.hoisted(() => ({
  getChannels: (): Promise<unknown> => Promise.resolve([]),
}));

vi.mock('@liamcottle/meshcore.js', () => {
  class MockEvents {
    on(event: string | number, cb: (...args: unknown[]) => void) {
      touch(event);
      touch(cb);
    }
    off(event: string | number, cb: (...args: unknown[]) => void) {
      touch(event);
      touch(cb);
    }
    once(event: string | number, cb: (...args: unknown[]) => void) {
      touch(event);
      touch(cb);
    }
    emit(event: string | number, ...args: unknown[]) {
      touch(event);
      touch(args);
    }
    async close() {
      await Promise.resolve();
    }
  }

  class MockSerialConnection extends MockEvents {
    async onConnected() {
      await Promise.resolve();
    }
    onDisconnected() {
      touch(this);
    }
    onDataReceived(bytes: Uint8Array) {
      touch(bytes);
    }
    getSelfInfo = vi.fn().mockResolvedValue({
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
    getContacts = vi.fn().mockResolvedValue([]);
    getChannels = () => rpc.getChannels();
    syncDeviceTime = vi.fn().mockResolvedValue(undefined);
    syncNextMessage = vi.fn().mockResolvedValue(null);
    getWaitingMessages = vi.fn().mockResolvedValue([]);
    getBatteryVoltage = vi.fn().mockResolvedValue({ batteryMilliVolts: 4200 });
    sendFloodAdvert = vi.fn().mockResolvedValue(undefined);
    // No indexed channel reads: the init falls back to getChannels() above.
    sendToRadioFrame = vi
      .fn()
      .mockRejectedValue(new Error('Radio did not report a supported channel capacity'));
  }

  return {
    CayenneLpp: { parse: vi.fn().mockReturnValue([]) },
    Connection: MockEvents,
    SerialConnection: MockSerialConnection,
    WebSerialConnection: MockSerialConnection,
  };
});

import { useMeshcoreRuntime } from '../runtime/useMeshcoreRuntime';
import { resetMeshcoreRuntimeElectronMocks } from '../vitestClearHelpers';

const PUBLIC_CHANNEL = [{ channelIdx: 0, name: 'Public', secret: new Uint8Array(16) }];

/** The radio as main's TCP bridge (`src/main/ipc/tcp-bridge.ts`) presents it to the renderer. */
class TcpRadio {
  reachable = true;
  /** Every connect main was asked for, refused ones included. */
  opens = 0;
  private up = false;
  private listeners = new Set<() => void>();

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
});
