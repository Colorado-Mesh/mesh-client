import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { savedConnectionMetaParts } from './savedConnectionMeta';
import type { Translate } from './translateTypes';

const t = ((key: string, opts?: Record<string, unknown>) =>
  opts ? `${key}:${JSON.stringify(opts)}` : key) as unknown as Translate;

describe('savedConnectionMetaParts', () => {
  const NOW = new Date('2026-12-06T12:00:00Z').getTime();
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows model, USB id, and last used for a serial row', () => {
    const parts = savedConnectionMetaParts(
      {
        type: 'serial',
        lastUsedAt: NOW - 5 * 60_000,
        manufacturerModel: ' T-Beam ',
        usbVendorId: 0x10c4,
        usbProductId: 0xea60,
        bleRssi: -50,
      },
      t,
    );
    expect(parts).toEqual([
      'T-Beam',
      'connectionPanel.savedDevicesUsb:{"vid":"10c4","pid":"ea60"}',
      'connectionPanel.savedDevicesLastUsed:{"when":"common.minutesAgo:{\\"count\\":5}"}',
    ]);
  });

  it('shows last RSSI only for BLE rows and never USB ids', () => {
    const parts = savedConnectionMetaParts(
      { type: 'ble', lastUsedAt: NOW, bleRssi: -62.4, usbVendorId: 1, usbProductId: 2 },
      t,
    );
    expect(parts).toContain('connectionPanel.savedDevicesRssi:{"rssi":-62}');
    expect(parts.some((p) => p.includes('savedDevicesUsb'))).toBe(false);
  });

  it.each(['tcp', 'http', 'udp', 'netconsole'] as const)(
    'omits RSSI and USB for %s rows',
    (type) => {
      const parts = savedConnectionMetaParts(
        { type, lastUsedAt: NOW, bleRssi: -40, usbVendorId: 1, usbProductId: 2 },
        t,
      );
      expect(parts.some((p) => p.includes('Rssi') || p.includes('Usb'))).toBe(false);
    },
  );

  it('drops out-of-range USB ids, blank models, and a missing last-used time', () => {
    expect(
      savedConnectionMetaParts(
        {
          type: 'serial',
          lastUsedAt: 0,
          manufacturerModel: '   ',
          usbVendorId: 0x1_0000,
          usbProductId: 1,
        },
        t,
      ),
    ).toEqual([]);
  });
});
