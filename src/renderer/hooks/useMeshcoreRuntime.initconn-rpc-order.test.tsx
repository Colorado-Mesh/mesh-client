/**
 * Serial USB, TCP, and Linux Web Bluetooth init run getSelfInfo → getContacts → getChannels
 * before post-init RPCs. Noble BLE (macOS/Windows) keeps overlapping init RPCs.
 */
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { touch } from '@/shared/touch';

import { getIdentityIdForProtocol } from '../lib/identityByProtocol';
import * as mqttIdentity from '../lib/meshcoreMqttIdentityExport';
import * as selfTelemetry from '../lib/meshcoreSelfTelemetryRpc';
import { pubkeyToNodeId } from '../lib/meshcoreUtils';
import { meshcoreProtocol } from '../lib/protocols/MeshCoreProtocol';
import { getMeshcoreSession } from '../lib/sessions/meshcoreSession';
import { useConnectionStore } from '../stores/connectionStore';
import { useMeshcoreMqttFeedStatusStore } from '../stores/meshcoreMqttFeedStatusStore';

const webSerialBox = vi.hoisted(() => ({
  current: null as { emit: (event: string | number, payload?: unknown) => void } | null,
}));

const getSelfInfoMock = vi.fn();
const getContactsMock = vi.fn();
const getChannelsMock = vi.fn();

const SELF_PUBKEY = new Uint8Array(32).fill(0xab);
SELF_PUBKEY[0] = 0xcd;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/** Shared companion RPC surface for WebSerial (USB) and SerialConnection (TCP-over-IPC). */
function assignCompanionRpcMocks<T extends object>(target: T): T {
  Object.assign(target, {
    getSelfInfo: getSelfInfoMock,
    getContacts: getContactsMock,
    getChannels: getChannelsMock,
    deviceQuery: vi.fn().mockResolvedValue({
      firmwareVer: 1,
      firmware_build_date: 'test',
      manufacturerModel: 'test',
    }),
    syncDeviceTime: vi.fn().mockResolvedValue(undefined),
    getWaitingMessages: vi.fn().mockResolvedValue([]),
    syncNextMessage: vi.fn().mockResolvedValue(null),
    setOtherParams: vi.fn().mockResolvedValue(undefined),
    setAutoAddContacts: vi.fn().mockResolvedValue(undefined),
    setManualAddContacts: vi.fn().mockResolvedValue(undefined),
    getBatteryVoltage: vi.fn().mockResolvedValue({ batteryMilliVolts: 4200 }),
    getStatsCore: vi.fn().mockResolvedValue({
      type: 0,
      raw: new Uint8Array(9),
      data: { batteryMilliVolts: 4100, uptimeSecs: 1, queueLen: 0 },
    }),
    getStatsRadio: vi.fn().mockResolvedValue({
      type: 1,
      raw: new Uint8Array([1]),
      data: { noiseFloor: -110, lastRssi: -90, lastSnr: 5, txAirSecs: 0, rxAirSecs: 0 },
    }),
    getStatsPackets: vi.fn().mockResolvedValue({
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
    }),
    sendFloodAdvert: vi.fn().mockResolvedValue(undefined),
  });
  return target;
}

