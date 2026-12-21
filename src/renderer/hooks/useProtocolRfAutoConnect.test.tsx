// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { DeviceState } from '@/renderer/lib/types';

const mocks = vi.hoisted(() => ({
  loadLastConnection: vi.fn(),
  loadLastBleDeviceId: vi.fn(),
  saveLastConnection: vi.fn(),
  clearLastConnection: vi.fn(),
  clearStoredBleSelection: vi.fn(),
  notifyBleSelectionCleared: vi.fn(),
  reconnectBleWithScan: vi.fn(),
  awaitReticulumBleCoexistenceClear: vi.fn(),
  dualNobleBleBothRadiosConfigured: vi.fn(),
  getNobleBleDualRadioPrimaryProtocol: vi.fn(),
  isNobleBleDualRadioSecondary: vi.fn(),
  isRendererGattBlePlatform: vi.fn(),
  meshcoreTargetsSharedMeshtasticBlePeripheral: vi.fn(),
  notifyNobleBlePrimaryAutoConnectSettled: vi.fn(),
  awaitNobleBlePrimaryAutoConnectSettled: vi.fn(),
  tryGetMeshtasticSession: vi.fn(),
  tryGetMeshcoreSession: vi.fn(),
  tryGetMeshcomSession: vi.fn(),
  awaitNobleBleProtocolSettle: vi.fn(),
}));

vi.mock('@/renderer/lib/lastConnectionStorage', async () => {
  const actual = await vi.importActual('@/renderer/lib/lastConnectionStorage');
  return {
    ...(actual as Record<string, unknown>),
    clearStoredBleSelection: mocks.clearStoredBleSelection,
    notifyBleSelectionCleared: mocks.notifyBleSelectionCleared,
    loadLastConnection: mocks.loadLastConnection,
    loadLastBleDeviceId: mocks.loadLastBleDeviceId,
    saveLastConnection: mocks.saveLastConnection,
    clearLastConnection: mocks.clearLastConnection,
  };
});

vi.mock('@/renderer/lib/bleReconnectHelper', () => ({
  reconnectBleWithScan: mocks.reconnectBleWithScan,
}));

vi.mock('@/renderer/lib/reticulum/reticulumStartupAutostartGate', () => ({
  awaitReticulumBleCoexistenceClear: mocks.awaitReticulumBleCoexistenceClear,
}));

vi.mock('@/renderer/lib/meshcoreDualNobleBleInit', () => ({
  awaitNobleBlePrimaryAutoConnectSettled: mocks.awaitNobleBlePrimaryAutoConnectSettled,
  awaitNobleBleProtocolSettle: mocks.awaitNobleBleProtocolSettle,
  dualNobleBleBothRadiosConfigured: mocks.dualNobleBleBothRadiosConfigured,
  getNobleBleDualRadioPrimaryProtocol: mocks.getNobleBleDualRadioPrimaryProtocol,
  isNobleBleDualRadioSecondary: mocks.isNobleBleDualRadioSecondary,
  isRendererGattBlePlatform: mocks.isRendererGattBlePlatform,
  meshcoreTargetsSharedMeshtasticBlePeripheral: mocks.meshcoreTargetsSharedMeshtasticBlePeripheral,
  notifyNobleBlePrimaryAutoConnectSettled: mocks.notifyNobleBlePrimaryAutoConnectSettled,
}));

vi.mock('@/renderer/lib/sessions/meshtasticSession', () => ({
  tryGetMeshtasticSession: mocks.tryGetMeshtasticSession,
}));

vi.mock('@/renderer/lib/sessions/meshcoreSession', () => ({
  tryGetMeshcoreSession: mocks.tryGetMeshcoreSession,
}));

vi.mock('@/renderer/lib/sessions/meshcomSession', () => ({
  tryGetMeshcomSession: mocks.tryGetMeshcomSession,
}));

import { mockConsoleWarn } from '@/renderer/lib/vitestConsoleMock';

import { useProtocolRfAutoConnect } from './useProtocolRfAutoConnect';

const disconnected: DeviceState = {
  status: 'disconnected',
  myNodeNum: 0,
  connectionType: null,
};

