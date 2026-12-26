import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { bytesToHex } from '../../shared/hexBytes';
import { touch } from '../../shared/touch';

const selfInfoPayload = {
  name: 'SelfRadio',
  publicKey: new Uint8Array(32).fill(0xab),
  type: 1,
  txPower: 22,
  radioFreq: 902_000_000,
};

const initialKeyHex = '01'.repeat(16);
let radioScope: { name: string; keyHex: string } | null = {
  name: 'no-oslo',
  keyHex: initialKeyHex,
};
let failScopeRead = false;
let floodAdvertSends = 0;
let holdScopeRead = false;
let releaseHeldScopeRead: (() => void) | null = null;

function releaseScopeRead(): void {
  const release = releaseHeldScopeRead;
  releaseHeldScopeRead = null;
  release?.();
}

function makeScopeReply(scope: { name: string; keyHex: string } | null): Uint8Array {
  if (!scope) return new Uint8Array([28]);
  const frame = new Uint8Array(48);
  frame[0] = 28;
  frame.set(new TextEncoder().encode(scope.name), 1);
  frame.set(
    Uint8Array.from(scope.keyHex.match(/.{2}/g) ?? [], (pair) => parseInt(pair, 16)),
    32,
  );
  return frame;
}

vi.mock('@liamcottle/meshcore.js', () => {
  class MockEvents {
    private listeners = new Map<string | number, Set<(...args: unknown[]) => void>>();
    on(event: string | number, cb: (...args: unknown[]) => void) {
      touch(event);
      touch(cb);
      const set = this.listeners.get(event) ?? new Set();
      set.add(cb);
      this.listeners.set(event, set);
    }
    off(event: string | number, cb: (...args: unknown[]) => void) {
      touch(event);
      touch(cb);
      this.listeners.get(event)?.delete(cb);
    }
    once(event: string | number, cb: (...args: unknown[]) => void) {
      const wrapped = (...args: unknown[]) => {
        this.off(event, wrapped);
        cb(...args);
      };
      this.on(event, wrapped);
    }
    emit(event: string | number, ...args: unknown[]) {
      touch(event);
      touch(args);
      this.listeners.get(event)?.forEach((cb) => {
        cb(...args);
      });
    }
  }

  class MockWebSerialConnection extends MockEvents {
    close = vi.fn().mockResolvedValue(undefined);
    getSelfInfo = vi.fn().mockResolvedValue(selfInfoPayload);
    getContacts = vi.fn().mockResolvedValue([]);
    getChannels = vi
      .fn()
      .mockResolvedValue([{ channelIdx: 0, name: 'Public', secret: new Uint8Array(16) }]);
    deviceQuery = vi.fn().mockResolvedValue({
      firmwareVer: 11,
      firmware_build_date: 'test',
      manufacturerModel: 'test',
    });
    syncDeviceTime = vi.fn().mockResolvedValue(undefined);
    getWaitingMessages = vi.fn().mockResolvedValue([]);
    syncNextMessage = vi.fn().mockResolvedValue(null);
    setOtherParams = vi.fn().mockResolvedValue(undefined);
    setAutoAddContacts = vi.fn().mockResolvedValue(undefined);
    setManualAddContacts = vi.fn().mockResolvedValue(undefined);
    getBatteryVoltage = vi.fn().mockResolvedValue({ batteryMilliVolts: 4200 });
    getStatsCore = vi.fn().mockResolvedValue({
      type: 0,
      raw: new Uint8Array(9),
      data: { batteryMilliVolts: 4100, uptimeSecs: 1, queueLen: 0 },
    });
    getStatsRadio = vi.fn().mockResolvedValue({
      type: 1,
      raw: new Uint8Array([1]),
      data: { noiseFloor: -110, lastRssi: -90, lastSnr: 5, txAirSecs: 0, rxAirSecs: 0 },
    });
    getStatsPackets = vi.fn().mockResolvedValue({
      type: 2,
      raw: new Uint8Array([2]),
      data: {
        recv: 0,
        sent: 0,
        nSentFlood: 0,
        nSentDirect: 0,
        nRecvFlood: 0,
        nRecvDirect: 0,
        nRecvErrors: 0,
      },
    });
    sendFloodAdvert = vi.fn(() => {
      floodAdvertSends += 1;
      return Promise.resolve();
    });
    exportPrivateKey = vi.fn().mockResolvedValue({ privateKey: new Uint8Array(64) });
    sendToRadioFrame = vi.fn((data: Uint8Array) => {
      touch(data);
      if (data[0] === 64) {
        const reply = failScopeRead ? new Uint8Array([1, 6]) : makeScopeReply(radioScope);
        if (holdScopeRead) {
          releaseHeldScopeRead = () => {
            this.emit('rx', reply);
          };
          return;
        }
        queueMicrotask(() => {
          this.emit('rx', reply);
        });
        return;
      }
      if (data[0] === 59) {
        // Auto-add config query: reply so connect does not wait for its timeout.
        queueMicrotask(() => {
          this.emit('rx', new Uint8Array([25, 0, 4]));
        });
        return;
      }
      if (data[0] === 63) {
        if (data.length < 48) {
          radioScope = null;
        } else {
          const nameBytes = data.subarray(1, 32);
          const nul = nameBytes.indexOf(0);
          radioScope = {
            name: new TextDecoder().decode(nul >= 0 ? nameBytes.subarray(0, nul) : nameBytes),
            keyHex: bytesToHex(data.subarray(32, 48)),
          };
        }
        queueMicrotask(() => {
          this.emit('rx', new Uint8Array([0]));
        });
        return;
      }
      // Pre-v3 DeviceInfo → channel capacity read falls back to getChannels().
      queueMicrotask(() => {
        this.emit('rx', new Uint8Array([13, 2, 0, 0, 0, 0, 0, 0]));
      });
    });
  }

  class MockConnection extends MockEvents {
    sendToRadioFrame(data: Uint8Array) {
      touch(data);
      return Promise.resolve();
    }
    close() {
      return Promise.resolve();
    }
  }

  return {
    CayenneLpp: { parse: vi.fn().mockReturnValue([]) },
    Connection: MockConnection,
    SerialConnection: MockConnection,
    WebSerialConnection: MockWebSerialConnection,
  };
});

