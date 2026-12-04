// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';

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
});