describe('useProtocolRfAutoConnect cold-start skip paths', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.loadLastConnection.mockReturnValue(null);
    mocks.loadLastBleDeviceId.mockReturnValue(null);
    mocks.clearStoredBleSelection.mockReset();
    mocks.notifyBleSelectionCleared.mockReset();
    mocks.reconnectBleWithScan.mockImplementation(async (_p, _id, attempt) => {
      await attempt();
    });
    mocks.awaitReticulumBleCoexistenceClear.mockResolvedValue(undefined);
    mocks.dualNobleBleBothRadiosConfigured.mockReturnValue(false);
    mocks.getNobleBleDualRadioPrimaryProtocol.mockReturnValue(null);
    mocks.isNobleBleDualRadioSecondary.mockReturnValue(false);
    mocks.isRendererGattBlePlatform.mockReturnValue(true);
    mocks.meshcoreTargetsSharedMeshtasticBlePeripheral.mockReturnValue(false);
    mocks.tryGetMeshtasticSession.mockReturnValue({ connectAutomatic: vi.fn() });
    mocks.tryGetMeshcoreSession.mockReturnValue({ connectAutomatic: vi.fn() });
    mocks.tryGetMeshcomSession.mockReturnValue({ connectAutomatic: vi.fn() });
    mocks.awaitNobleBleProtocolSettle.mockResolvedValue(undefined);
    mocks.awaitNobleBlePrimaryAutoConnectSettled.mockResolvedValue(undefined);
    vi.spyOn(window.electronAPI, 'getPlatform').mockReturnValue('darwin');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('skips meshtastic when no remembered connection and does not wait on Reticulum gate', async () => {
    const connectAutomatic = vi.fn();

    renderHook(() => {
      useProtocolRfAutoConnect({
        protocol: 'meshtastic',
        state: disconnected,
        connectAutomatic,
      });
    });

    await waitFor(() => {
      expect(mocks.loadLastConnection).toHaveBeenCalledWith('meshtastic');
    });
    expect(connectAutomatic).not.toHaveBeenCalled();
    expect(mocks.awaitReticulumBleCoexistenceClear).not.toHaveBeenCalled();
  });

  it('skips meshcore when no remembered connection', async () => {
    const connectAutomatic = vi.fn();

    renderHook(() => {
      useProtocolRfAutoConnect({
        protocol: 'meshcore',
        state: disconnected,
        connectAutomatic,
      });
    });

    await waitFor(() => {
      expect(mocks.loadLastConnection).toHaveBeenCalledWith('meshcore');
    });
    expect(connectAutomatic).not.toHaveBeenCalled();
    expect(mocks.awaitReticulumBleCoexistenceClear).not.toHaveBeenCalled();
  });

  it('skips meshcore BLE when it shares the Meshtastic peripheral', async () => {
    mocks.loadLastConnection.mockImplementation((protocol: string) => {
      if (protocol === 'meshcore') {
        return { type: 'ble' as const, bleDeviceId: 'shared-peripheral' };
      }
      return null;
    });
    mocks.meshcoreTargetsSharedMeshtasticBlePeripheral.mockReturnValue(true);
    const connectAutomatic = vi.fn();

    renderHook(() => {
      useProtocolRfAutoConnect({
        protocol: 'meshcore',
        state: disconnected,
        connectAutomatic,
      });
    });

    await waitFor(() => {
      expect(mocks.meshcoreTargetsSharedMeshtasticBlePeripheral).toHaveBeenCalledWith(
        'shared-peripheral',
      );
    });
    expect(connectAutomatic).not.toHaveBeenCalled();
    expect(mocks.awaitReticulumBleCoexistenceClear).not.toHaveBeenCalled();
    expect(mocks.notifyNobleBlePrimaryAutoConnectSettled).not.toHaveBeenCalled();
  });

  it('never connects a disabled protocol and releases a waiting dual-radio secondary', async () => {
    mocks.loadLastConnection.mockReturnValue({ type: 'ble', bleDeviceId: 'radio-ble' });
    mocks.dualNobleBleBothRadiosConfigured.mockReturnValue(true);
    mocks.getNobleBleDualRadioPrimaryProtocol.mockReturnValue('meshtastic');
    const connectAutomatic = vi.fn().mockResolvedValue(undefined);

    renderHook(() => {
      useProtocolRfAutoConnect({
        protocol: 'meshtastic',
        state: disconnected,
        connectAutomatic,
        enabled: false,
      });
    });

    await waitFor(() => {
      expect(mocks.notifyNobleBlePrimaryAutoConnectSettled).toHaveBeenCalled();
    });
    expect(mocks.loadLastConnection).not.toHaveBeenCalled();
    expect(connectAutomatic).not.toHaveBeenCalled();
  });

  it('does not defer secondary when only one Noble BLE radio is configured', async () => {
    mocks.loadLastConnection.mockReturnValue({ type: 'ble', bleDeviceId: 'meshtastic-only' });
    mocks.dualNobleBleBothRadiosConfigured.mockReturnValue(false);
    mocks.isNobleBleDualRadioSecondary.mockReturnValue(false);
    const connectAutomatic = vi.fn().mockResolvedValue(undefined);

    renderHook(() => {
      useProtocolRfAutoConnect({
        protocol: 'meshtastic',
        state: disconnected,
        connectAutomatic,
      });
    });

    await waitFor(() => {
      expect(mocks.awaitReticulumBleCoexistenceClear).toHaveBeenCalled();
    });
    expect(mocks.awaitNobleBleProtocolSettle).not.toHaveBeenCalled();
    expect(connectAutomatic).toHaveBeenCalledWith('ble', undefined, undefined, 'meshtastic-only');
  });

  it('waits on Reticulum gate only when attempting Noble BLE connect', async () => {
    mocks.loadLastConnection.mockReturnValue({ type: 'ble', bleDeviceId: 'radio-ble' });
    const connectAutomatic = vi.fn().mockResolvedValue(undefined);

    renderHook(() => {
      useProtocolRfAutoConnect({
        protocol: 'meshtastic',
        state: disconnected,
        connectAutomatic,
      });
    });

    await waitFor(() => {
      expect(connectAutomatic).toHaveBeenCalled();
    });
    expect(mocks.awaitReticulumBleCoexistenceClear).toHaveBeenCalledTimes(1);
  });

  it('aborts deferred MeshCore BLE auto-connect when manual connect cancels the gate', async () => {
    const { cancelProtocolRfAutoConnect } =
      await import('@/renderer/lib/protocolRfAutoConnectGate');
    mocks.loadLastConnection.mockReturnValue({ type: 'ble', bleDeviceId: 'meshcore-ble' });
    mocks.dualNobleBleBothRadiosConfigured.mockReturnValue(true);
    mocks.isNobleBleDualRadioSecondary.mockReturnValue(true);
    mocks.getNobleBleDualRadioPrimaryProtocol.mockReturnValue('meshtastic');
    mocks.awaitNobleBleProtocolSettle.mockImplementation(() => {
      cancelProtocolRfAutoConnect('meshcore');
      return Promise.resolve();
    });
    const connectAutomatic = vi.fn().mockResolvedValue(undefined);

    renderHook(() => {
      useProtocolRfAutoConnect({
        protocol: 'meshcore',
        state: disconnected,
        connectAutomatic,
      });
    });

    await waitFor(() => {
      expect(mocks.awaitNobleBleProtocolSettle).toHaveBeenCalled();
    });
    expect(connectAutomatic).not.toHaveBeenCalled();
  });
});