import { meshcoreProtocol } from '../lib/protocols/MeshCoreProtocol';
import { useMeshcoreRuntime } from '../runtime/useMeshcoreRuntime';
import { resetMeshcoreRuntimeElectronMocks } from '../vitestClearHelpers';

function makeMockSerialPort() {
  return {
    open: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
    getInfo: vi.fn().mockReturnValue({ usbVendorId: 0x1234, usbProductId: 0x5678 }),
  };
}

describe('useMeshcoreRuntime default flood scope', () => {
  const originalSerial = navigator.serial;
  let subscribeSpy: ReturnType<typeof vi.spyOn>;
  let destroySpy: ReturnType<typeof vi.spyOn>;
  let discoverSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    resetMeshcoreRuntimeElectronMocks();
    radioScope = { name: 'no-oslo', keyHex: initialKeyHex };
    failScopeRead = false;
    floodAdvertSends = 0;
    holdScopeRead = false;
    releaseHeldScopeRead = null;
    vi.mocked(window.electronAPI.db.getNodes).mockResolvedValue([]);
    subscribeSpy = vi.spyOn(meshcoreProtocol, 'subscribe').mockReturnValue(() => {});
    destroySpy = vi.spyOn(meshcoreProtocol, 'destroyDevice').mockResolvedValue(undefined);
    discoverSpy = vi.spyOn(meshcoreProtocol, 'discoverSelf').mockResolvedValue({
      publicKey: selfInfoPayload.publicKey,
    });
  });

  afterEach(() => {
    Object.defineProperty(navigator, 'serial', {
      configurable: true,
      value: originalSerial,
    });
    subscribeSpy.mockRestore();
    destroySpy.mockRestore();
    discoverSpy.mockRestore();
  });

  it('reads the persisted scope on connect and applies/clears plain-name updates', async () => {
    const port = makeMockSerialPort();
    Object.defineProperty(navigator, 'serial', {
      configurable: true,
      value: { requestPort: vi.fn().mockResolvedValue(port) },
    });

    const { result, unmount } = renderHook(() => useMeshcoreRuntime());
    let connectPromise: Promise<void> | undefined;
    await act(async () => {
      connectPromise = result.current.connect('serial');
      await Promise.resolve();
    });
    await act(async () => {
      await connectPromise;
    });
    await waitFor(() => {
      expect(result.current.state.meshcoreDefaultFloodScope).toEqual({
        name: 'no-oslo',
        keyHex: initialKeyHex,
      });
    });
    expect(result.current.state.meshcoreDefaultFloodScopeVerified).toBe(true);

    await act(async () => {
      await result.current.applyMeshcoreDefaultFloodScope('no-0301');
    });
    const expectedKey = bytesToHex(
      new Uint8Array(
        await crypto.subtle.digest('SHA-256', new TextEncoder().encode('#no-0301')),
      ).subarray(0, 16),
    );
    expect(result.current.state.meshcoreDefaultFloodScope).toEqual({
      name: 'no-0301',
      keyHex: expectedKey,
    });

    await act(async () => {
      await result.current.applyMeshcoreDefaultFloodScope('');
    });
    expect(result.current.state.meshcoreDefaultFloodScope).toBeNull();
    expect(result.current.state.meshcoreDefaultFloodScopeVerified).toBe(true);
    expect(radioScope).toBeNull();

    await act(async () => {
      await result.current.disconnect();
    });
    unmount();
  });

  it('leaves the scope unknown on read failure and reconciles before sending a flood advert', async () => {
    failScopeRead = true;
    const port = makeMockSerialPort();
    Object.defineProperty(navigator, 'serial', {
      configurable: true,
      value: { requestPort: vi.fn().mockResolvedValue(port) },
    });

    const { result, unmount } = renderHook(() => useMeshcoreRuntime());
    let connectPromise: Promise<void> | undefined;
    await act(async () => {
      connectPromise = result.current.connect('serial');
      await Promise.resolve();
    });
    await act(async () => {
      await connectPromise;
    });
    expect(result.current.state.meshcoreDefaultFloodScope).toBeUndefined();
    expect(result.current.state.meshcoreDefaultFloodScopeVerified).toBe(false);

    failScopeRead = false;
    await act(async () => {
      await result.current.sendAdvert();
    });
    expect(result.current.state.meshcoreDefaultFloodScope).toEqual({
      name: 'no-oslo',
      keyHex: initialKeyHex,
    });
    expect(result.current.state.meshcoreDefaultFloodScopeVerified).toBe(true);
    expect(floodAdvertSends).toBe(1);

    await act(async () => {
      await result.current.disconnect();
    });
    unmount();
  });

  it('still sends the flood advert when the scope read fails during send', async () => {
    failScopeRead = true;
    const port = makeMockSerialPort();
    Object.defineProperty(navigator, 'serial', {
      configurable: true,
      value: { requestPort: vi.fn().mockResolvedValue(port) },
    });

    const { result, unmount } = renderHook(() => useMeshcoreRuntime());
    let connectPromise: Promise<void> | undefined;
    await act(async () => {
      connectPromise = result.current.connect('serial');
      await Promise.resolve();
    });
    await act(async () => {
      await connectPromise;
    });
    expect(result.current.state.meshcoreDefaultFloodScope).toBeUndefined();
    expect(result.current.state.meshcoreDefaultFloodScopeVerified).toBe(false);

    await act(async () => {
      await result.current.sendAdvert();
    });
    expect(floodAdvertSends).toBe(1);
    expect(result.current.state.meshcoreDefaultFloodScope).toBeUndefined();
    expect(result.current.state.meshcoreDefaultFloodScopeVerified).toBe(false);

    await act(async () => {
      await result.current.disconnect();
    });
    unmount();
  });

  it('propagates a superseded scope read and does not send on the retired connection', async () => {
    failScopeRead = true;
    const port = makeMockSerialPort();
    Object.defineProperty(navigator, 'serial', {
      configurable: true,
      value: { requestPort: vi.fn().mockResolvedValue(port) },
    });

    const { result, unmount } = renderHook(() => useMeshcoreRuntime());
    let connectPromise: Promise<void> | undefined;
    await act(async () => {
      connectPromise = result.current.connect('serial');
      await Promise.resolve();
    });
    await act(async () => {
      await connectPromise;
    });
    expect(result.current.state.meshcoreDefaultFloodScope).toBeUndefined();
    expect(result.current.state.meshcoreDefaultFloodScopeVerified).toBe(false);

    failScopeRead = false;
    holdScopeRead = true;
    let sendError: unknown;
    const sendPromise = result.current.sendAdvert().catch((e: unknown) => {
      sendError = e;
    });
    await waitFor(() => {
      expect(releaseHeldScopeRead).not.toBeNull();
    });
    await act(async () => {
      await result.current.disconnect();
    });
    await act(async () => {
      releaseScopeRead();
      await sendPromise;
    });
    expect(sendError).toBeInstanceOf(Error);
    expect((sendError as Error).message).toContain(
      'Connection changed before flood advert scope verification completed',
    );
    expect(floodAdvertSends).toBe(0);
    holdScopeRead = false;
    unmount();
  });
});
