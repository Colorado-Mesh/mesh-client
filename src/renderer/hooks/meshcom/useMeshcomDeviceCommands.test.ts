/**
 * @vitest-environment jsdom
 */
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { connectionDriver } from '../../lib/drivers/ConnectionDriver';
import type { MeshcomDeviceSettingsSnapshot } from '../../lib/meshcom/meshcomDeviceSettings';
import type { MeshComDeviceHandle } from '../../lib/protocols/MeshComProtocol';
import { useMeshcomDeviceCommands } from './useMeshcomDeviceCommands';

const sendMeshcomDeviceCommand = vi.fn((_handle: MeshComDeviceHandle, command: string) =>
  Promise.resolve({
    command: command.startsWith('--') ? command : `--${command}`,
  }),
);

const refreshMeshcomDeviceSettings = vi.fn();

vi.mock('../../lib/drivers/ConnectionDriver', () => ({
  connectionDriver: {
    getHandle: vi.fn(),
  },
}));

vi.mock('../../lib/meshcom/meshcomLinkUsable', () => ({
  isMeshcomLinkUsable: () => true,
}));

vi.mock('../../lib/meshcom/meshcomDeviceCommands', () => ({
  sendMeshcomDeviceCommand: (...args: unknown[]) =>
    sendMeshcomDeviceCommand(...(args as [MeshComDeviceHandle, string])),
  formatMeshcomDeviceCommandForLog: (command: string) => command,
}));

vi.mock('../../lib/meshcom/refreshMeshcomDeviceSettings', () => ({
  refreshMeshcomDeviceSettings: (...args: unknown[]) =>
    refreshMeshcomDeviceSettings(...(args as [MeshComDeviceHandle, string])),
}));

const IDENTITY = 'id-meshcom-device-commands';

function makeSnap(setgrc: string): MeshcomDeviceSettingsSnapshot {
  return {
    valuesByCommandId: { setgrc },
    callsign: 'N0CALL-1',
    operatorName: '',
    countryCode: '',
    complete: true,
    updatedAt: 1,
  };
}

describe('useMeshcomDeviceCommands', () => {
  const handle = {
    transport: 'serial',
    connection: { write: vi.fn(async () => {}) },
  } as unknown as MeshComDeviceHandle;

  beforeEach(() => {
    sendMeshcomDeviceCommand.mockClear();
    refreshMeshcomDeviceSettings.mockReset();
    vi.mocked(connectionDriver.getHandle).mockReset();
    vi.mocked(connectionDriver.getHandle).mockReturnValue(handle);
  });

  it('discards a settings snapshot that started before a successful --setgrc', async () => {
    let resolveStale: ((snap: MeshcomDeviceSettingsSnapshot) => void) | undefined;
    const stalePromise = new Promise<MeshcomDeviceSettingsSnapshot>((resolve) => {
      resolveStale = resolve;
    });
    refreshMeshcomDeviceSettings
      .mockImplementationOnce(() => stalePromise)
      .mockResolvedValueOnce(makeSnap('20;21'));

    const { result } = renderHook(() =>
      useMeshcomDeviceCommands({
        resolveIdentityId: () => IDENTITY,
        connectionType: 'serial',
      }),
    );

    let staleRefresh!: Promise<MeshcomDeviceSettingsSnapshot | null>;
    act(() => {
      staleRefresh = result.current.refreshSettings();
    });

    await act(async () => {
      await result.current.run('--setgrc 20;21');
    });
    expect(sendMeshcomDeviceCommand).toHaveBeenCalledWith(handle, '--setgrc 20;21');

    await act(async () => {
      resolveStale?.(makeSnap(''));
      await staleRefresh;
    });
    expect(result.current.settings).toBeNull();

    await act(async () => {
      await result.current.refreshSettings();
    });
    expect(result.current.settings?.valuesByCommandId.setgrc).toBe('20;21');
  });
});