describe('useProtocolRfAutoConnect cold-start TCP/HTTP', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.loadLastConnection.mockReturnValue(null);
    mocks.loadLastBleDeviceId.mockReturnValue(null);
    mocks.clearStoredBleSelection.mockReset();
    mocks.notifyBleSelectionCleared.mockReset();
    mocks.clearLastConnection.mockReset();
    mocks.awaitReticulumBleCoexistenceClear.mockResolvedValue(undefined);
    mocks.dualNobleBleBothRadiosConfigured.mockReturnValue(false);
    mocks.getNobleBleDualRadioPrimaryProtocol.mockReturnValue(null);
    mocks.isNobleBleDualRadioSecondary.mockReturnValue(false);
    mocks.isRendererGattBlePlatform.mockReturnValue(true);
    mocks.meshcoreTargetsSharedMeshtasticBlePeripheral.mockReturnValue(false);
    mocks.tryGetMeshtasticSession.mockReturnValue({ connectAutomatic: vi.fn() });
    mocks.tryGetMeshcoreSession.mockReturnValue({ connectAutomatic: vi.fn() });
    mocks.tryGetMeshcomSession.mockReturnValue({ connectAutomatic: vi.fn() });
    mocks.awaitNobleBleProtocolSettle.mockResolvedValue(undefined);
    mocks.awaitNobleBlePrimaryAutoConnectSettled.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('skips MeshCom auto-connect for Meshtastic-only tcp lastConnection and clears it', async () => {
    const warn = mockConsoleWarn();
    try {
      mocks.loadLastConnection.mockReturnValue({
        type: 'tcp',
        httpAddress: 'meshtastic.local:4403',
      });
      const connectAutomatic = vi.fn().mockResolvedValue(undefined);

      renderHook(() => {
        useProtocolRfAutoConnect({
          protocol: 'meshcom',
          state: disconnected,
          connectAutomatic,
        });
      });

      await waitFor(() => {
        expect(mocks.clearLastConnection).toHaveBeenCalledWith('meshcom');
      });
      expect(connectAutomatic).not.toHaveBeenCalled();
      expect(warn.spy).toHaveBeenCalledWith(
        expect.stringContaining('ignoring Meshtastic-only tcp lastConnection'),
      );
    } finally {
      warn.restore();
    }
  });

  it('auto-connects MeshCom mistyped tcp lastConnection with a KISS address as http', async () => {
    mocks.loadLastConnection.mockReturnValue({
      type: 'tcp',
      httpAddress: '192.168.1.50:8001',
    });
    const connectAutomatic = vi.fn().mockResolvedValue(undefined);

    renderHook(() => {
      useProtocolRfAutoConnect({
        protocol: 'meshcom',
        state: disconnected,
        connectAutomatic,
      });
    });

    await waitFor(() => {
      expect(connectAutomatic).toHaveBeenCalledWith('http', '192.168.1.50:8001');
    });
    expect(mocks.clearLastConnection).not.toHaveBeenCalled();
  });

  it.each(['linux', 'darwin', 'win32'] as const)(
    'auto-connects meshtastic TCP with stored address and skips Reticulum gate (%s)',
    async (platform) => {
      vi.spyOn(window.electronAPI, 'getPlatform').mockReturnValue(platform);
      mocks.loadLastConnection.mockReturnValue({
        type: 'tcp',
        httpAddress: '192.168.1.50:4403',
      });
      const connectAutomatic = vi.fn().mockResolvedValue(undefined);

      renderHook(() => {
        useProtocolRfAutoConnect({
          protocol: 'meshtastic',
          state: disconnected,
          connectAutomatic,
        });
      });

      await waitFor(() => {
        expect(connectAutomatic).toHaveBeenCalledWith('tcp', '192.168.1.50:4403');
      });
      expect(mocks.awaitReticulumBleCoexistenceClear).not.toHaveBeenCalled();
    },
  );

  it('settles dual-radio primary gate after TCP auto-connect succeeds', async () => {
    mocks.loadLastConnection.mockReturnValue({
      type: 'tcp',
      httpAddress: '192.168.1.50:4403',
    });
    mocks.dualNobleBleBothRadiosConfigured.mockReturnValue(true);
    mocks.getNobleBleDualRadioPrimaryProtocol.mockReturnValue('meshtastic');
    const connectAutomatic = vi.fn().mockResolvedValue(undefined);

    renderHook(() => {
      useProtocolRfAutoConnect({
        protocol: 'meshtastic',
        state: disconnected,
        connectAutomatic,
      });
    });

    await waitFor(() => {
      expect(connectAutomatic).toHaveBeenCalledWith('tcp', '192.168.1.50:4403');
    });
    await waitFor(() => {
      expect(mocks.notifyNobleBlePrimaryAutoConnectSettled).toHaveBeenCalled();
    });
  });

  it.each(['linux', 'darwin', 'win32'] as const)(
    'auto-connects meshcore HTTP (TCP/IP) with stored address and skips Reticulum gate (%s)',
    async (platform) => {
      vi.spyOn(window.electronAPI, 'getPlatform').mockReturnValue(platform);
      mocks.loadLastConnection.mockReturnValue({
        type: 'http',
        httpAddress: '10.0.0.1:5000',
      });
      const connectAutomatic = vi.fn().mockResolvedValue(undefined);

      renderHook(() => {
        useProtocolRfAutoConnect({
          protocol: 'meshcore',
          state: disconnected,
          connectAutomatic,
        });
      });

      await waitFor(() => {
        expect(connectAutomatic).toHaveBeenCalledWith('http', '10.0.0.1:5000');
      });
      expect(mocks.awaitReticulumBleCoexistenceClear).not.toHaveBeenCalled();
    },
  );

  it('settles dual-radio primary gate after HTTP auto-connect succeeds', async () => {
    mocks.loadLastConnection.mockReturnValue({
      type: 'http',
      httpAddress: '10.0.0.1:5000',
    });
    mocks.dualNobleBleBothRadiosConfigured.mockReturnValue(true);
    mocks.getNobleBleDualRadioPrimaryProtocol.mockReturnValue('meshcore');
    const connectAutomatic = vi.fn().mockResolvedValue(undefined);

    renderHook(() => {
      useProtocolRfAutoConnect({
        protocol: 'meshcore',
        state: disconnected,
        connectAutomatic,
      });
    });

    await waitFor(() => {
      expect(connectAutomatic).toHaveBeenCalledWith('http', '10.0.0.1:5000');
    });
    await waitFor(() => {
      expect(mocks.notifyNobleBlePrimaryAutoConnectSettled).toHaveBeenCalled();
    });
  });

  it.each(['linux', 'darwin', 'win32'] as const)(
    'skips TCP auto-connect when httpAddress is blank and settles primary gate if needed (%s)',
    async (platform) => {
      vi.spyOn(window.electronAPI, 'getPlatform').mockReturnValue(platform);
      mocks.loadLastConnection.mockReturnValue({ type: 'tcp', httpAddress: '   ' });
      mocks.dualNobleBleBothRadiosConfigured.mockReturnValue(true);
      mocks.getNobleBleDualRadioPrimaryProtocol.mockReturnValue('meshtastic');
      const connectAutomatic = vi.fn();

      renderHook(() => {
        useProtocolRfAutoConnect({
          protocol: 'meshtastic',
          state: disconnected,
          connectAutomatic,
        });
      });

      await waitFor(() => {
        expect(mocks.notifyNobleBlePrimaryAutoConnectSettled).toHaveBeenCalled();
      });
      expect(connectAutomatic).not.toHaveBeenCalled();
      expect(mocks.awaitReticulumBleCoexistenceClear).not.toHaveBeenCalled();
    },
  );

  it.each(['linux', 'darwin', 'win32'] as const)(
    'skips HTTP auto-connect when httpAddress is missing (%s)',
    async (platform) => {
      vi.spyOn(window.electronAPI, 'getPlatform').mockReturnValue(platform);
      mocks.loadLastConnection.mockReturnValue({ type: 'http' });
      const connectAutomatic = vi.fn();

      renderHook(() => {
        useProtocolRfAutoConnect({
          protocol: 'meshcore',
          state: disconnected,
          connectAutomatic,
        });
      });

      await waitFor(() => {
        expect(mocks.loadLastConnection).toHaveBeenCalledWith('meshcore');
      });
      // Session wait is async — give the startup path a tick to finish without connecting.
      await waitFor(() => {
        expect(mocks.tryGetMeshcoreSession).toHaveBeenCalled();
      });
      expect(connectAutomatic).not.toHaveBeenCalled();
    },
  );
});

