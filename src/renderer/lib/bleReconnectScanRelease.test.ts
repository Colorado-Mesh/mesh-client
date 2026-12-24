// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { REGISTERED_MESH_PROTOCOLS } from '../../shared/meshProtocol';
import { connectGattWithScanBusyRetry, startGattScanningWithRetry } from './bleReconnectHelper';

/**
 * Event-driven BLE coexistence: a busy-retrying reconnect must wake when the main process reports
 * the adapter was released, instead of sleeping out its full retry interval.
 */
describe('BLE scan_busy retry wakes on adapter release', () => {
  let releaseListener: ((payload: { reason: string }) => void) | null = null;
  const RETRY_INTERVAL_MS = 60_000;

  beforeEach(() => {
    releaseListener = null;
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: {
        onBleCoexistenceReleased: vi.fn((cb: (payload: { reason: string }) => void) => {
          releaseListener = cb;
          return () => {
            releaseListener = null;
          };
        }),
      },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    Reflect.deleteProperty(window, 'electronAPI');
  });

  it.each([...REGISTERED_MESH_PROTOCOLS])(
    'startGattScanning retry for %s resumes right after release',
    async (protocol) => {
      const startGattScanning = vi
        .fn()
        .mockResolvedValueOnce({ ok: false, code: 'scan_busy', owner: 'reticulum' })
        .mockResolvedValueOnce({ ok: true });
      Object.assign(window.electronAPI, { startGattScanning });

      const pending = startGattScanningWithRetry(protocol, {
        retryIntervalMs: RETRY_INTERVAL_MS,
        maxWaitMs: RETRY_INTERVAL_MS * 3,
      });
      await vi.waitFor(() => {
        expect(releaseListener).not.toBeNull();
      });
      releaseListener?.({ reason: 'scan' });

      await expect(pending).resolves.toBeUndefined();
      expect(startGattScanning).toHaveBeenCalledTimes(2);
    },
  );

  it('connectGatt retry resumes right after release (not after the full interval)', async () => {
    const connectGatt = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, code: 'scan_busy', error: 'scan busy' })
      .mockResolvedValueOnce({ ok: true });
    Object.assign(window.electronAPI, { connectGatt });

    const pending = connectGattWithScanBusyRetry('meshcom', 'AA:BB:CC:DD:EE:FF', {
      retryIntervalMs: RETRY_INTERVAL_MS,
      maxWaitMs: RETRY_INTERVAL_MS * 3,
    });
    await vi.waitFor(() => {
      expect(releaseListener).not.toBeNull();
    });
    releaseListener?.({ reason: 'rnode-bond-recovery' });

    await expect(pending).resolves.toBeUndefined();
    expect(connectGatt).toHaveBeenCalledTimes(2);
  });

  it('does not retry back to back when another loop releases the adapter at once', async () => {
    vi.useFakeTimers();
    try {
      const startGattScanning = vi
        .fn()
        .mockResolvedValueOnce({ ok: false, code: 'scan_busy', owner: 'meshtastic' })
        .mockResolvedValueOnce({ ok: true });
      Object.assign(window.electronAPI, { startGattScanning });

      const pending = startGattScanningWithRetry('meshtastic', {
        retryIntervalMs: 5_000,
        maxWaitMs: 60_000,
      });
      await vi.advanceTimersByTimeAsync(0);
      releaseListener?.({ reason: 'scan' });
      await vi.advanceTimersByTimeAsync(99);
      expect(startGattScanning).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      await expect(pending).resolves.toBeUndefined();
      expect(startGattScanning).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('still retries on the interval when no release arrives', async () => {
    vi.useFakeTimers();
    try {
      const startGattScanning = vi
        .fn()
        .mockResolvedValueOnce({ ok: false, code: 'scan_busy', owner: 'reticulum' })
        .mockResolvedValueOnce({ ok: true });
      Object.assign(window.electronAPI, { startGattScanning });

      const pending = startGattScanningWithRetry('meshtastic', {
        retryIntervalMs: 5_000,
        maxWaitMs: 60_000,
      });
      await vi.advanceTimersByTimeAsync(4_999);
      expect(startGattScanning).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      await expect(pending).resolves.toBeUndefined();
      expect(startGattScanning).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
