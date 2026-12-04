// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  loadSerialDeassertControlLines,
  saveSerialDeassertControlLines,
  SERIAL_DEASSERT_CONTROL_LINES_KEY,
} from './serialControlLinesPref';

describe('serialControlLinesPref', () => {
  afterEach(() => {
    localStorage.removeItem(SERIAL_DEASSERT_CONTROL_LINES_KEY);
  });

  it('defaults to on', () => {
    expect(loadSerialDeassertControlLines()).toBe(true);
  });

  it('round-trips off and on', () => {
    saveSerialDeassertControlLines(false);
    expect(localStorage.getItem(SERIAL_DEASSERT_CONTROL_LINES_KEY)).toBe('0');
    expect(loadSerialDeassertControlLines()).toBe(false);
    saveSerialDeassertControlLines(true);
    expect(loadSerialDeassertControlLines()).toBe(true);
  });

  it('returns false and keeps the stored value when storage throws', () => {
    saveSerialDeassertControlLines(true);
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('quota', 'QuotaExceededError');
    });
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    try {
      expect(saveSerialDeassertControlLines(false)).toBe(false);
      expect(loadSerialDeassertControlLines()).toBe(true);
    } finally {
      setItem.mockRestore();
      debug.mockRestore();
    }
  });
});
