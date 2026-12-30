/**
 * A connect that was already replaced can still fail long afterwards (a TCP open to an unreachable
 * radio ends after 10 s). That failure must not take down the connect the user made since.
 */
import type { MeshDevice } from '@meshtastic/core';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';

import * as connection from '../lib/connection';
import { connectionDriver } from '../lib/drivers/ConnectionDriver';
import { useMeshtasticRuntime } from '../runtime/useMeshtasticRuntime';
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

  it.each([
    ['a direct connect', (app: App) => app.current.runtime.connect('ble', undefined, 'aa:aa')],
    [
      'an automatic connect',
      (app: App) => app.current.runtime.connectAutomatic('ble', undefined, undefined, 'aa:aa'),
    ],
  ])('leaves a Bluetooth loss to the connect that replaced %s', async (_name, connectFirst) => {
    const { result: app, unmount } = mount();
    await start(() => connectFirst(app));
    const unreachable = await openStarted('aa:aa');
    const second = await start(() => app.current.runtime.connect('ble', undefined, 'bb:bb'));

    await act(async () => {
      gattDisconnected('meshtastic');
      unreachable.fail(new Error('connection timeout'));
      await Promise.resolve();
    });
    (await openStarted('bb:bb')).succeed(radio());
    await waitFor(() => {
      expect(second()).not.toBe('pending');
    });

    expect(second()).toBe('connected');
    expect(app.current.runtime.state.status).toBe('configured');

    await act(async () => {
      await app.current.panelDisconnect('meshtastic');
    });
    unmount();
  });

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
