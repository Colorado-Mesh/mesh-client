import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { MeshComDeviceHandle } from '../protocols/MeshComProtocol';
import {
  MESHCOM_SERIAL_INFO_COLLECT_MS,
  MESHCOM_SERIAL_POST_OPEN_SETTLE_MS,
  MESHCOM_SERIAL_WX_COLLECT_MS,
} from '../timeConstants';

const sendMeshcomDeviceCommand = vi.fn((_handle: MeshComDeviceHandle, command: string) =>
  Promise.resolve({ command }),
);
const collectMeshcomMheardStations = vi.fn(() => Promise.resolve([]));

vi.mock('./meshcomDeviceCommands', () => ({
  sendMeshcomDeviceCommand: (...args: unknown[]) =>
    sendMeshcomDeviceCommand(...(args as [MeshComDeviceHandle, string])),
}));

vi.mock('./meshcomCollectMheardStations', () => ({
  collectMeshcomMheardStations: (...args: unknown[]) =>
    collectMeshcomMheardStations(...(args as [])),
}));

type DeviceLogHandler = (payload: { source?: string; message?: string }) => void;

let deviceLogHandler: DeviceLogHandler | null = null;

vi.mock('../drivers/attachTypedPacketListener', () => ({
  attachTypedPacketListener: (_id: string, type: string, handler: DeviceLogHandler) => {
    if (type === 'device_log') deviceLogHandler = handler;
    return () => {
      deviceLogHandler = null;
    };
  },
}));

import { refreshMeshcomDeviceSettings } from './refreshMeshcomDeviceSettings';

function makeSerialHandle(): MeshComDeviceHandle {
  return {
    transport: 'serial',
    connection: { write: vi.fn() },
    deviceSettings: { complete: false },
    deviceSettingsWaiters: [],
    mheardInFlight: null,
  } as unknown as MeshComDeviceHandle;
}

describe('refreshMeshcomDeviceSettings', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    sendMeshcomDeviceCommand.mockClear();
    collectMeshcomMheardStations.mockClear();
    deviceLogHandler = null;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('rejects unsupported transports', async () => {
    const handle = {
      transport: 'udp',
      connection: { write: vi.fn() },
      deviceSettings: { complete: false, call: null },
      deviceSettingsWaiters: [],
      mheardInFlight: null,
    } as unknown as MeshComDeviceHandle;
    await expect(refreshMeshcomDeviceSettings(handle, 'meshcom:test')).rejects.toThrow(
      /Serial, BLE, or NET Console/,
    );
  });

  it('coalesces concurrent refreshes on the same handle', async () => {
    const handle = {
      transport: 'udp',
      connection: { write: vi.fn() },
      deviceSettings: { complete: false, call: null },
      deviceSettingsWaiters: [],
      mheardInFlight: null,
    } as unknown as MeshComDeviceHandle;

    const first = refreshMeshcomDeviceSettings(handle, 'meshcom:test');
    const second = refreshMeshcomDeviceSettings(handle, 'meshcom:test');
    // Same in-flight promise — second must not start a competing collection.
    expect(second).toBe(first);
    await expect(first).rejects.toThrow(/Serial, BLE, or NET Console/);
  });

  it('settles after serial open, retries empty --info once, then continues to --wx', async () => {
    const handle = makeSerialHandle();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const pending = refreshMeshcomDeviceSettings(handle, 'meshcom:test');

    // Post-open settle before first --info.
    await vi.advanceTimersByTimeAsync(MESHCOM_SERIAL_POST_OPEN_SETTLE_MS);
    expect(sendMeshcomDeviceCommand).toHaveBeenCalledTimes(1);
    expect(sendMeshcomDeviceCommand).toHaveBeenLastCalledWith(handle, '--info');

    // First collect window — no console lines → empty callsign → retry warn.
    await vi.advanceTimersByTimeAsync(MESHCOM_SERIAL_INFO_COLLECT_MS);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('mcL1545 [refreshMeshcomDeviceSettings] serial --info empty'),
    );
    expect(sendMeshcomDeviceCommand).toHaveBeenCalledTimes(2);
    expect(sendMeshcomDeviceCommand).toHaveBeenLastCalledWith(handle, '--info');

    // Second collect succeeds with Call line.
    deviceLogHandler?.({
      source: 'meshcom-console',
      message: '...Call: <N0CALL>',
    });
    await vi.advanceTimersByTimeAsync(MESHCOM_SERIAL_INFO_COLLECT_MS);

    expect(sendMeshcomDeviceCommand).toHaveBeenCalledWith(handle, '--wx');
    await vi.advanceTimersByTimeAsync(MESHCOM_SERIAL_WX_COLLECT_MS);

    const snap = await pending;
    expect(snap.callsign).toBe('N0CALL');
    expect(snap.complete).toBe(true);
    expect(sendMeshcomDeviceCommand).toHaveBeenCalledTimes(3);
    warn.mockRestore();
  });

  it('warns when serial --info stays empty after retry', async () => {
    const handle = makeSerialHandle();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const pending = refreshMeshcomDeviceSettings(handle, 'meshcom:test');
    await vi.advanceTimersByTimeAsync(MESHCOM_SERIAL_POST_OPEN_SETTLE_MS);
    await vi.advanceTimersByTimeAsync(MESHCOM_SERIAL_INFO_COLLECT_MS);
    await vi.advanceTimersByTimeAsync(MESHCOM_SERIAL_INFO_COLLECT_MS);
    await vi.advanceTimersByTimeAsync(MESHCOM_SERIAL_WX_COLLECT_MS);

    const snap = await pending;
    expect(snap.callsign).toBe('');
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('mcL1546 [refreshMeshcomDeviceSettings] serial --info still empty'),
    );
    warn.mockRestore();
  });

  it('skips post-open settle for netconsole', async () => {
    const handle = {
      ...makeSerialHandle(),
      transport: 'netconsole',
    } as unknown as MeshComDeviceHandle;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const pending = refreshMeshcomDeviceSettings(handle, 'meshcom:test');
    // No settle — first --info should fire immediately.
    await vi.advanceTimersByTimeAsync(0);
    expect(sendMeshcomDeviceCommand).toHaveBeenCalledWith(handle, '--info');

    deviceLogHandler?.({
      source: 'meshcom-console',
      message: '...Call: <N1NET>',
    });
    await vi.advanceTimersByTimeAsync(MESHCOM_SERIAL_INFO_COLLECT_MS);
    await vi.advanceTimersByTimeAsync(MESHCOM_SERIAL_WX_COLLECT_MS);

    const snap = await pending;
    expect(snap.callsign).toBe('N1NET');
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('mcL1545'));
    warn.mockRestore();
  });
});
