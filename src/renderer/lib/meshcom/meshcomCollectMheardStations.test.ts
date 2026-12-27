// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const attachTypedPacketListener = vi.hoisted(() => vi.fn());
vi.mock('../drivers/attachTypedPacketListener', () => ({
  attachTypedPacketListener,
}));

const sendMeshcomDeviceCommand = vi.hoisted(() => vi.fn());
vi.mock('./meshcomDeviceCommands', () => ({
  sendMeshcomDeviceCommand,
}));

const parseMeshcomMheardText = vi.hoisted(() => vi.fn());
vi.mock('./meshcomMheard', () => ({
  parseMeshcomMheardText,
}));

import { collectMeshcomMheardStations } from './meshcomCollectMheardStations';

const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  sendMeshcomDeviceCommand.mockResolvedValue(undefined);
  parseMeshcomMheardText.mockImplementation((text: string) => [{ callsign: text }]);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('collectMeshcomMheardStations', () => {
  it('collects console lines from serial and NET Console transports and detaches the listener', async () => {
    for (const transport of ['serial', 'netconsole'] as const) {
      const detach = vi.fn();
      attachTypedPacketListener.mockReturnValueOnce(detach);
      const promise = collectMeshcomMheardStations({ transport } as never, 'identity-1');
      await flush();
      const registered = attachTypedPacketListener.mock.calls.at(-1);
      expect(registered?.[0]).toBe('identity-1');
      expect(registered?.[1]).toBe('device_log');
      const emit = registered?.[2] as (payload: Record<string, unknown>) => void;
      emit({ source: 'other', message: 'nope' });
      emit({ source: 'meshcom-console', message: 42 });
      emit({ source: 'meshcom-console', message: 'ME A' });
      emit({ source: 'meshcom-console', message: 'ME B' });
      await vi.advanceTimersByTimeAsync(1500);
      await expect(promise).resolves.toEqual([{ callsign: 'ME A\nME B' }]);
      expect(sendMeshcomDeviceCommand).toHaveBeenLastCalledWith(expect.anything(), '--mheard');
      expect(detach).toHaveBeenCalled();
    }
  });

  it('collects BLE stations from handle.mheardInFlight and clears it even on failure', async () => {
    const handle = { transport: 'ble', mheardInFlight: null };
    sendMeshcomDeviceCommand.mockImplementationOnce(() => {
      (handle.mheardInFlight as unknown[] | null)?.push({ callsign: 'BLE1' });
      return Promise.resolve();
    });
    const promise = collectMeshcomMheardStations(handle as never, 'id');
    await vi.advanceTimersByTimeAsync(1500);
    await expect(promise).resolves.toEqual([{ callsign: 'BLE1' }]);
    expect(handle.mheardInFlight).toBeNull();

    const failing = { transport: 'ble', mheardInFlight: null as unknown };
    sendMeshcomDeviceCommand.mockRejectedValueOnce(new Error('send failed'));
    await expect(collectMeshcomMheardStations(failing as never, 'id')).rejects.toThrow(
      'send failed',
    );
    expect(failing.mheardInFlight).toBeNull();
  });

  it('rejects unsupported transports and detaches serial listeners when sending fails', async () => {
    await expect(collectMeshcomMheardStations({ transport: 'tcp' } as never, 'id')).rejects.toThrow(
      'MeshCom MHEARD requires Serial, BLE, or NET Console',
    );

    const detach = vi.fn();
    attachTypedPacketListener.mockReturnValueOnce(detach);
    sendMeshcomDeviceCommand.mockRejectedValueOnce(new Error('serial failed'));
    await expect(
      collectMeshcomMheardStations({ transport: 'serial' } as never, 'id'),
    ).rejects.toThrow('serial failed');
    expect(detach).toHaveBeenCalled();
  });
});
