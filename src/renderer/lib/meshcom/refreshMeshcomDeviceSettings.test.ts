import { describe, expect, it, vi } from 'vitest';

import type { MeshComDeviceHandle } from '../protocols/MeshComProtocol';
import { refreshMeshcomDeviceSettings } from './refreshMeshcomDeviceSettings';

describe('refreshMeshcomDeviceSettings', () => {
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
});
