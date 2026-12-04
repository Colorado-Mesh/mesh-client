import { removeRendererStorageItem } from '@/renderer/lib/rendererStorage';

import { withTimeout } from '../../shared/withTimeout';
import { errLikeToLogString } from './errLikeToLogString';
import { loadSerialDeassertControlLines } from './serialControlLinesPref';
import {
  getPortSignature,
  LAST_SERIAL_PORT_KEY,
  LAST_SERIAL_PORT_SIGNATURE_KEY,
  loadLastSerialPortId,
  loadLastSerialPortSignature,
  signaturesEqual,
} from './serialPortSignature';

/** Match Meshtastic initial connect timeout in connection.ts */
export const SERIAL_OPEN_TIMEOUT_MS = 15_000;

/** Shared serial silence thresholds (Meshtastic + MeshCore + MeshCom watchdog). */
export const SERIAL_STALE_THRESHOLD_MS = 120_000;
export const SERIAL_DEAD_THRESHOLD_MS = 180_000;
export const SERIAL_WATCHDOG_INTERVAL_MS = 15_000;
/** After OS wake, require a delivery probe or treat silence as dead sooner than the normal dead floor. */
export const SERIAL_POST_WAKE_PROBE_TIMEOUT_MS = 10_000;
export const SERIAL_POST_WAKE_DEAD_THRESHOLD_MS = 30_000;

/** Silicon Labs CP210x / CP2102 / CP2105 USB-UART bridge (Spec5 Copilot, many Heltec USB links). */
export const SILABS_USB_VENDOR_ID = 0x10c4;

/**
 * Windows CP210x drivers assert DTR/RTS on open, which can hold an ESP32 in
 * reset. Deassert only on Windows, only when the user preference is on (default), and only for
 * Silicon Labs VID `0x10C4`; other USB IDs keep today's open behavior (missing VID → no-op).
 * Soft-catch hosts that reject control lines.
 */
export async function deassertSerialControlLines(port: SerialPort): Promise<void> {
  // OS-specific: the DTR/RTS deassert is for the Windows CP210x driver (#1602). On Linux it
  // resets Heltec V3 / ESP32 boards on connect (#1651), so Linux and macOS leave the lines alone.
  if (window.electronAPI.getPlatform() !== 'win32') return;
  if (!loadSerialDeassertControlLines()) return;
  let usbVendorId: number | undefined;
  try {
    usbVendorId = port.getInfo().usbVendorId;
  } catch (e: unknown) {
    console.debug('[serialPortRecovery] getInfo for DTR gate ' + errLikeToLogString(e));
    return;
  }
  if (usbVendorId !== SILABS_USB_VENDOR_ID) return;
  if (typeof port.setSignals !== 'function') return;
  try {
    // Best-effort: open timeouts do not cover this step; bound so a stalled host cannot hang connect.
    await withTimeout(
      port.setSignals({ dataTerminalReady: false, requestToSend: false }),
      SERIAL_OPEN_TIMEOUT_MS,
      'Serial DTR/RTS deassert',
    );
  } catch (e: unknown) {
    console.debug('[serialPortRecovery] setSignals DTR/RTS deassert ' + errLikeToLogString(e));
  }
}

/** Best-effort cancel/abort of Web Serial streams, then close (orphaned locks). */
export async function closeSerialPortIfOpen(port: SerialPort): Promise<void> {
  if (!port.readable && !port.writable) return;
  const readable = port.readable;
  if (readable && typeof readable.cancel === 'function') {
    try {
      await readable.cancel();
    } catch (e) {
      console.debug(
        `[connection] closeSerialPortIfOpen readable.cancel ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }
  const writable = port.writable;
  if (writable && typeof writable.abort === 'function') {
    try {
      await writable.abort();
    } catch (e) {
      console.debug(
        `[connection] closeSerialPortIfOpen writable.abort ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }
  try {
    await port.close();
  } catch (e) {
    console.debug(
      `[connection] closeSerialPortIfOpen ${e instanceof Error ? e.message : String(e)}`,
    );
  }
}

export function withSerialTransportTimeout<T>(promise: Promise<T>, label: string): Promise<T> {
  return withTimeout(promise, SERIAL_OPEN_TIMEOUT_MS, label, (value) => {
    const transport = value as { disconnect?: () => Promise<void> };
    if (typeof transport.disconnect === 'function') {
      return transport.disconnect();
    }
    return undefined;
  });
}

export async function openSerialPortWithTimeout(
  port: SerialPort,
  baudRate: number,
  label = 'Serial port open',
): Promise<void> {
  // If open() finishes after the timeout, streams exist and closeSerialPortIfOpen
  // can release the lock. Closing at timeout time no-ops because streams are still null.
  await withTimeout(port.open({ baudRate }), SERIAL_OPEN_TIMEOUT_MS, label, () =>
    closeSerialPortIfOpen(port),
  );
  await deassertSerialControlLines(port);
}

/** Revoke Web Serial permission for a stale port; best-effort when API is absent. */
export async function forgetGrantedSerialPortBestEffort(port: SerialPort | null): Promise<void> {
  if (!port) return;
  const portWithForget = port as SerialPort & { forget?: () => Promise<void> };
  if (typeof portWithForget.forget !== 'function') {
    console.debug('[serialPortRecovery] SerialPort.forget not supported — skipping');
    return;
  }
  try {
    await portWithForget.forget();
    console.debug('[serialPortRecovery] forgot serial port permission');
  } catch (e) {
    console.warn(
      `mcL1140 [serialPortRecovery] forget failed ${e instanceof Error ? e.message : String(e)}`,
    );
  }
}

export async function escalateSerialReconnectExhaustion(
  port: SerialPort | null | undefined,
  opts?: { forgetPort?: boolean },
): Promise<void> {
  // When post-exhaustion rediscovery will poll getPorts(), skip forget so Chromium
  // keeps the grant and the radio can reappear after USB re-enumeration.
  if (opts?.forgetPort !== false) {
    await forgetGrantedSerialPortBestEffort(port ?? null);
  }
  clearPersistedSerialPortIdentity();
}

export function clearPersistedSerialPortIdentity(): void {
  try {
    removeRendererStorageItem(LAST_SERIAL_PORT_KEY);
    removeRendererStorageItem(LAST_SERIAL_PORT_SIGNATURE_KEY);
  } catch (e: unknown) {
    console.debug('[renderer/lib/serialPortRecovery] catch:', e);
  }
}

export function serialPortMatchesPersistedIdentity(port: SerialPort): boolean {
  const portId = (port as SerialPort & { portId?: string }).portId;
  const lastPortId = loadLastSerialPortId();
  if (lastPortId && portId && portId === lastPortId) return true;
  const lastSignature = loadLastSerialPortSignature();
  if (lastSignature && signaturesEqual(lastSignature, getPortSignature(port))) return true;
  return false;
}

export type SerialServiceDisconnectHandler = (port: SerialPort) => void;

/**
 * Listen for any granted port disconnect at the Serial service level.
 * Returns cleanup; no-op when Web Serial is unavailable.
 */
export function attachSerialServiceDisconnectListener(
  onPortDisconnected: SerialServiceDisconnectHandler,
): () => void {
  const serial = navigator.serial;
  if (!serial || typeof serial.addEventListener !== 'function') {
    return () => {};
  }

  const handler = (event: Event) => {
    const target = event.target;
    if (!target || typeof (target as SerialPort).close !== 'function') return;
    onPortDisconnected(target as SerialPort);
  };

  serial.addEventListener('disconnect', handler);
  return () => {
    serial.removeEventListener('disconnect', handler);
  };
}