describe('useProtocolRfAutoConnect cold-start serial + BLE', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.loadLastConnection.mockReturnValue(null);
    mocks.loadLastBleDeviceId.mockReturnValue(null);
    mocks.clearStoredBleSelection.mockReset();
    mocks.notifyBleSelectionCleared.mockReset();
    mocks.reconnectBleWithScan.mockImplementation(async (_p, _id, attempt) => {
      await attempt();
    });
    mocks.awaitReticulumBleCoexistenceClear.mockResolvedValue(undefined);
    mocks.dualNobleBleBothRadiosConfigured.mockReturnValue(false);
    mocks.getNobleBleDualRadioPrimaryProtocol.mockReturnValue(null);
    mocks.isNobleBleDualRadioSecondary.mockReturnValue(false);
    mocks.isRendererGattBlePlatform.mockReturnValue(true);
    mocks.meshcoreTargetsSharedMeshtasticBlePeripheral.mockReturnValue(false);
    mocks.tryGetMeshtasticSession.mockReturnValue({ connectAutomatic: vi.fn() });
    mocks.tryGetMeshcoreSession.mockReturnValue({ connectAutomatic: vi.fn() });
    mocks.awaitNobleBleProtocolSettle.mockResolvedValue(undefined);
    mocks.awaitNobleBlePrimaryAutoConnectSettled.mockResolvedValue(undefined);
    vi.spyOn(window.electronAPI, 'getPlatform').mockReturnValue('darwin');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('auto-connects remembered serial without Reticulum BLE gate', async () => {
    mocks.loadLastConnection.mockReturnValue({ type: 'serial', serialPortId: 'port-1' });
    const connectAutomatic = vi.fn().mockResolvedValue(undefined);

    renderHook(() => {
      useProtocolRfAutoConnect({
        protocol: 'meshtastic',
        state: disconnected,
        connectAutomatic,
      });
    });

    await waitFor(() => {
      expect(connectAutomatic).toHaveBeenCalledWith('serial', undefined, 'port-1');
    });
    expect(mocks.awaitReticulumBleCoexistenceClear).not.toHaveBeenCalled();
  });

  it('settles dual-radio primary gate after serial auto-connect succeeds', async () => {
    mocks.loadLastConnection.mockReturnValue({ type: 'serial', serialPortId: 'port-1' });
    mocks.dualNobleBleBothRadiosConfigured.mockReturnValue(true);
    mocks.getNobleBleDualRadioPrimaryProtocol.mockReturnValue('meshtastic');
    const connectAutomatic = vi.fn().mockResolvedValue(undefined);

    renderHook(() => {
      useProtocolRfAutoConnect({
        protocol: 'meshtastic',
        state: disconnected,
        connectAutomatic,
      });
    });

    await waitFor(() => {
      expect(connectAutomatic).toHaveBeenCalledWith('serial', undefined, 'port-1');
    });
    await waitFor(() => {
      expect(mocks.notifyNobleBlePrimaryAutoConnectSettled).toHaveBeenCalled();
    });
  });

  it.each(['linux', 'darwin', 'win32'] as const)(
    'falls back to GATT BLE when serial auto-connect fails and lastBleDevice exists (%s)',
    async (platform) => {
      vi.spyOn(window.electronAPI, 'getPlatform').mockReturnValue(platform);
      mocks.loadLastConnection.mockReturnValue({
        type: 'serial',
        serialPortId: 'port-1',
        bleDeviceId: 'ble-fallback',
        bleDeviceName: 'Radio',
      });
      mocks.loadLastBleDeviceId.mockReturnValue('ble-fallback');
      const connectAutomatic = vi
        .fn()
        .mockRejectedValueOnce(new Error('Serial auto-connect failed'))
        .mockResolvedValue(undefined);

      renderHook(() => {
        useProtocolRfAutoConnect({
          protocol: 'meshcore',
          state: disconnected,
          connectAutomatic,
        });
      });

      await waitFor(() => {
        expect(mocks.saveLastConnection).toHaveBeenCalledWith(
          'meshcore',
          expect.objectContaining({ type: 'ble', bleDeviceId: 'ble-fallback' }),
        );
      });
      await waitFor(() => {
        expect(connectAutomatic).toHaveBeenCalledWith('ble', undefined, undefined, 'ble-fallback');
      });
      expect(mocks.awaitReticulumBleCoexistenceClear).toHaveBeenCalled();
    },
  );

  it('does not overwrite remembered serial when BLE fallback fails', async () => {
    mocks.loadLastConnection.mockReturnValue({
      type: 'serial',
      serialPortId: 'port-1',
      bleDeviceId: 'ble-fallback',
      bleDeviceName: 'Radio',
    });
    mocks.loadLastBleDeviceId.mockReturnValue('ble-fallback');
    const connectAutomatic = vi
      .fn()
      .mockRejectedValueOnce(new Error('Serial auto-connect failed'))
      .mockRejectedValueOnce(new Error('gatt connect failed'));
    const warn = mockConsoleWarn();

    try {
      renderHook(() => {
        useProtocolRfAutoConnect({
          protocol: 'meshcore',
          state: disconnected,
          connectAutomatic,
        });
      });

      await waitFor(() => {
        expect(connectAutomatic).toHaveBeenCalledWith('ble', undefined, undefined, 'ble-fallback');
      });
      await waitFor(() => {
        expect(warn.spy).toHaveBeenCalledWith(
          expect.stringMatching(/meshcore ble auto-connect failed/),
        );
      });
      expect(mocks.saveLastConnection).not.toHaveBeenCalled();
    } finally {
      warn.restore();
    }
  });

  it('does not overwrite remembered serial when the BLE fallback shares a peripheral', async () => {
    mocks.loadLastConnection.mockReturnValue({
      type: 'serial',
      serialPortId: 'port-1',
      bleDeviceId: 'shared-radio',
      bleDeviceName: 'Radio',
    });
    mocks.loadLastBleDeviceId.mockReturnValue('shared-radio');
    mocks.meshcoreTargetsSharedMeshtasticBlePeripheral.mockReturnValue(true);
    const connectAutomatic = vi.fn().mockRejectedValueOnce(new Error('Serial auto-connect failed'));

    renderHook(() => {
      useProtocolRfAutoConnect({
        protocol: 'meshcore',
        state: disconnected,
        connectAutomatic,
      });
    });

    await waitFor(() => {
      expect(mocks.meshcoreTargetsSharedMeshtasticBlePeripheral).toHaveBeenCalledWith(
        'shared-radio',
      );
    });
    expect(mocks.reconnectBleWithScan).not.toHaveBeenCalled();
    expect(mocks.saveLastConnection).not.toHaveBeenCalled();
  });

  it('does not overwrite remembered serial when BLE fallback is cancelled', async () => {
    mocks.loadLastConnection.mockReturnValue({
      type: 'serial',
      serialPortId: 'port-1',
      bleDeviceId: 'ble-fallback',
      bleDeviceName: 'Radio',
    });
    mocks.loadLastBleDeviceId.mockReturnValue('ble-fallback');
    let releaseCoexistence: () => void = () => {};
    mocks.awaitReticulumBleCoexistenceClear.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          releaseCoexistence = resolve;
        }),
    );
    const connectAutomatic = vi.fn().mockRejectedValueOnce(new Error('Serial auto-connect failed'));

    const { unmount } = renderHook(() => {
      useProtocolRfAutoConnect({
        protocol: 'meshcore',
        state: disconnected,
        connectAutomatic,
      });
    });

    await waitFor(() => {
      expect(mocks.awaitReticulumBleCoexistenceClear).toHaveBeenCalled();
    });
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    unmount();
    releaseCoexistence();
    await waitFor(() => {
      expect(debug).toHaveBeenCalledWith(
        expect.stringContaining('BLE auto-connect cancelled after coexistence wait'),
      );
    });
    expect(mocks.saveLastConnection).not.toHaveBeenCalled();
    expect(mocks.reconnectBleWithScan).not.toHaveBeenCalled();
    debug.mockRestore();
  });

  it('does not promote serial to BLE when connect is cancelled during the scan', async () => {
    const { cancelProtocolRfAutoConnect } =
      await import('@/renderer/lib/protocolRfAutoConnectGate');
    mocks.loadLastConnection.mockReturnValue({
      type: 'serial',
      serialPortId: 'port-1',
      bleDeviceId: 'ble-fallback',
      bleDeviceName: 'Radio',
    });
    mocks.loadLastBleDeviceId.mockReturnValue('ble-fallback');
    let releaseScan: () => void = () => {};
    mocks.reconnectBleWithScan.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          releaseScan = () => {
            resolve();
          };
        }),
    );
    const connectAutomatic = vi.fn().mockRejectedValueOnce(new Error('Serial auto-connect failed'));
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    renderHook(() => {
      useProtocolRfAutoConnect({
        protocol: 'meshcore',
        state: disconnected,
        connectAutomatic,
      });
    });

    await waitFor(() => {
      expect(mocks.reconnectBleWithScan).toHaveBeenCalled();
    });
    cancelProtocolRfAutoConnect('meshcore');
    releaseScan();
    await waitFor(() => {
      expect(debug).toHaveBeenCalledWith(
        expect.stringContaining('BLE auto-connect cancelled after connect'),
      );
    });
    expect(mocks.saveLastConnection).not.toHaveBeenCalled();
    warn.mockRestore();
    debug.mockRestore();
  });

  it('falls back to BLE after serial fails even when prepareRfConnect flips status to connecting', async () => {
    mocks.loadLastConnection.mockReturnValue({
      type: 'serial',
      serialPortId: 'port-1',
      bleDeviceId: 'ble-fallback',
      bleDeviceName: 'Radio',
    });
    mocks.loadLastBleDeviceId.mockReturnValue('ble-fallback');

    let rejectSerial!: (error: Error) => void;
    const serialAttempt = new Promise<void>((_resolve, reject) => {
      rejectSerial = reject;
    });
    const connectAutomatic = vi
      .fn()
      .mockImplementationOnce(() => serialAttempt)
      .mockResolvedValue(undefined);

    const { rerender } = renderHook(
      ({ state }) => {
        useProtocolRfAutoConnect({
          protocol: 'meshcore',
          state,
          connectAutomatic,
        });
      },
      { initialProps: { state: disconnected } },
    );

    await waitFor(() => {
      expect(connectAutomatic).toHaveBeenCalledWith('serial', undefined, 'port-1');
    });

    // prepareRfConnect sets connecting mid-attempt — must not cancel serial→BLE fallback.
    rerender({
      state: {
        ...disconnected,
        status: 'connecting',
        connectionType: 'serial',
      },
    });

    rejectSerial(new Error('Serial auto-connect failed'));

    await waitFor(() => {
      expect(connectAutomatic).toHaveBeenCalledWith('ble', undefined, undefined, 'ble-fallback');
    });
    expect(mocks.awaitReticulumBleCoexistenceClear).toHaveBeenCalled();
  });

  it.each(['linux', 'darwin', 'win32'] as const)(
    'auto-connects primary GATT BLE happy path (%s)',
    async (platform) => {
      vi.spyOn(window.electronAPI, 'getPlatform').mockReturnValue(platform);
      mocks.loadLastConnection.mockReturnValue({ type: 'ble', bleDeviceId: 'primary-ble' });
      const connectAutomatic = vi.fn().mockResolvedValue(undefined);

      renderHook(() => {
        useProtocolRfAutoConnect({
          protocol: 'meshtastic',
          state: disconnected,
          connectAutomatic,
        });
      });

      await waitFor(() => {
        expect(connectAutomatic).toHaveBeenCalledWith('ble', undefined, undefined, 'primary-ble');
      });
      expect(mocks.awaitReticulumBleCoexistenceClear).toHaveBeenCalled();
      expect(mocks.awaitNobleBlePrimaryAutoConnectSettled).not.toHaveBeenCalled();
    },
  );

  it.each(['linux', 'darwin', 'win32'] as const)(
    'settles dual-radio primary gate after GATT BLE auto-connect succeeds (%s)',
    async (platform) => {
      vi.spyOn(window.electronAPI, 'getPlatform').mockReturnValue(platform);
      mocks.loadLastConnection.mockReturnValue({ type: 'ble', bleDeviceId: 'primary-ble' });
      mocks.dualNobleBleBothRadiosConfigured.mockReturnValue(true);
      mocks.getNobleBleDualRadioPrimaryProtocol.mockReturnValue('meshtastic');
      const connectAutomatic = vi.fn().mockResolvedValue(undefined);

      renderHook(() => {
        useProtocolRfAutoConnect({
          protocol: 'meshtastic',
          state: disconnected,
          connectAutomatic,
        });
      });

      await waitFor(() => {
        expect(connectAutomatic).toHaveBeenCalledWith('ble', undefined, undefined, 'primary-ble');
      });
      await waitFor(() => {
        expect(mocks.notifyNobleBlePrimaryAutoConnectSettled).toHaveBeenCalled();
      });
    },
  );

  it('auto-connects remembered GATT BLE cold start on Linux', async () => {
    vi.spyOn(window.electronAPI, 'getPlatform').mockReturnValue('linux');
    mocks.loadLastConnection.mockReturnValue({ type: 'ble', bleDeviceId: 'linux-ble' });
    const connectAutomatic = vi.fn().mockResolvedValue(undefined);

    renderHook(() => {
      useProtocolRfAutoConnect({
        protocol: 'meshtastic',
        state: disconnected,
        connectAutomatic,
      });
    });

    await waitFor(() => {
      expect(mocks.tryGetMeshtasticSession).toHaveBeenCalled();
      expect(connectAutomatic).toHaveBeenCalledWith('ble', undefined, undefined, 'linux-ble');
    });
    expect(mocks.awaitReticulumBleCoexistenceClear).toHaveBeenCalled();
  });

  it.each(['meshtastic', 'meshcore'] as const)(
    'auto-connects remembered GATT BLE on Linux for %s',
    async (protocol) => {
      vi.spyOn(window.electronAPI, 'getPlatform').mockReturnValue('linux');
      mocks.loadLastConnection.mockReturnValue({ type: 'ble', bleDeviceId: `${protocol}-ble` });
      const connectAutomatic = vi.fn().mockResolvedValue(undefined);

      renderHook(() => {
        useProtocolRfAutoConnect({ protocol, state: disconnected, connectAutomatic });
      });

      await waitFor(() => {
        expect(connectAutomatic).toHaveBeenCalledWith(
          'ble',
          undefined,
          undefined,
          `${protocol}-ble`,
        );
      });
    },
  );

  it('logs Linux BLE auto-connect failure without clearing the stored selection', async () => {
    vi.spyOn(window.electronAPI, 'getPlatform').mockReturnValue('linux');
    mocks.loadLastConnection.mockReturnValue({ type: 'ble', bleDeviceId: 'linux-ble' });
    const connectAutomatic = vi.fn().mockRejectedValue(new Error('gatt connect failed'));
    const warn = mockConsoleWarn();

    try {
      renderHook(() => {
        useProtocolRfAutoConnect({
          protocol: 'meshtastic',
          state: disconnected,
          connectAutomatic,
        });
      });

      await waitFor(() => {
        expect(warn.spy).toHaveBeenCalledWith(
          expect.stringMatching(/meshtastic ble auto-connect failed/),
        );
      });
      expect(mocks.clearStoredBleSelection).not.toHaveBeenCalled();
    } finally {
      warn.restore();
    }
  });

  it.each(['linux', 'darwin', 'win32'] as const)(
    'secondary waits for primary settle then protocol settle before BLE connect (%s)',
    async (platform) => {
      vi.spyOn(window.electronAPI, 'getPlatform').mockReturnValue(platform);
      mocks.loadLastConnection.mockReturnValue({ type: 'ble', bleDeviceId: 'secondary-ble' });
      mocks.dualNobleBleBothRadiosConfigured.mockReturnValue(true);
      mocks.isNobleBleDualRadioSecondary.mockReturnValue(true);
      mocks.getNobleBleDualRadioPrimaryProtocol.mockReturnValue('meshtastic');
      const connectAutomatic = vi.fn().mockResolvedValue(undefined);

      renderHook(() => {
        useProtocolRfAutoConnect({
          protocol: 'meshcore',
          state: disconnected,
          connectAutomatic,
        });
      });

      await waitFor(() => {
        expect(connectAutomatic).toHaveBeenCalledWith('ble', undefined, undefined, 'secondary-ble');
      });
      expect(mocks.awaitNobleBlePrimaryAutoConnectSettled).toHaveBeenCalled();
      expect(mocks.awaitNobleBleProtocolSettle).toHaveBeenCalledWith(
        'meshtastic',
        expect.any(Number),
      );

      // Order matters: primary settle → protocol settle → BLE connect. Assert the actual call
      // sequence, not merely that each was invoked.
      const primaryOrder = mocks.awaitNobleBlePrimaryAutoConnectSettled.mock.invocationCallOrder[0];
      const protocolOrder = mocks.awaitNobleBleProtocolSettle.mock.invocationCallOrder[0];
      const connectOrder = connectAutomatic.mock.invocationCallOrder[0];
      expect(primaryOrder).toBeLessThan(protocolOrder);
      expect(protocolOrder).toBeLessThan(connectOrder);
    },
  );

  it('clears remembered MeshCore BLE selection after missing-services auto-connect failure', async () => {
    vi.spyOn(window.electronAPI, 'getPlatform').mockReturnValue('darwin');
    mocks.loadLastConnection.mockReturnValue({ type: 'ble', bleDeviceId: 'meshcore-ble' });
    const connectAutomatic = vi
      .fn()
      .mockRejectedValue(new Error('Failed to find required BLE characteristics'));

    renderHook(() => {
      useProtocolRfAutoConnect({
        protocol: 'meshcore',
        state: disconnected,
        connectAutomatic,
      });
    });

    await waitFor(() => {
      expect(connectAutomatic).toHaveBeenCalledWith('ble', undefined, undefined, 'meshcore-ble');
    });
    await waitFor(() => {
      expect(mocks.clearStoredBleSelection).toHaveBeenCalledWith('meshcore');
    });
    expect(mocks.notifyBleSelectionCleared).toHaveBeenCalledWith('meshcore', {
      bleDeviceId: 'meshcore-ble',
    });
  });
});

