import { setRendererStorageItem } from '@/renderer/lib/rendererStorage';

import { logCaughtDebug } from './caughtErrorPolicy';

/**
 * Windows-only user preference: deassert DTR/RTS on Silicon Labs CP210x USB serial ports after
 * open (see `deassertSerialControlLines`). Default on; users who cannot connect can turn it off
 * in the Connection panel.
 */
export const SERIAL_DEASSERT_CONTROL_LINES_KEY = 'mesh-client:serialDeassertControlLines';

export function loadSerialDeassertControlLines(): boolean {
  try {
    return localStorage.getItem(SERIAL_DEASSERT_CONTROL_LINES_KEY) !== '0';
  } catch (e: unknown) {
    logCaughtDebug('serialControlLinesPref', e);
    return true;
  }
}

/** Returns false when the preference could not be stored (e.g. localStorage quota). */
export function saveSerialDeassertControlLines(enabled: boolean): boolean {
  try {
    setRendererStorageItem(SERIAL_DEASSERT_CONTROL_LINES_KEY, enabled ? '1' : '0');
    return true;
  } catch (e: unknown) {
    logCaughtDebug('serialControlLinesPref save', e);
    return false;
  }
}
