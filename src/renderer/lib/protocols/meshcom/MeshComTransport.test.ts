/**
 * @vitest-environment jsdom
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { encodeMeshcomBleCommand, MESHCOM_BLE_HELLO } from '@/renderer/lib/meshcom/meshcomBleFrame';
import { createElectronAPIMock } from '@/renderer/vitest.electronApiMock';

vi.mock('../../bleReconnectHelper', () => ({
  connectGattWithScanBusyRetry: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../connection', () => ({
  closeSerialPortIfOpen: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../serialPortClaim', () => ({
  withExclusiveSerialPortClaim: vi.fn(
    async (_protocol: string, _port: SerialPort, open: () => Promise<unknown>) => open(),
  ),
  logLoraSerialConnectedSnapshot: vi.fn(),
}));

vi.mock('../../serialPortRecovery', () => ({
  openSerialPortWithTimeout: vi.fn().mockResolvedValue(undefined),
}));

import { closeSerialPortIfOpen } from '../../connection';
import { withExclusiveSerialPortClaim } from '../../serialPortClaim';
import { openSerialPortWithTimeout } from '../../serialPortRecovery';

vi.mock('../../serialPortSignature', async (importOriginal) => {
  // eslint-disable-next-line @typescript-eslint/consistent-type-imports -- vi.importOriginal needs typeof import()
  const actual = await importOriginal<typeof import('../../serialPortSignature')>();
  return {
    ...actual,
    persistSerialPortIdentity: vi.fn(),
  };
});

vi.mock('../../meshtastic/meshtasticTransportLossDetection', () => ({
  createSerializedWritableStream: (inner: WritableStream<Uint8Array>) => inner,
}));

import { connectGattWithScanBusyRetry } from '../../bleReconnectHelper';
import {
  createMeshComConnection,
  isMeshcomSerialNeedsReselectError,
  MESHCOM_SERIAL_NEEDS_RESELECT,
  transportParamsToMeshCom,
} from './MeshComTransport';

const connectGattWithScanBusyRetryMock = vi.mocked(connectGattWithScanBusyRetry);
const openMock = vi.mocked(openSerialPortWithTimeout);
const closeMock = vi.mocked(closeSerialPortIfOpen);

/** Keep read() pending so the serial read loop does not tear the port down mid-assert. */
function mockSerialPort(opts?: {
  portId?: string;
  usbVendorId?: number;
  usbProductId?: number;
  setSignals?: SerialPort['setSignals'];
}): SerialPort {
  return {
    readable: {
      getReader: () => ({
        read: vi.fn(() => new Promise<ReadableStreamReadResult<Uint8Array>>(() => {})),
        cancel: vi.fn().mockResolvedValue(undefined),
        releaseLock: vi.fn(),
      }),
    },
    writable: new WritableStream<Uint8Array>(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    getInfo: () => ({
      usbVendorId: opts?.usbVendorId,
      usbProductId: opts?.usbProductId,
    }),
    portId: opts?.portId,
    open: vi.fn(),
    close: vi.fn(),
    forget: vi.fn(),
    setSignals: opts?.setSignals ?? vi.fn().mockResolvedValue(undefined),
  } as unknown as SerialPort;
}

describe('MeshComTransport', () => {
  beforeEach(() => {
    window.electronAPI = createElectronAPIMock();
    connectGattWithScanBusyRetryMock.mockClear();
    connectGattWithScanBusyRetryMock.mockResolvedValue(undefined);
  });

  it('transportParamsToMeshCom maps serial, ble, http→tcp, and netconsole with auth', () => {
    expect(transportParamsToMeshCom({ type: 'serial', portSignature: 'port-1' })).toEqual({
      transport: 'serial',
      portSignature: 'port-1',
    });
    expect(
      transportParamsToMeshCom({
        type: 'serial',
        portSignature: 'port-1',
        allowPortPicker: false,
      }),
    ).toEqual({
      transport: 'serial',
      portSignature: 'port-1',
      allowPortPicker: false,
    });
    expect(
      transportParamsToMeshCom({ type: 'serial', portSignature: 'port-1', reopen: true }),
    ).toEqual({ transport: 'serial', portSignature: 'port-1', reopen: true });
    expect(transportParamsToMeshCom({ type: 'ble', peripheralId: 'aa:bb' })).toEqual({
      transport: 'ble',
      peripheralId: 'aa:bb',
    });
    expect(
      transportParamsToMeshCom({ type: 'http', host: '10.0.0.1' }, { authPassword: 'secret' }),
    ).toEqual({
      transport: 'tcp',
      host: '10.0.0.1',
      authPassword: 'secret',
    });
    expect(
      transportParamsToMeshCom(
        { type: 'netconsole', host: '10.0.0.2:2323' },
        { authPassword: 'pw' },
      ),
    ).toEqual({
      transport: 'netconsole',
      host: '10.0.0.2:2323',
      authPassword: 'pw',
    });
  });

  it('BLE connectGatt meshcom session, sends HELLO, and forwards fromRadio', async () => {
    const gattToRadio = vi.mocked(window.electronAPI.gattToRadio);
    gattToRadio.mockClear();

    let fromRadioCb: ((payload: { sessionId: string; bytes: Uint8Array }) => void) | undefined;
    vi.mocked(window.electronAPI.onGattFromRadio).mockImplementation((cb) => {
      fromRadioCb = cb as typeof fromRadioCb;
      return () => {};
    });
    vi.mocked(window.electronAPI.onGattDisconnected).mockReturnValue(() => {});

    const conn = await createMeshComConnection({
      transport: 'ble',
      peripheralId: 'meshcom-periph',
    });

    expect(connectGattWithScanBusyRetryMock).toHaveBeenCalledWith('meshcom', 'meshcom-periph');
    expect(gattToRadio).toHaveBeenCalledWith('meshcom', MESHCOM_BLE_HELLO);

    const onData = vi.fn();
    conn.onData = onData;
    const inbound = new Uint8Array([0x40, 0x68, 0x69]);
    fromRadioCb?.({ sessionId: 'meshcom', bytes: inbound });
    expect(onData).toHaveBeenCalledWith(inbound);

    await conn.write(new Uint8Array([0xa0, 1]));
    expect(gattToRadio).toHaveBeenCalledWith('meshcom', new Uint8Array([0xa0, 1]));

    const cmd = encodeMeshcomBleCommand('--info');
    await conn.write(new TextEncoder().encode('--info\r\n'));
    expect(gattToRadio).toHaveBeenCalledWith('meshcom', cmd);

    await conn.close();
    expect(window.electronAPI.disconnectGatt).toHaveBeenCalledWith('meshcom');
  });

  it('buffers fromRadio until Protocol.subscribe attaches onData', async () => {
    let fromRadioCb: ((payload: { sessionId: string; bytes: Uint8Array }) => void) | undefined;
    vi.mocked(window.electronAPI.onGattFromRadio).mockImplementation((cb) => {
      fromRadioCb = cb as typeof fromRadioCb;
      return () => {};
    });
    vi.mocked(window.electronAPI.onGattDisconnected).mockReturnValue(() => {});

    const conn = await createMeshComConnection({
      transport: 'ble',
      peripheralId: 'meshcom-periph',
    });

    const early = new TextEncoder().encode('D{"TYP":"I","CALL":"NV0N-20"}');
    fromRadioCb?.({ sessionId: 'meshcom', bytes: early });

    const onData = vi.fn();
    conn.onData = onData;
    expect(onData).toHaveBeenCalledTimes(1);
    const flushed = onData.mock.calls[0]?.[0] as Uint8Array;
    expect(Array.from(flushed)).toEqual(Array.from(early));
  });

  it('BLE requires peripheralId', async () => {
    await expect(createMeshComConnection({ transport: 'ble' })).rejects.toThrow(
      /peripheral ID required/i,
    );
  });

  it('serial opens Web Serial at 115200 and pipes readable chunks', async () => {
    openMock.mockClear();
    closeMock.mockClear();
    vi.mocked(withExclusiveSerialPortClaim).mockClear();

    let releaseResolve: (() => void) | undefined;
    const releasePending = new Promise<void>((resolve) => {
      releaseResolve = resolve;
    });
    vi.mocked(withExclusiveSerialPortClaim).mockImplementationOnce(
      async (_protocol, _port, open) => {
        await releasePending;
        return open();
      },
    );

    const written: Uint8Array[] = [];
    let readResolve: ((result: ReadableStreamReadResult<Uint8Array>) => void) | undefined;
    const reader = {
      read: vi.fn(
        () =>
          new Promise<ReadableStreamReadResult<Uint8Array>>((resolve) => {
            readResolve = resolve;
          }),
      ),
      cancel: vi.fn().mockResolvedValue(undefined),
      releaseLock: vi.fn(),
    };
    const writable = new WritableStream<Uint8Array>({
      write(chunk) {
        written.push(chunk);
      },
    });
    const port = {
      readable: {
        getReader: () => reader,
      },
      writable,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      getInfo: () => ({}),
      open: vi.fn(),
      close: vi.fn(),
      forget: vi.fn(),
      setSignals: vi.fn().mockResolvedValue(undefined),
    } as unknown as SerialPort;

    Object.defineProperty(navigator, 'serial', {
      configurable: true,
      value: {
        requestPort: vi.fn().mockResolvedValue(port),
        getPorts: vi.fn().mockResolvedValue([]),
      },
    });

    const connectPromise = createMeshComConnection({ transport: 'serial' });
    await vi.waitFor(() => {
      expect(withExclusiveSerialPortClaim).toHaveBeenCalledWith(
        'meshcom',
        port,
        expect.any(Function),
        { reopen: false },
      );
    });
    expect(closeMock).not.toHaveBeenCalled();
    expect(openMock).not.toHaveBeenCalled();
    releaseResolve?.();
    const conn = await connectPromise;
    expect(closeMock).toHaveBeenCalledWith(port);
    expect(openMock).toHaveBeenCalledWith(port, 115200, 'MeshCom serial open');
    expect(conn.getSerialPort?.()).toBe(port);

    const onData = vi.fn();
    conn.onData = onData;
    const chunk = new Uint8Array([0x41, 0x42]);
    readResolve?.({ value: chunk, done: false });
    await vi.waitFor(() => {
      expect(onData).toHaveBeenCalledWith(chunk);
    });

    await conn.write(new Uint8Array([1, 2, 3]));
    expect(written).toEqual([new Uint8Array([1, 2, 3])]);

    readResolve?.({ value: undefined, done: true });
    await conn.close();
  });

  it('serial empty granted list falls back to requestPort when a saved identity exists', async () => {
    openMock.mockClear();

    const port = mockSerialPort({ portId: 'chosen' });
    const requestPort = vi.fn().mockResolvedValue(port);
    const getPorts = vi.fn().mockResolvedValue([]);
    Object.defineProperty(navigator, 'serial', {
      configurable: true,
      value: { requestPort, getPorts },
    });

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const conn = await createMeshComConnection({
      transport: 'serial',
      portSignature: 'saved-but-ungranted',
    });

    expect(getPorts).toHaveBeenCalled();
    expect(requestPort).toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('mcL1503 [MeshComTransport] no granted serial ports'),
    );
    expect(openMock).toHaveBeenCalledWith(port, 115200, 'MeshCom serial open');
    // CP210x DTR/RTS hygiene lives in openSerialPortWithTimeout (mocked here).
    expect(conn.getSerialPort?.()).toBe(port);
    await conn.close();
    warn.mockRestore();
  });

  it('serial no-match falls back to requestPort', async () => {
    openMock.mockClear();

    const other = mockSerialPort({ portId: 'other-device' });
    const port = mockSerialPort({ portId: 'chosen' });
    const requestPort = vi.fn().mockResolvedValue(port);
    const getPorts = vi.fn().mockResolvedValue([other]);
    Object.defineProperty(navigator, 'serial', {
      configurable: true,
      value: { requestPort, getPorts },
    });

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const conn = await createMeshComConnection({
      transport: 'serial',
      portSignature: 'stale-flasher-port',
    });

    expect(getPorts).toHaveBeenCalled();
    expect(requestPort).toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('mcL1502 [MeshComTransport] no matching serial port'),
    );
    expect(openMock).toHaveBeenCalledWith(port, 115200, 'MeshCom serial open');
    expect(conn.getSerialPort?.()).toBe(port);
    await conn.close();
    warn.mockRestore();
  });

  it('serial auto path with no matching port does not call requestPort', async () => {
    openMock.mockClear();

    const other = mockSerialPort({ portId: 'other-device' });
    const requestPort = vi.fn();
    const getPorts = vi.fn().mockResolvedValue([other]);
    Object.defineProperty(navigator, 'serial', {
      configurable: true,
      value: { requestPort, getPorts },
    });

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(
      createMeshComConnection({
        transport: 'serial',
        portSignature: 'stale-flasher-port',
        allowPortPicker: false,
      }),
    ).rejects.toThrow(MESHCOM_SERIAL_NEEDS_RESELECT);
    expect(requestPort).not.toHaveBeenCalled();
    expect(openMock).not.toHaveBeenCalled();
    expect(isMeshcomSerialNeedsReselectError(new Error(MESHCOM_SERIAL_NEEDS_RESELECT))).toBe(true);
    warn.mockRestore();
  });

  it('serial auto path with empty granted list does not call requestPort', async () => {
    openMock.mockClear();

    const requestPort = vi.fn();
    const getPorts = vi.fn().mockResolvedValue([]);
    Object.defineProperty(navigator, 'serial', {
      configurable: true,
      value: { requestPort, getPorts },
    });

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(
      createMeshComConnection({
        transport: 'serial',
        portSignature: 'saved-but-ungranted',
        allowPortPicker: false,
      }),
    ).rejects.toThrow(MESHCOM_SERIAL_NEEDS_RESELECT);
    expect(requestPort).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('a reconnect claims its port as one, so that it can be refused', async () => {
    const port = mockSerialPort({ portId: 'meshcom-acm0', usbVendorId: 0x303a });
    Object.defineProperty(navigator, 'serial', {
      configurable: true,
      value: { requestPort: vi.fn(), getPorts: vi.fn().mockResolvedValue([port]) },
    });
    const params = { transport: 'serial', portSignature: 'meshcom-acm0' } as const;
    const claim = vi.mocked(withExclusiveSerialPortClaim);

    await (await createMeshComConnection({ ...params, reopen: true })).close();
    expect(claim).toHaveBeenLastCalledWith('meshcom', port, expect.anything(), { reopen: true });
    await (await createMeshComConnection(params)).close();
    expect(claim).toHaveBeenLastCalledWith('meshcom', port, expect.anything(), { reopen: false });
  });

  it('serial matches MeshCom portId and ignores another granted device', async () => {
    openMock.mockClear();

    const meshcomPort = mockSerialPort({
      portId: 'meshcom-acm0',
      usbVendorId: 0x303a,
      usbProductId: 0x1001,
    });
    const otherProtocolPort = mockSerialPort({
      portId: 'flasher-port',
      usbVendorId: 4292,
      usbProductId: 60000,
    });
    const requestPort = vi.fn();
    const getPorts = vi.fn().mockResolvedValue([otherProtocolPort, meshcomPort]);
    Object.defineProperty(navigator, 'serial', {
      configurable: true,
      value: { requestPort, getPorts },
    });

    const conn = await createMeshComConnection({
      transport: 'serial',
      portSignature: 'meshcom-acm0',
    });

    expect(requestPort).not.toHaveBeenCalled();
    expect(openMock).toHaveBeenCalledWith(meshcomPort, 115200, 'MeshCom serial open');
    expect(conn.getSerialPort?.()).toBe(meshcomPort);
    await conn.close();
  });

  it('TCP disconnect during auth rejects and disconnects without completing later', async () => {
    let onDataCb: ((bytes: Uint8Array) => void) | undefined;
    let onDiscCb: (() => void) | undefined;
    const offData = vi.fn();
    const offDisc = vi.fn();
    vi.mocked(window.electronAPI.meshcom.tcp.onData).mockImplementation((cb) => {
      onDataCb = cb;
      return offData;
    });
    vi.mocked(window.electronAPI.meshcom.tcp.onDisconnected).mockImplementation((cb) => {
      onDiscCb = cb;
      return offDisc;
    });
    const write = vi.mocked(window.electronAPI.meshcom.tcp.write);
    write.mockClear();
    const disconnect = vi.mocked(window.electronAPI.meshcom.tcp.disconnect);
    disconnect.mockClear();

    const connectPromise = createMeshComConnection({
      transport: 'tcp',
      host: '10.0.0.5:8001',
      authPassword: 'secret',
    });
    await vi.waitFor(() => {
      expect(window.electronAPI.meshcom.tcp.connect).toHaveBeenCalled();
      expect(onDataCb).toBeTypeOf('function');
    });
    // Enter HMAC wait so authGate is latched before disconnect.
    onDataCb?.(new TextEncoder().encode('NONCE: 3e62d1be9d352ffcbd2edcc5cfa07b36\n'));
    await vi.waitFor(() => {
      expect(write).toHaveBeenCalled();
    });
    onDiscCb?.();
    await expect(connectPromise).rejects.toThrow(/auth/i);
    expect(disconnect).toHaveBeenCalled();
    expect(offData).toHaveBeenCalled();
    expect(offDisc).toHaveBeenCalled();

    // Late OK after disconnect must not revive the attempt.
    onDataCb?.(new TextEncoder().encode('OK\n'));
  });

  it.each(['tcp', 'netconsole'] as const)(
    'closes the shared TCP socket only from the connection that opened it last: %s',
    async (transport) => {
      const { tcp } = window.electronAPI.meshcom;
      // The radio lets everyone in as soon as someone listens.
      vi.mocked(tcp.onData).mockImplementation((cb) => {
        setTimeout(() => {
          cb(new TextEncoder().encode('OK\n'));
        }, 1);
        return () => {};
      });
      vi.mocked(tcp.onDisconnected).mockReturnValue(() => {});
      const disconnect = vi.mocked(tcp.disconnect);
      const older = await createMeshComConnection({ transport: 'tcp', host: '10.0.0.5:8001' });
      const newer = await createMeshComConnection({ transport, host: '10.0.0.6' });
      disconnect.mockClear();

      await older.close();
      expect(disconnect).not.toHaveBeenCalled();

      await newer.close();
      expect(disconnect).toHaveBeenCalledTimes(1);
    },
  );

  it('drops TCP listeners and queued bytes without disconnecting the shared socket', async () => {
    let onDataCb: ((bytes: Uint8Array) => void) | undefined;
    const offData = vi.fn();
    const offDisc = vi.fn();
    vi.mocked(window.electronAPI.meshcom.tcp.onData).mockImplementation((cb) => {
      onDataCb = cb;
      return offData;
    });
    vi.mocked(window.electronAPI.meshcom.tcp.onDisconnected).mockImplementation(() => offDisc);
    const disconnect = vi.mocked(window.electronAPI.meshcom.tcp.disconnect);
    disconnect.mockClear();

    const connectPromise = createMeshComConnection({
      transport: 'tcp',
      host: '10.0.0.5:8001',
    });
    await vi.waitFor(() => {
      expect(onDataCb).toBeTypeOf('function');
    });
    onDataCb?.(new TextEncoder().encode('OK\nLEFT\n'));
    const conn = await connectPromise;
    conn.releaseLocal?.();
    expect(offData).toHaveBeenCalled();
    expect(offDisc).toHaveBeenCalled();
    expect(disconnect).not.toHaveBeenCalled();
    const onData = vi.fn();
    conn.onData = onData;
    expect(onData).not.toHaveBeenCalled();
    await conn.close();
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it('queues post-auth leftover until onData is installed', async () => {
    let onDataCb: ((bytes: Uint8Array) => void) | undefined;
    vi.mocked(window.electronAPI.meshcom.tcp.onData).mockImplementation((cb) => {
      onDataCb = cb;
      return () => {};
    });
    vi.mocked(window.electronAPI.meshcom.tcp.onDisconnected).mockReturnValue(() => {});

    const connectPromise = createMeshComConnection({
      transport: 'tcp',
      host: '10.0.0.5:8001',
    });
    await vi.waitFor(() => {
      expect(onDataCb).toBeTypeOf('function');
    });
    onDataCb?.(new TextEncoder().encode('OK\n{"type":"msg"}\n'));
    const conn = await connectPromise;

    const onData = vi.fn();
    conn.onData = onData;
    expect(onData).toHaveBeenCalledTimes(1);
    expect(new TextDecoder().decode(onData.mock.calls[0]?.[0] as Uint8Array)).toBe(
      '{"type":"msg"}\n',
    );
    await conn.close();
  });

  it('NET Console setinfo failure disconnects and does not return the connection', async () => {
    let onDataCb: ((bytes: Uint8Array) => void) | undefined;
    vi.mocked(window.electronAPI.meshcom.tcp.onData).mockImplementation((cb) => {
      onDataCb = cb;
      return () => {};
    });
    vi.mocked(window.electronAPI.meshcom.tcp.onDisconnected).mockReturnValue(() => {});
    const write = vi.mocked(window.electronAPI.meshcom.tcp.write);
    write.mockRejectedValueOnce(new Error('write failed'));
    const disconnect = vi.mocked(window.electronAPI.meshcom.tcp.disconnect);
    disconnect.mockClear();

    const connectPromise = createMeshComConnection({
      transport: 'netconsole',
      host: '10.0.0.9:2323',
    });
    await vi.waitFor(() => {
      expect(onDataCb).toBeTypeOf('function');
    });
    onDataCb?.(new TextEncoder().encode('OK\n'));
    await expect(connectPromise).rejects.toThrow(/write failed/);
    expect(disconnect).toHaveBeenCalled();
  });

  it('serial does not bind another granted device when MeshCom portId is missing', async () => {
    openMock.mockClear();

    const otherProtocolPort = mockSerialPort({
      portId: 'flasher-port',
      usbVendorId: 4292,
      usbProductId: 60000,
    });
    const chosen = mockSerialPort({ portId: 'user-picked' });
    const requestPort = vi.fn().mockResolvedValue(chosen);
    const getPorts = vi.fn().mockResolvedValue([otherProtocolPort]);
    Object.defineProperty(navigator, 'serial', {
      configurable: true,
      value: { requestPort, getPorts },
    });

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const conn = await createMeshComConnection({
      transport: 'serial',
      portSignature: 'meshcom-missing-id',
    });

    expect(requestPort).toHaveBeenCalled();
    expect(openMock).toHaveBeenCalledWith(chosen, 115200, 'MeshCom serial open');
    expect(conn.getSerialPort?.()).toBe(chosen);
    await conn.close();
    warn.mockRestore();
  });

  it('LORA-18: rejects BLE connect when peripheral disconnects during HELLO handshake', async () => {
    let onDiscCb: Parameters<typeof window.electronAPI.onGattDisconnected>[0] | undefined;
    vi.mocked(window.electronAPI.onGattDisconnected).mockImplementation((cb) => {
      onDiscCb = cb;
      return () => {};
    });
    vi.mocked(window.electronAPI.onGattFromRadio).mockReturnValue(() => {});
    const disconnectGatt = vi.mocked(window.electronAPI.disconnectGatt);
    disconnectGatt.mockClear();

    let resolveHello!: () => void;
    vi.mocked(window.electronAPI.gattToRadio).mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveHello = resolve;
        }),
    );

    const connectPromise = createMeshComConnection({
      transport: 'ble',
      peripheralId: 'aa:bb:cc:dd:ee:ff',
    });
    await vi.waitFor(() => {
      expect(window.electronAPI.gattToRadio).toHaveBeenCalledWith('meshcom', MESHCOM_BLE_HELLO);
    });

    // Peripheral drops before HELLO resolves.
    onDiscCb?.('meshcom');
    await expect(connectPromise).rejects.toThrow(/disconnected during connect/i);
    expect(disconnectGatt).toHaveBeenCalledWith('meshcom');
    // Late HELLO settlement must not throw or revive anything.
    resolveHello();
  });

  it('buffers UDP datagrams until Protocol.subscribe attaches onData', async () => {
    let onDataCb: ((bytes: Uint8Array) => void) | undefined;
    vi.mocked(window.electronAPI.meshcom.udp.onData).mockImplementation((cb) => {
      onDataCb = cb;
      return () => {};
    });
    vi.mocked(window.electronAPI.meshcom.udp.onDisconnected).mockReturnValue(() => {});

    const conn = await createMeshComConnection({ transport: 'udp', host: '10.0.0.1' });
    const early = new TextEncoder().encode('{"type":"msg"}');
    onDataCb?.(early);

    const onData = vi.fn();
    conn.onData = onData;
    expect(onData).toHaveBeenCalledTimes(1);
    expect(Array.from(onData.mock.calls[0]?.[0] as Uint8Array)).toEqual(Array.from(early));
    await conn.close();
  });

  it('buffers serial chunks until Protocol.subscribe attaches onData', async () => {
    let readResolve: ((result: ReadableStreamReadResult<Uint8Array>) => void) | undefined;
    const reader = {
      read: vi.fn(
        () =>
          new Promise<ReadableStreamReadResult<Uint8Array>>((resolve) => {
            readResolve = resolve;
          }),
      ),
      cancel: vi.fn().mockResolvedValue(undefined),
      releaseLock: vi.fn(),
    };
    const port = {
      readable: { getReader: () => reader },
      writable: new WritableStream<Uint8Array>(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      getInfo: () => ({}),
      open: vi.fn(),
      close: vi.fn(),
      forget: vi.fn(),
      setSignals: vi.fn().mockResolvedValue(undefined),
    } as unknown as SerialPort;
    Object.defineProperty(navigator, 'serial', {
      configurable: true,
      value: {
        requestPort: vi.fn().mockResolvedValue(port),
        getPorts: vi.fn().mockResolvedValue([]),
      },
    });

    const conn = await createMeshComConnection({ transport: 'serial' });
    const early = new Uint8Array([0x41, 0x42]);
    readResolve?.({ value: early, done: false });
    await vi.waitFor(() => {
      expect(reader.read).toHaveBeenCalledTimes(1);
    });
    await Promise.resolve();

    const onData = vi.fn();
    conn.onData = onData;
    expect(onData).toHaveBeenCalledTimes(1);
    expect(onData.mock.calls[0]?.[0]).toEqual(early);
    readResolve?.({ value: undefined, done: true });
    await conn.close();
  });

  it('unsubscribes UDP IPC listeners when udp.connect rejects', async () => {
    const offData = vi.fn();
    const offDisc = vi.fn();
    vi.mocked(window.electronAPI.meshcom.udp.onData).mockReturnValue(offData);
    vi.mocked(window.electronAPI.meshcom.udp.onDisconnected).mockReturnValue(offDisc);
    vi.mocked(window.electronAPI.meshcom.udp.connect).mockRejectedValueOnce(
      new Error('EADDRINUSE'),
    );

    await expect(createMeshComConnection({ transport: 'udp', host: '10.0.0.1' })).rejects.toThrow(
      'EADDRINUSE',
    );
    expect(offData).toHaveBeenCalledTimes(1);
    expect(offDisc).toHaveBeenCalledTimes(1);
  });

  it('BLE releaseLocal drops listeners and queued frames without calling disconnectGatt', async () => {
    let onDataCb: Parameters<typeof window.electronAPI.onGattFromRadio>[0] | undefined;
    const offData = vi.fn();
    const offDisc = vi.fn();
    vi.mocked(window.electronAPI.onGattFromRadio).mockImplementation((cb) => {
      onDataCb = cb;
      return offData;
    });
    vi.mocked(window.electronAPI.onGattDisconnected).mockReturnValue(offDisc);
    vi.mocked(window.electronAPI.gattToRadio).mockResolvedValue(undefined);
    const disconnectGatt = vi.mocked(window.electronAPI.disconnectGatt);

    const conn = await createMeshComConnection({
      transport: 'ble',
      peripheralId: '11:22:33:44:55:66',
    });
    disconnectGatt.mockClear();
    onDataCb?.({ sessionId: 'meshcom', bytes: new Uint8Array([1, 2, 3]) });

    conn.releaseLocal?.();
    expect(offData).toHaveBeenCalledTimes(1);
    expect(offDisc).toHaveBeenCalledTimes(1);
    expect(disconnectGatt).not.toHaveBeenCalled();

    const onData = vi.fn();
    conn.onData = onData;
    expect(onData).not.toHaveBeenCalled();
  });
});