describe('useProtocolRfAutoConnect timeout abort', () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    const { resetProtocolRfAutoConnectCancel } =
      await import('@/renderer/lib/protocolRfAutoConnectGate');
    resetProtocolRfAutoConnectCancel('meshtastic');
    resetProtocolRfAutoConnectCancel('meshcore');
    resetProtocolRfAutoConnectCancel('meshcom');
    mocks.loadLastConnection.mockReturnValue({ type: 'serial', serialPortId: 'port-1' });
    mocks.loadLastBleDeviceId.mockReturnValue(null);
    mocks.dualNobleBleBothRadiosConfigured.mockReturnValue(true);
    mocks.getNobleBleDualRadioPrimaryProtocol.mockReturnValue('meshtastic');
    mocks.isNobleBleDualRadioSecondary.mockReturnValue(false);
    mocks.isRendererGattBlePlatform.mockReturnValue(true);
    mocks.meshcoreTargetsSharedMeshtasticBlePeripheral.mockReturnValue(false);
    mocks.awaitNobleBleProtocolSettle.mockResolvedValue(undefined);
    mocks.awaitNobleBlePrimaryAutoConnectSettled.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('cancels and tears down Meshtastic serial auto-connect after 30s', async () => {
    const { spy: warnSpy, restore: restoreWarn } = mockConsoleWarn();
    try {
      const finalizeDriverDisconnect = vi.fn(async () => {});
      const latchExplicitDisconnect = vi.fn(() => true);
      mocks.tryGetMeshtasticSession.mockReturnValue({
        connectAutomatic: vi.fn(),
        finalizeDriverDisconnect,
        latchExplicitDisconnect,
      });
      // Hang forever until timeout aborts.
      const connectAutomatic = vi.fn(() => new Promise<void>(() => {}));

      const { result } = renderHook(() =>
        useProtocolRfAutoConnect({
          protocol: 'meshtastic',
          state: disconnected,
          connectAutomatic,
        }),
      );

      // Flush session-ready poll + serial connect start (avoid waitFor under fake timers).
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(connectAutomatic).toHaveBeenCalledWith('serial', undefined, 'port-1');
      expect(result.current).toBe(true);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(finalizeDriverDisconnect).toHaveBeenCalledWith({ disconnectDriver: true });
      expect(latchExplicitDisconnect).toHaveBeenCalled();
      expect(result.current).toBe(false);
      expect(mocks.notifyNobleBlePrimaryAutoConnectSettled).toHaveBeenCalled();
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining(
          'mcL0762 [useProtocolRfAutoConnect] meshtastic auto-connect timed out',
        ),
      );
    } finally {
      restoreWarn();
    }
  });

  it('does not tear down when the gate was cancelled by a newer manual connect', async () => {
    const { spy: warnSpy, restore: restoreWarn } = mockConsoleWarn();
    try {
      const finalizeDriverDisconnect = vi.fn(async () => {});
      mocks.tryGetMeshtasticSession.mockReturnValue({
        connectAutomatic: vi.fn(),
        finalizeDriverDisconnect,
        latchExplicitDisconnect: vi.fn(() => true),
      });
      const connectAutomatic = vi.fn(() => new Promise<void>(() => {}));
      const { cancelProtocolRfAutoConnect } =
        await import('@/renderer/lib/protocolRfAutoConnectGate');

      renderHook(() => {
        useProtocolRfAutoConnect({
          protocol: 'meshtastic',
          state: disconnected,
          connectAutomatic,
        });
      });

      await vi.advanceTimersByTimeAsync(0);
      expect(connectAutomatic).toHaveBeenCalled();
      // Manual Connect / Cancel flips the gate while startup timer is still armed.
      cancelProtocolRfAutoConnect('meshtastic');

      await vi.advanceTimersByTimeAsync(30_000);
      await Promise.resolve();
      await Promise.resolve();

      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining(
          'mcL0762 [useProtocolRfAutoConnect] meshtastic auto-connect timed out',
        ),
      );
      expect(finalizeDriverDisconnect).not.toHaveBeenCalled();
      expect(mocks.notifyNobleBlePrimaryAutoConnectSettled).toHaveBeenCalled();
    } finally {
      restoreWarn();
    }
  });

  it('does not fall back to BLE when a cancelled serial open rejects after the 30s timeout', async () => {
    const { restore: restoreWarn } = mockConsoleWarn();
    try {
      const finalizeDriverDisconnect = vi.fn(async () => {});
      mocks.tryGetMeshcoreSession.mockReturnValue({
        connectAutomatic: vi.fn(),
        finalizeDriverDisconnect,
        latchExplicitDisconnect: vi.fn(() => true),
      });
      mocks.loadLastConnection.mockReturnValue({
        type: 'serial',
        serialPortId: 'port-1',
        bleDeviceId: 'ble-fallback',
        bleDeviceName: 'Radio',
      });
      mocks.loadLastBleDeviceId.mockReturnValue('ble-fallback');
      mocks.awaitReticulumBleCoexistenceClear.mockResolvedValue(undefined);
      let rejectSerial: (error: unknown) => void = () => {};
      const connectAutomatic = vi.fn(
        () =>
          new Promise<void>((_resolve, reject) => {
            rejectSerial = reject;
          }),
      );
      const { cancelProtocolRfAutoConnect } =
        await import('@/renderer/lib/protocolRfAutoConnectGate');

      renderHook(() => {
        useProtocolRfAutoConnect({
          protocol: 'meshcore',
          state: disconnected,
          connectAutomatic,
        });
      });

      await vi.advanceTimersByTimeAsync(0);
      expect(connectAutomatic).toHaveBeenCalledWith('serial', undefined, 'port-1');
      cancelProtocolRfAutoConnect('meshcore');

      await vi.advanceTimersByTimeAsync(30_000);
      await Promise.resolve();
      await Promise.resolve();

      rejectSerial(new Error('serial open failed'));
      for (let i = 0; i < 10; i += 1) {
        await Promise.resolve();
      }

      expect(connectAutomatic).toHaveBeenCalledTimes(1);
      expect(mocks.reconnectBleWithScan).not.toHaveBeenCalled();
      expect(mocks.saveLastConnection).not.toHaveBeenCalledWith(
        'meshcore',
        expect.objectContaining({ type: 'ble' }),
      );
    } finally {
      restoreWarn();
    }
  });

  it('a disposed effect instance does not clear a newer manual-cancel latch on late settle', async () => {
    const { restore: restoreWarn } = mockConsoleWarn();
    try {
      mocks.tryGetMeshcoreSession.mockReturnValue({
        connectAutomatic: vi.fn(),
        finalizeDriverDisconnect: vi.fn(async () => {}),
        latchExplicitDisconnect: vi.fn(() => true),
      });
      mocks.loadLastConnection.mockReturnValue({ type: 'serial', serialPortId: 'port-1' });
      mocks.loadLastBleDeviceId.mockReturnValue(null);
      let resolveSerial: () => void = () => {};
      const connectAutomatic = vi.fn(
        () =>
          new Promise<void>((resolve) => {
            resolveSerial = resolve;
          }),
      );
      const gate = await import('@/renderer/lib/protocolRfAutoConnectGate');
      const { unmount } = renderHook(() => {
        useProtocolRfAutoConnect({
          protocol: 'meshcore',
          state: disconnected,
          connectAutomatic,
        });
      });

      await vi.advanceTimersByTimeAsync(0);
      expect(connectAutomatic).toHaveBeenCalledWith('serial', undefined, 'port-1');
      unmount();
      gate.cancelProtocolRfAutoConnect('meshcore');
      resolveSerial();
      for (let i = 0; i < 10; i += 1) {
        await Promise.resolve();
      }
      expect(gate.isProtocolRfAutoConnectCancelled('meshcore')).toBe(true);
    } finally {
      restoreWarn();
    }
  });

  it('falls back to BLE after a hung serial open is aborted at 30s', async () => {
    const { spy: warnSpy, restore: restoreWarn } = mockConsoleWarn();
    try {
      const finalizeDriverDisconnect = vi.fn(async () => {});
      mocks.tryGetMeshcoreSession.mockReturnValue({
        connectAutomatic: vi.fn(),
        finalizeDriverDisconnect,
        latchExplicitDisconnect: vi.fn(() => true),
      });
      mocks.loadLastConnection.mockReturnValue({
        type: 'serial',
        serialPortId: 'port-1',
        bleDeviceId: 'ble-fallback',
        bleDeviceName: 'Radio',
      });
      mocks.loadLastBleDeviceId.mockReturnValue('ble-fallback');
      mocks.awaitReticulumBleCoexistenceClear.mockResolvedValue(undefined);
      mocks.reconnectBleWithScan.mockImplementation(async (_p, _id, attempt) => {
        await attempt();
      });
      let rejectSerial: (error: unknown) => void = () => {};
      const connectAutomatic = vi
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise<void>((_resolve, reject) => {
              rejectSerial = reject;
            }),
        )
        .mockResolvedValue(undefined);

      const { result } = renderHook(() =>
        useProtocolRfAutoConnect({
          protocol: 'meshcore',
          state: disconnected,
          connectAutomatic,
        }),
      );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(connectAutomatic).toHaveBeenCalledWith('serial', undefined, 'port-1');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
        await Promise.resolve();
      });
      expect(finalizeDriverDisconnect).toHaveBeenCalledWith({ disconnectDriver: true });
      // BLE fallback is still expected, so pending stays true until it settles.
      expect(result.current).toBe(true);
      await act(async () => {
        rejectSerial(new DOMException('Serial auto-connect aborted', 'AbortError'));
        for (let i = 0; i < 10; i += 1) {
          await Promise.resolve();
        }
      });
      expect(connectAutomatic).toHaveBeenCalledWith('ble', undefined, undefined, 'ble-fallback');
      expect(result.current).toBe(false);
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining(
          'mcL0762 [useProtocolRfAutoConnect] meshcore auto-connect timed out',
        ),
      );
    } finally {
      restoreWarn();
    }
  });

  it('falls back to BLE when a hung serial open resolves after the 30s abort', async () => {
    const finalizeDriverDisconnect = vi.fn(async () => {});
    mocks.tryGetMeshcoreSession.mockReturnValue({
      connectAutomatic: vi.fn(),
      finalizeDriverDisconnect,
      latchExplicitDisconnect: vi.fn(() => true),
    });
    mocks.loadLastConnection.mockReturnValue({
      type: 'serial',
      serialPortId: 'port-1',
      bleDeviceId: 'ble-fallback',
      bleDeviceName: 'Radio',
    });
    mocks.loadLastBleDeviceId.mockReturnValue('ble-fallback');
    mocks.awaitReticulumBleCoexistenceClear.mockResolvedValue(undefined);
    mocks.reconnectBleWithScan.mockImplementation(async (_p, _id, attempt) => {
      await attempt();
    });
    let resolveSerial: () => void = () => {};
    const connectAutomatic = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            resolveSerial = resolve;
          }),
      )
      .mockResolvedValue(undefined);

    renderHook(() => {
      useProtocolRfAutoConnect({
        protocol: 'meshcore',
        state: disconnected,
        connectAutomatic,
      });
    });

    await vi.advanceTimersByTimeAsync(0);
    expect(connectAutomatic).toHaveBeenCalledWith('serial', undefined, 'port-1');
    await vi.advanceTimersByTimeAsync(30_000);
    await Promise.resolve();
    expect(finalizeDriverDisconnect).toHaveBeenCalledWith({ disconnectDriver: true });
    resolveSerial();
    for (let i = 0; i < 10; i += 1) {
      await Promise.resolve();
    }
    expect(connectAutomatic).toHaveBeenCalledWith('ble', undefined, undefined, 'ble-fallback');
    expect(mocks.saveLastConnection).toHaveBeenCalledWith(
      'meshcore',
      expect.objectContaining({ type: 'ble', bleDeviceId: 'ble-fallback' }),
    );
  });

  it('does not tear down BLE fallback scanning after serial already failed', async () => {
    const finalizeDriverDisconnect = vi.fn(async () => {});
    mocks.tryGetMeshcoreSession.mockReturnValue({
      connectAutomatic: vi.fn(),
      finalizeDriverDisconnect,
      latchExplicitDisconnect: vi.fn(() => true),
    });
    mocks.loadLastConnection.mockReturnValue({
      type: 'serial',
      serialPortId: 'port-1',
      bleDeviceId: 'ble-fallback',
    });
    mocks.loadLastBleDeviceId.mockReturnValue('ble-fallback');
    mocks.awaitReticulumBleCoexistenceClear.mockResolvedValue(undefined);
    mocks.reconnectBleWithScan.mockImplementation(() => new Promise<void>(() => {}));
    const connectAutomatic = vi.fn().mockRejectedValueOnce(new Error('serial port missing'));

    renderHook(() => {
      useProtocolRfAutoConnect({
        protocol: 'meshcore',
        state: disconnected,
        connectAutomatic,
      });
    });

    await vi.advanceTimersByTimeAsync(0);
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.reconnectBleWithScan).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(finalizeDriverDisconnect).not.toHaveBeenCalled();
  });
});

