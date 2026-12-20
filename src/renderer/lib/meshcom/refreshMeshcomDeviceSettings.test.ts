import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { MeshComDeviceHandle } from '../protocols/MeshComProtocol';
import {
  MESHCOM_BLE_SETTINGS_WAIT_MS,
  MESHCOM_SERIAL_INFO_BUDGET_MS,
  MESHCOM_SERIAL_INFO_COLLECT_MS,
  MESHCOM_SERIAL_POST_OPEN_SETTLE_MS,
  MESHCOM_SERIAL_POST_WAKE_PROBE_TIMEOUT_MS,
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

/** Drain post-open settle + full --info budget + --wx collect. */
async function advanceSerialRefreshPastBudget(): Promise<void> {
  await vi.advanceTimersByTimeAsync(
    MESHCOM_SERIAL_POST_OPEN_SETTLE_MS +
      MESHCOM_SERIAL_INFO_BUDGET_MS +
      MESHCOM_SERIAL_INFO_COLLECT_MS +
      MESHCOM_SERIAL_WX_COLLECT_MS,
  );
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

  it('settles after serial open, polls --info until Call arrives, then continues to --wx', async () => {
    const handle = makeSerialHandle();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const pending = refreshMeshcomDeviceSettings(handle, 'meshcom:test');

    // Post-open settle before first --info.
    await vi.advanceTimersByTimeAsync(MESHCOM_SERIAL_POST_OPEN_SETTLE_MS);
    expect(sendMeshcomDeviceCommand).toHaveBeenCalledTimes(1);
    expect(sendMeshcomDeviceCommand).toHaveBeenLastCalledWith(handle, '--info');

    // First collect window — WiFi boot noise only → empty callsign → mcL1545.
    deviceLogHandler?.({
      source: 'meshcom-console',
      message: '[WIFI];scan;skipped;first_bringup;ms;2636',
    });
    deviceLogHandler?.({
      source: 'meshcom-console',
      message: '[GPS ]...Init GPIO RX=47 TX=48',
    });
    await vi.advanceTimersByTimeAsync(MESHCOM_SERIAL_INFO_COLLECT_MS);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('mcL1545 [refreshMeshcomDeviceSettings] serial --info empty'),
    );
    expect(sendMeshcomDeviceCommand).toHaveBeenCalledTimes(2);
    expect(sendMeshcomDeviceCommand).toHaveBeenLastCalledWith(handle, '--info');

    // Second collect: more WiFi, then Call (incremental merge keeps prior lines).
    deviceLogHandler?.({
      source: 'meshcom-console',
      message: '[WIFI];event;disconnected;reason;202;ms;6384',
    });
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
    expect(sendMeshcomDeviceCommand.mock.calls.filter((c) => c[1] === '--info').length).toBe(2);
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('mcL1546'));
    warn.mockRestore();
  });

  it('warns when serial --info stays empty after budget and leaves complete false', async () => {
    const handle = makeSerialHandle();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const pending = refreshMeshcomDeviceSettings(handle, 'meshcom:test');
    await advanceSerialRefreshPastBudget();

    const snap = await pending;
    expect(snap.callsign).toBe('');
    expect(snap.complete).toBe(false);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining(
        'mcL1546 [refreshMeshcomDeviceSettings] serial --info still empty after budget',
      ),
    );
    warn.mockRestore();
  });

  it('logs a redacted sample when --info lines do not parse', async () => {
    const handle = makeSerialHandle();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const boot = `${'rst:0x1 '.repeat(40)}tail`;

    const pending = refreshMeshcomDeviceSettings(handle, 'meshcom:test');
    await vi.advanceTimersByTimeAsync(MESHCOM_SERIAL_POST_OPEN_SETTLE_MS);
    deviceLogHandler?.({
      source: 'meshcom-console',
      message: 'rst:0x10 (POWERON_RESET),boot:0x13',
    });
    deviceLogHandler?.({
      source: 'meshcom-console',
      message: '--passwd super-secret',
    });
    deviceLogHandler?.({
      source: 'meshcom-console',
      message: '--setpwd hunter2\nnext',
    });
    deviceLogHandler?.({
      source: 'meshcom-console',
      message: boot,
    });
    // First collect empties → mcL1545 with sample; then drain remaining budget.
    await vi.advanceTimersByTimeAsync(MESHCOM_SERIAL_INFO_COLLECT_MS);
    await vi.advanceTimersByTimeAsync(
      MESHCOM_SERIAL_INFO_BUDGET_MS + MESHCOM_SERIAL_INFO_COLLECT_MS + MESHCOM_SERIAL_WX_COLLECT_MS,
    );
    await pending;

    const warnings = warn.mock.calls.map((call) => String(call[0]));
    const first = warnings.find((line) => line.includes('mcL1545'));
    const second = warnings.find((line) => line.includes('mcL1546'));
    expect(first).toContain('POWERON_RESET');
    expect(first).toContain('--passwd [redacted]');
    expect(first).toContain('--setpwd [redacted]');
    expect(first).toContain('\\n');
    expect(first).not.toContain('super-secret');
    expect(first).not.toContain('hunter2');
    expect(first).not.toContain('tail');
    expect(second).toMatch(
      /mcL1546 \[refreshMeshcomDeviceSettings\] serial --info still empty after budget \(lines=\d+\)/,
    );
    warn.mockRestore();
  });

  it('does not start an --info collect the remaining budget cannot finish', async () => {
    const commandOverheadMs = 1;
    const restoreSend = sendMeshcomDeviceCommand.getMockImplementation();
    sendMeshcomDeviceCommand.mockImplementation(
      (_handle, command: string) =>
        new Promise((resolve) => {
          setTimeout(() => {
            resolve({ command });
          }, commandOverheadMs);
        }),
    );
    const handle = makeSerialHandle();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const pending = refreshMeshcomDeviceSettings(handle, 'meshcom:test');
      await vi.advanceTimersByTimeAsync(MESHCOM_SERIAL_POST_WAKE_PROBE_TIMEOUT_MS);

      let elapsed = 0;
      let collects = 0;
      while (MESHCOM_SERIAL_INFO_BUDGET_MS - elapsed >= MESHCOM_SERIAL_INFO_COLLECT_MS) {
        collects += 1;
        elapsed += MESHCOM_SERIAL_INFO_COLLECT_MS + commandOverheadMs;
      }
      const infoCalls = sendMeshcomDeviceCommand.mock.calls.filter((call) => call[1] === '--info');
      expect(infoCalls).toHaveLength(collects);
      expect(sendMeshcomDeviceCommand).toHaveBeenCalledWith(handle, '--wx');
      await pending;
    } finally {
      if (restoreSend) sendMeshcomDeviceCommand.mockImplementation(restoreSend);
      warn.mockRestore();
    }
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

  it('waits for a fresh fallback --info response after an earlier CONFFIN left complete true', async () => {
    const handle = {
      transport: 'ble',
      connection: { write: vi.fn().mockResolvedValue(undefined) },
      deviceSettings: { complete: true },
      deviceSettingsWaiters: [],
      mheardInFlight: null,
    } as unknown as MeshComDeviceHandle;

    const pending = refreshMeshcomDeviceSettings(handle, 'meshcom:test');
    await vi.advanceTimersByTimeAsync(0);

    expect(sendMeshcomDeviceCommand).toHaveBeenCalledWith(handle, '--info');
    expect(handle.deviceSettings.complete).toBe(false);
    expect(handle.deviceSettingsWaiters).toHaveLength(1);
    expect(handle.connection.write).not.toHaveBeenCalled();

    // Fallback response (TYP I + CONFFIN) arrives after the wait starts.
    handle.deviceSettings.call = 'N1BLE';
    handle.deviceSettings.complete = true;
    for (const done of handle.deviceSettingsWaiters.splice(0)) done();
    await vi.advanceTimersByTimeAsync(0);

    expect(handle.connection.write).toHaveBeenCalled();
    expect(sendMeshcomDeviceCommand).toHaveBeenCalledWith(handle, '--wx');
    await vi.advanceTimersByTimeAsync(MESHCOM_SERIAL_WX_COLLECT_MS);

    const snap = await pending;
    expect(snap.callsign).toBe('N1BLE');
    expect(snap.complete).toBe(true);
  });

  it('times out the fallback wait after resetting a stale complete flag', async () => {
    const handle = {
      transport: 'ble',
      connection: { write: vi.fn().mockResolvedValue(undefined) },
      deviceSettings: { complete: true },
      deviceSettingsWaiters: [],
      mheardInFlight: null,
    } as unknown as MeshComDeviceHandle;

    const pending = refreshMeshcomDeviceSettings(handle, 'meshcom:test');
    await vi.advanceTimersByTimeAsync(0);
    expect(handle.connection.write).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(MESHCOM_BLE_SETTINGS_WAIT_MS);
    expect(handle.connection.write).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(MESHCOM_SERIAL_WX_COLLECT_MS);
    await pending;
  });
});