vi.mock('@liamcottle/meshcore.js', () => {
  class MockWebSerialConnection {
    private listeners = new Map<string | number, Set<(...args: unknown[]) => void>>();

    constructor(port: unknown) {
      touch(port);
      assignCompanionRpcMocks(this);
      webSerialBox.current = this;
    }
    on(event: string | number, cb: (...args: unknown[]) => void) {
      const listeners = this.listeners.get(event) ?? new Set();
      listeners.add(cb);
      this.listeners.set(event, listeners);
      return undefined;
    }
    off(event: string | number, cb: (...args: unknown[]) => void) {
      this.listeners.get(event)?.delete(cb);
      return undefined;
    }
    once(event: string | number, cb: (...args: unknown[]) => void) {
      const wrapped = (...args: unknown[]) => {
        this.off(event, wrapped);
        cb(...args);
      };
      this.on(event, wrapped);
      return undefined;
    }
    emit(event: string | number, ...args: unknown[]) {
      this.listeners.get(event)?.forEach((cb) => {
        cb(...args);
      });
      return undefined;
    }
    close = vi.fn().mockResolvedValue(undefined);
    sendToRadioFrame = vi.fn().mockImplementation((data: Uint8Array) => {
      touch(data);
      // Pre-v3 DeviceInfo → fetchMeshcoreInitChannels falls back to getChannels().
      this.emit('rx', new Uint8Array([13, 2, 0, 0, 0, 0, 0, 0]));
    });
  }

  class MockSerialConnection {
    constructor() {
      assignCompanionRpcMocks(this);
    }
    write(bytes: Uint8Array) {
      touch(bytes);
    }
    onDataReceived(value: Uint8Array) {
      touch(value);
    }
    async onConnected() {
      await Promise.resolve();
    }
    onDisconnected() {
      return undefined;
    }
    close = vi.fn().mockResolvedValue(undefined);
    on() {
      return undefined;
    }
    off() {
      return undefined;
    }
    once() {
      return undefined;
    }
    emit() {
      return undefined;
    }
    sendToRadioFrame = vi
      .fn()
      .mockRejectedValue(new Error('Radio did not report a supported channel capacity'));
  }

  class MockConnection {
    close = vi.fn().mockResolvedValue(undefined);
    on() {
      return undefined;
    }
    off() {
      return undefined;
    }
    once() {
      return undefined;
    }
    emit() {
      return undefined;
    }
  }

  return {
    CayenneLpp: { parse: vi.fn().mockReturnValue([]) },
    Connection: MockConnection,
    SerialConnection: MockSerialConnection,
    WebSerialConnection: MockWebSerialConnection,
  };
});

import { useMeshcoreRuntime } from '../runtime/useMeshcoreRuntime';
import { resetMeshcoreRuntimeElectronMocks } from '../vitestClearHelpers';

function makeMockSerialPort() {
  return {
    open: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
    writable: new WritableStream<Uint8Array>({ write: vi.fn() }),
    readable: new ReadableStream(),
    getInfo: vi.fn().mockReturnValue({ usbVendorId: 0x1234, usbProductId: 0x5678 }),
  };
}

const selfInfoPayload = {
  name: 'SelfRadio',
  publicKey: SELF_PUBKEY,
  type: 1,
  txPower: 22,
  radioFreq: 902_000_000,
};

function installSequentialInitGates(callOrder: string[]) {
  const selfInfoGate = deferred<undefined>();
  const contactsGate = deferred<undefined>();
  const channelsGate = deferred<undefined>();

  getSelfInfoMock.mockImplementation(async () => {
    callOrder.push('getSelfInfo:start');
    await selfInfoGate.promise;
    callOrder.push('getSelfInfo:end');
    return selfInfoPayload;
  });
  getContactsMock.mockImplementation(async () => {
    callOrder.push('getContacts:start');
    await contactsGate.promise;
    callOrder.push('getContacts:end');
    return [];
  });
  getChannelsMock.mockImplementation(async () => {
    callOrder.push('getChannels:start');
    await channelsGate.promise;
    callOrder.push('getChannels:end');
    // Non-empty SDK snapshot used after indexed capacity stub fails closed.
    return [
      {
        channelIdx: 0,
        name: 'Public',
        secret: new Uint8Array(16),
      },
    ];
  });

  return { selfInfoGate, contactsGate, channelsGate };
}

async function assertSequentialInitOrder(
  callOrder: string[],
  gates: ReturnType<typeof installSequentialInitGates>,
): Promise<void> {
  await waitFor(() => {
    expect(callOrder).toContain('getSelfInfo:start');
  });
  expect(callOrder).not.toContain('getContacts:start');
  expect(callOrder).not.toContain('getChannels:start');

  gates.selfInfoGate.resolve(undefined);
  await waitFor(() => {
    expect(callOrder).toContain('getSelfInfo:end');
    expect(callOrder).toContain('getContacts:start');
  });
  expect(callOrder).not.toContain('getChannels:start');

  gates.contactsGate.resolve(undefined);
  await waitFor(() => {
    expect(callOrder).toContain('getContacts:end');
  });
  expect(callOrder.indexOf('getChannels:start')).toBeGreaterThan(
    callOrder.indexOf('getContacts:end'),
  );

  gates.channelsGate.resolve(undefined);
  await waitFor(() => {
    expect(callOrder).toContain('getChannels:end');
  });
}