describe('useProtocolRfAutoConnect pending state', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.loadLastConnection.mockReturnValue(null);
    mocks.loadLastBleDeviceId.mockReturnValue(null);
    mocks.awaitReticulumBleCoexistenceClear.mockResolvedValue(undefined);
    mocks.dualNobleBleBothRadiosConfigured.mockReturnValue(false);
    mocks.getNobleBleDualRadioPrimaryProtocol.mockReturnValue(null);
    mocks.isNobleBleDualRadioSecondary.mockReturnValue(false);
    mocks.isRendererGattBlePlatform.mockReturnValue(true);
    mocks.meshcoreTargetsSharedMeshtasticBlePeripheral.mockReturnValue(false);
    mocks.tryGetMeshtasticSession.mockReturnValue({ connectAutomatic: vi.fn() });
    mocks.tryGetMeshcoreSession.mockReturnValue({ connectAutomatic: vi.fn() });
    mocks.tryGetMeshcomSession.mockReturnValue({ connectAutomatic: vi.fn() });
    mocks.awaitNobleBleProtocolSettle.mockResolvedValue(undefined);
    mocks.awaitNobleBlePrimaryAutoConnectSettled.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('starts pending on mount for a remembered connection and clears when it succeeds', async () => {
    mocks.loadLastConnection.mockReturnValue({
      type: 'http',
      httpAddress: '10.0.0.1:5000',
    });
    const connectAutomatic = vi.fn().mockResolvedValue(undefined);

    const { result } = renderHook(() =>
      useProtocolRfAutoConnect({
        protocol: 'meshcore',
        state: disconnected,
        connectAutomatic,
      }),
    );

    expect(result.current).toBe(true);
    await waitFor(() => {
      expect(connectAutomatic).toHaveBeenCalledWith('http', '10.0.0.1:5000');
    });
    await waitFor(() => {
      expect(result.current).toBe(false);
    });
  });

  it('clears pending when the startup attempt fails while still disconnected', async () => {
    mocks.loadLastConnection.mockReturnValue({
      type: 'http',
      httpAddress: '10.0.0.1:5000',
    });
    const warn = mockConsoleWarn();
    try {
      const connectAutomatic = vi.fn().mockRejectedValue(new Error('connect failed'));
      const { result } = renderHook(() =>
        useProtocolRfAutoConnect({
          protocol: 'meshcore',
          state: disconnected,
          connectAutomatic,
        }),
      );

      expect(result.current).toBe(true);
      await waitFor(() => {
        expect(result.current).toBe(false);
      });
    } finally {
      warn.restore();
    }
  });

  it('clears pending when status leaves disconnected', async () => {
    mocks.loadLastConnection.mockReturnValue({
      type: 'http',
      httpAddress: '10.0.0.1:5000',
    });
    const connectAutomatic = vi.fn(() => new Promise<void>(() => {}));
    const { result, rerender } = renderHook(
      ({ state }) =>
        useProtocolRfAutoConnect({
          protocol: 'meshcore',
          state,
          connectAutomatic,
        }),
      { initialProps: { state: disconnected } },
    );

    expect(result.current).toBe(true);
    rerender({ state: { ...disconnected, status: 'connecting', connectionType: 'http' } });
    await waitFor(() => {
      expect(result.current).toBe(false);
    });
  });

  it('becomes pending when the protocol is enabled after mount', async () => {
    mocks.loadLastConnection.mockReturnValue({
      type: 'http',
      httpAddress: '10.0.0.1:5000',
    });
    let resolveConnect: () => void = () => {};
    const connectAutomatic = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveConnect = resolve;
        }),
    );
    const { result, rerender } = renderHook(
      ({ enabled }) =>
        useProtocolRfAutoConnect({
          protocol: 'meshcore',
          state: disconnected,
          connectAutomatic,
          enabled,
        }),
      { initialProps: { enabled: false } },
    );
    expect(result.current).toBe(false);

    rerender({ enabled: true });
    await waitFor(() => {
      expect(connectAutomatic).toHaveBeenCalledWith('http', '10.0.0.1:5000');
    });
    await waitFor(() => {
      expect(result.current).toBe(true);
    });

    resolveConnect();
    await waitFor(() => {
      expect(result.current).toBe(false);
    });
  });

  it('clears pending and cancels a stale hung attempt when a manual connect configures', async () => {
    const {
      cancelProtocolRfAutoConnect,
      isProtocolRfAutoConnectCancelled,
      resetProtocolRfAutoConnectCancel,
    } = await import('@/renderer/lib/protocolRfAutoConnectGate');
    vi.useFakeTimers();
    resetProtocolRfAutoConnectCancel('meshcore');
    try {
      const finalizeDriverDisconnect = vi.fn(async () => {});
      mocks.tryGetMeshcoreSession.mockReturnValue({
        connectAutomatic: vi.fn(),
        finalizeDriverDisconnect,
        latchExplicitDisconnect: vi.fn(() => true),
      });
      mocks.loadLastConnection.mockReturnValue({
        type: 'http',
        httpAddress: '10.0.0.1:5000',
      });
      const connectAutomatic = vi.fn(() => new Promise<void>(() => {}));
      const { result, rerender } = renderHook(
        ({ state }) =>
          useProtocolRfAutoConnect({
            protocol: 'meshcore',
            state,
            connectAutomatic,
          }),
        { initialProps: { state: disconnected } },
      );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(connectAutomatic).toHaveBeenCalledWith('http', '10.0.0.1:5000');
      expect(result.current).toBe(true);

      cancelProtocolRfAutoConnect('meshcore');
      rerender({ state: { ...disconnected, status: 'configured' } });
      expect(isProtocolRfAutoConnectCancelled('meshcore')).toBe(false);
      rerender({ state: disconnected });
      expect(result.current).toBe(false);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });
      expect(finalizeDriverDisconnect).not.toHaveBeenCalled();
    } finally {
      resetProtocolRfAutoConnectCancel('meshcore');
      vi.useRealTimers();
    }
  });

  it('is not pending without a remembered connection or when disabled', () => {
    const { result, rerender } = renderHook(
      ({ enabled }) =>
        useProtocolRfAutoConnect({
          protocol: 'meshcore',
          state: disconnected,
          connectAutomatic: vi.fn(),
          enabled,
        }),
      { initialProps: { enabled: true } },
    );
    expect(result.current).toBe(false);

    mocks.loadLastConnection.mockReturnValue({
      type: 'http',
      httpAddress: '10.0.0.1:5000',
    });
    rerender({ enabled: false });
    expect(result.current).toBe(false);
  });
});
