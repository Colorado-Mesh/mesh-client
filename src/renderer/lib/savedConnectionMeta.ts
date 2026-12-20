import { formatRelativeOrIsoDate } from './formatRelativeOrIsoDate';
import type { Translate } from './translateTypes';
import type { ConnectionType } from './types';

export interface SavedConnectionMetaInput {
  type: ConnectionType;
  lastUsedAt: number;
  /** Last known BLE host RSSI (dBm). Shown for BLE rows only. */
  bleRssi?: number;
  usbVendorId?: number;
  usbProductId?: number;
  /** Radio hardware model captured at the last successful configure. */
  manufacturerModel?: string;
}

function hex4(value: number): string {
  return value.toString(16).padStart(4, '0');
}

function isUsbId(value: number | undefined): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 0xffff;
}

/**
 * Secondary detail parts for a Saved devices row, in display order: hardware model, USB identity
 * (serial only), last BLE signal (BLE only), then last-used time. Empty parts are dropped so a row
 * with no extra data stays compact.
 */
export function savedConnectionMetaParts(entry: SavedConnectionMetaInput, t: Translate): string[] {
  const parts: string[] = [];
  const model = entry.manufacturerModel?.trim();
  if (model) parts.push(model);
  if (entry.type === 'serial' && isUsbId(entry.usbVendorId) && isUsbId(entry.usbProductId)) {
    parts.push(
      t('connectionPanel.savedDevicesUsb', {
        vid: hex4(entry.usbVendorId),
        pid: hex4(entry.usbProductId),
      }),
    );
  }
  if (entry.type === 'ble' && entry.bleRssi != null && Number.isFinite(entry.bleRssi)) {
    parts.push(t('connectionPanel.savedDevicesRssi', { rssi: Math.round(entry.bleRssi) }));
  }
  if (entry.lastUsedAt > 0) {
    parts.push(
      t('connectionPanel.savedDevicesLastUsed', {
        when: formatRelativeOrIsoDate(entry.lastUsedAt, t),
      }),
    );
  }
  return parts;
}