describe('useMeshcoreRuntime initConn RPC ordering', () => {
  const originalSerial = navigator.serial;
  let subscribeSpy: ReturnType<typeof vi.spyOn>;
  let destroySpy: ReturnType<typeof vi.spyOn>;
  let discoverSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    resetMeshcoreRuntimeElectronMocks();
    vi.mocked(window.electronAPI.db.getNodes).mockResolvedValue([]);
    vi.mocked(window.electronAPI.meshcore.tcp.connect).mockResolvedValue(undefined);
    vi.mocked(window.electronAPI.meshcore.tcp.disconnect).mockResolvedValue(undefined);
    vi.mocked(window.electronAPI.meshcore.tcp.write).mockResolvedValue(undefined);
    vi.mocked(window.electronAPI.meshcore.tcp.onData).mockReturnValue(() => {});
    vi.mocked(window.electronAPI.meshcore.tcp.onDisconnected).mockReturnValue(() => {});
    subscribeSpy = vi.spyOn(meshcoreProtocol, 'subscribe').mockReturnValue(() => {});
    destroySpy = vi.spyOn(meshcoreProtocol, 'destroyDevice').mockResolvedValue(undefined);
    discoverSpy = vi.spyOn(meshcoreProtocol, 'discoverSelf').mockResolvedValue({
      publicKey: SELF_PUBKEY,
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

  it('serial: getContacts waits for getSelfInfo; getChannels runs after contacts before connect finishes', async () => {
    const callOrder: string[] = [];
    const gates = installSequentialInitGates(callOrder);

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

    await assertSequentialInitOrder(callOrder, gates);

    await act(async () => {
      await connectPromise;
    });

    await act(async () => {
      await result.current.disconnect();
    });
    unmount();
  });

  it('tcp: a telemetry error cannot interrupt a pending MQTT key export', async () => {
    const key = deferred<boolean>();
    const exporting = vi
      .spyOn(mqttIdentity, 'exportAndPersistMeshcoreMqttIdentity')
      .mockReturnValue(key.promise);
    const telemetry = vi
      .spyOn(selfTelemetry, 'runMeshcoreSelfTelemetryRequest')
      .mockRejectedValue(new Error('unsupported telemetry'));
    getSelfInfoMock.mockResolvedValue(selfInfoPayload);
    getContactsMock.mockResolvedValue([]);
    getChannelsMock.mockResolvedValue([]);
    const { result, unmount } = renderHook(() => useMeshcoreRuntime());
    try {
      let connecting: Promise<void> | undefined;
      await act(async () => {
        connecting = result.current.connect('tcp', '192.168.88.29:5050');
        await Promise.resolve();
      });
      await waitFor(
        () => {
          expect(exporting).toHaveBeenCalledOnce();
        },
        { timeout: 4000 },
      );
      const callsWhileExportPending = telemetry.mock.calls.length;
      await act(async () => {
        key.resolve(true);
        await connecting;
      });
      expect(callsWhileExportPending).toBe(0);
      await waitFor(() => {
        expect(telemetry).toHaveBeenCalledOnce();
      });
    } finally {
      key.resolve(false);
      await act(async () => {
        await result.current.disconnect();
      });
      unmount();
      telemetry.mockRestore();
      exporting.mockRestore();
    }
  });

  it('tcp: getContacts waits for getSelfInfo; getChannels runs after contacts (sequential, not parallel)', async () => {
    const callOrder: string[] = [];
    const gates = installSequentialInitGates(callOrder);

    const { result, unmount } = renderHook(() => useMeshcoreRuntime());
    let connectPromise: Promise<void> | undefined;
    await act(async () => {
      connectPromise = result.current.connect('tcp', '192.168.88.29:5050');
      await Promise.resolve();
    });

    await assertSequentialInitOrder(callOrder, gates);

    await act(async () => {
      await connectPromise;
    });

    await act(async () => {
      await result.current.disconnect();
    });
    unmount();
  });

  it('tcp: latches session after self-info; UI configured after contacts dump; channels follow contacts', async () => {
    const callOrder: string[] = [];
    const gates = installSequentialInitGates(callOrder);

    const { result, unmount } = renderHook(() => useMeshcoreRuntime());
    let connectPromise: Promise<void> | undefined;
    await act(async () => {
      connectPromise = result.current.connect('tcp', '10.0.0.2:5050');
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(callOrder).toContain('getSelfInfo:start');
    });
    const selfNodeId = pubkeyToNodeId(SELF_PUBKEY);
    expect(getMeshcoreSession().getSelfName?.(selfNodeId)).toBeUndefined();

    gates.selfInfoGate.resolve(undefined);
    await waitFor(() => {
      expect(callOrder).toContain('getSelfInfo:end');
      expect(result.current.state.status).toBe('connected');
      expect(callOrder).toContain('getContacts:start');
    });
    expect(callOrder).not.toContain('getChannels:start');
    // Sending can use the radio name before the contact dump hydrates the node store.
    expect(getMeshcoreSession().getSelfName?.(selfNodeId)).toBe(selfInfoPayload.name);
    expect(getMeshcoreSession().getSelfName?.(selfNodeId + 1)).toBeUndefined();
    expect(getMeshcoreSession().getSelfName?.(0)).toBeUndefined();

    gates.contactsGate.resolve(undefined);
    await waitFor(() => {
      expect(callOrder).toContain('getContacts:end');
      expect(callOrder).toContain('getChannels:start');
      expect(result.current.state.status).toBe('configured');
    });

    gates.channelsGate.resolve(undefined);
    await waitFor(() => {
      expect(callOrder).toContain('getChannels:end');
      expect(result.current.state.status).toBe('configured');
    });

    await act(async () => {
      await connectPromise;
    });

    await act(async () => {
      await result.current.disconnect();
    });
    unmount();
  });

  it('tcp: peer disconnect after getContacts keeps configured from post-configure dump', async () => {
    const callOrder: string[] = [];
    const gates = installSequentialInitGates(callOrder);
    const discCallbacks: (() => void)[] = [];
    vi.mocked(window.electronAPI.meshcore.tcp.onDisconnected).mockImplementation((cb) => {
      discCallbacks.push(cb);
      return () => {};
    });

    const { result, unmount } = renderHook(() => useMeshcoreRuntime());
    let connectPromise: Promise<void> | undefined;
    await act(async () => {
      connectPromise = result.current.connect('tcp', '192.168.88.29:5050');
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(callOrder).toContain('getSelfInfo:start');
    });
    gates.selfInfoGate.resolve(undefined);
    await waitFor(() => {
      expect(callOrder).toContain('getContacts:start');
    });
    expect(result.current.state.status).toBe('connected');

    gates.contactsGate.resolve(undefined);
    // Wait until burst is captured (getContacts resolved) before emitting peer FIN.
    await waitFor(() => {
      expect(callOrder).toContain('getContacts:end');
    });
    expect(result.current.state.status).toBe('configured');
    await act(async () => {
      for (const cb of discCallbacks) cb();
      await Promise.resolve();
    });

    await act(async () => {
      await connectPromise;
    });

    // Burst-complete latches configured then queueMicrotask may start reconnect (dead bridge).
    expect(['configured', 'reconnecting']).toContain(result.current.state.status);
    expect(callOrder).not.toContain('getChannels:end');
    unmount();
  });

  it('tcp: write-dead after getContacts (before onDisconnected IPC) completes from burst', async () => {
    const { notifyMeshcoreTcpWriteDead } = await import('../lib/meshcore/meshcoreTcpInitBurst');
    const callOrder: string[] = [];
    const gates = installSequentialInitGates(callOrder);
    // Capture disconnect callbacks but do not fire them — simulate IPC lag behind write failures.
    vi.mocked(window.electronAPI.meshcore.tcp.onDisconnected).mockImplementation(() => () => {});

    const { result, unmount } = renderHook(() => useMeshcoreRuntime());
    let connectPromise: Promise<void> | undefined;
    await act(async () => {
      connectPromise = result.current.connect('tcp', '192.168.88.29:5050');
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(callOrder).toContain('getSelfInfo:start');
    });
    gates.selfInfoGate.resolve(undefined);
    await waitFor(() => {
      expect(callOrder).toContain('getContacts:start');
    });
    gates.contactsGate.resolve(undefined);
    await waitFor(() => {
      expect(callOrder).toContain('getContacts:end');
    });

    // Latch bridge dead as soon as contacts are held — before or during getChannels.
    await act(async () => {
      notifyMeshcoreTcpWriteDead();
      await Promise.resolve();
    });
    // Unblock a racing getChannels; deadWatch / skip path must not need its result.
    gates.channelsGate.resolve(undefined);

    await act(async () => {
      await connectPromise;
    });

    expect(['configured', 'reconnecting']).toContain(result.current.state.status);
    // Soft-skip or race-reject must not treat channels as successfully applied from a live bridge.
    // getChannels:end may appear if the mock resolved after skip; status + reconnect is the contract.
    expect(result.current.state.status).not.toBe('connected');
    unmount();
  });

  it('tcp: peer FIN during getContacts keeps configured (post-configure dump)', async () => {
    const callOrder: string[] = [];
    const gates = installSequentialInitGates(callOrder);
    const discCallbacks: (() => void)[] = [];
    vi.mocked(window.electronAPI.meshcore.tcp.onDisconnected).mockImplementation((cb) => {
      discCallbacks.push(cb);
      return () => {};
    });

    const { result, unmount } = renderHook(() => useMeshcoreRuntime());
    let connectPromise: Promise<void> | undefined;
    await act(async () => {
      connectPromise = result.current.connect('tcp', '10.0.0.9:5050');
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(callOrder).toContain('getSelfInfo:start');
    });
    gates.selfInfoGate.resolve(undefined);
    await waitFor(() => {
      expect(result.current.state.status).toBe('connected');
    });
    await waitFor(() => {
      expect(callOrder).toContain('getContacts:start');
    });
    expect(callOrder).not.toContain('getContacts:end');

    await act(async () => {
      for (const cb of discCallbacks) cb();
      await Promise.resolve();
    });
    // Unblock getContacts so soft-fail / empty-contacts path can finish.
    gates.contactsGate.resolve(undefined);

    await act(async () => {
      await connectPromise;
    });

    expect(callOrder).not.toContain('getChannels:start');
    expect(result.current.state.status).toBe('configured');
    unmount();
  });

  it('tcp: burst-complete dead bridge stays configured and skips getChannels', async () => {
    const callOrder: string[] = [];
    const gates = installSequentialInitGates(callOrder);
    const discCallbacks: (() => void)[] = [];
    vi.mocked(window.electronAPI.meshcore.tcp.onDisconnected).mockImplementation((cb) => {
      discCallbacks.push(cb);
      return () => {};
    });

    const { result, unmount } = renderHook(() => useMeshcoreRuntime());
    let connectPromise: Promise<void> | undefined;
    await act(async () => {
      connectPromise = result.current.connect('tcp', '10.0.0.8:5050');
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(callOrder).toContain('getSelfInfo:start');
    });
    gates.selfInfoGate.resolve(undefined);
    await waitFor(() => {
      expect(callOrder).toContain('getContacts:start');
    });
    gates.contactsGate.resolve(undefined);
    await waitFor(() => {
      expect(callOrder).toContain('getContacts:end');
    });
    expect(result.current.isRadioLinkClosed()).toBe(false);

    await act(async () => {
      for (const cb of discCallbacks) cb();
      await Promise.resolve();
    });

    await act(async () => {
      await connectPromise;
    });

    expect(callOrder).not.toContain('getChannels:end');
    await waitFor(() => {
      expect(result.current.state.status).toBe('configured');
    });
    // Still shown as configured, but nothing can be heard over it.
    expect(result.current.isRadioLinkClosed()).toBe(true);
    unmount();
  });

  it.each([
    ['its version', { firmwareVersion: 'v1.12.0' }, 'v1.12.0'],
    ['the build date when it names no version', {}, '27 Oct 2026'],
  ])('takes %s from the first DeviceInfo', async (_name, extra, expected) => {
    webSerialBox.current = null;
    getSelfInfoMock.mockImplementation(() => new Promise(() => {}));
    const port = makeMockSerialPort();
    Object.defineProperty(navigator, 'serial', {
      configurable: true,
      value: { requestPort: vi.fn().mockResolvedValue(port) },
    });

    const { result, unmount } = renderHook(() => useMeshcoreRuntime());
    void result.current.connect('serial').catch(() => {});
    await waitFor(() => {
      expect(getSelfInfoMock).toHaveBeenCalled();
    });
    const conn = webSerialBox.current as {
      emit: (event: string | number, payload?: unknown) => void;
    } | null;
    act(() => {
      conn?.emit(13, { firmware_build_date: '27 Oct 2026', firmwareVer: 14, ...extra });
    });
    expect(result.current.state.firmwareVersion).toBe(expected);
    unmount();
  });

  it('keeps MQTT shown as connected for an analyzer when the radio reports something new', async () => {
    webSerialBox.current = null;
    getSelfInfoMock.mockImplementation(() => new Promise(() => {}));
    const port = makeMockSerialPort();
    Object.defineProperty(navigator, 'serial', {
      configurable: true,
      value: { requestPort: vi.fn().mockResolvedValue(port) },
    });
    const onStatus = vi.mocked(window.electronAPI.mqtt.onStatus);
    onStatus.mockClear();
    useMeshcoreMqttFeedStatusStore.getState().reset();

    const { result, unmount } = renderHook(() => useMeshcoreRuntime());
    void result.current.connect('serial').catch(() => {});
    await waitFor(() => {
      expect(getSelfInfoMock).toHaveBeenCalled();
    });
    const shown = () => {
      const id = getIdentityIdForProtocol('meshcore');
      return id ? useConnectionStore.getState().connections[id] : undefined;
    };
    act(() => {
      for (const [listener] of onStatus.mock.calls) {
        listener({
          status: 'connected',
          protocol: 'meshcore',
          connectionId: 'observer:letsmesh-us',
          role: 'feed',
        });
      }
    });
    expect(shown()?.mqttStatus).toBe('connected');

    const conn = webSerialBox.current as {
      emit: (event: string | number, payload?: unknown) => void;
    } | null;
    act(() => {
      conn?.emit(13, { firmwareVersion: 'v1.12.0', firmwareVer: 14 });
    });
    expect(shown()).toMatchObject({ firmwareVersion: 'v1.12.0', mqttStatus: 'connected' });
    unmount();
    useMeshcoreMqttFeedStatusStore.getState().reset();
  });

  it('ignores DeviceInfo from a connection that is no longer current', async () => {
    webSerialBox.current = null;
    getSelfInfoMock.mockImplementation(() => new Promise(() => {}));
    const port = makeMockSerialPort();
    Object.defineProperty(navigator, 'serial', {
      configurable: true,
      value: { requestPort: vi.fn().mockResolvedValue(port) },
    });

    const { result, unmount } = renderHook(() => useMeshcoreRuntime());
    const connectPromise = result.current.connect('serial');
    void connectPromise.catch(() => {});
    await waitFor(() => {
      expect(getSelfInfoMock).toHaveBeenCalled();
    });

    await act(async () => {
      await result.current.disconnect();
    });
    expect(result.current.state.firmwareVersion).toBeUndefined();
    expect(result.current.state.pathHashMode).toBeUndefined();

    const staleConn = webSerialBox.current as {
      emit: (event: string | number, payload?: unknown) => void;
    } | null;
    expect(staleConn).not.toBeNull();
    staleConn?.emit(13, {
      firmware_build_date: 'STALE-FW',
      firmwareVer: 14,
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.state.firmwareVersion).toBeUndefined();
    expect(result.current.state.manufacturerModel).toBeUndefined();
    expect(result.current.state.pathHashMode).toBeUndefined();
    unmount();
  });
});
