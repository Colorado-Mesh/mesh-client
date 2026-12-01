// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';

import { APP_SETTINGS_STORAGE_KEY } from '../appSettingsStorage';
import {
  getReachCheckCodePrefixes,
  getReachCheckCodePrefixText,
  readReachCheckCodePrefixesInput,
  setReachCheckCodePrefixes,
} from './reachCheckCodePrefix';

afterEach(() => {
  localStorage.clear();
});

describe('readReachCheckCodePrefixesInput', () => {
  it('defaults blank input to MHC', () => {
    expect(readReachCheckCodePrefixesInput('   ')).toEqual({
      ok: true,
      prefixes: ['MHC'],
      text: 'MHC',
    });
  });

  it('normalizes, de-duplicates and keeps input order', () => {
    expect(readReachCheckCodePrefixesInput(' cm, mhc ,cm,')).toEqual({
      ok: true,
      prefixes: ['CM', 'MHC'],
      text: 'CM, MHC',
    });
  });

  it.each(['TOOLONG99', 'CM-', 'C M'])('refuses %j', (raw) => {
    expect(readReachCheckCodePrefixesInput(raw)).toEqual({ ok: false, error: 'invalid' });
  });
});

describe('saved reach check code prefixes', () => {
  it('defaults to MHC when nothing is saved', () => {
    expect(getReachCheckCodePrefixes()).toEqual(['MHC']);
    expect(getReachCheckCodePrefixText()).toBe('MHC');
  });

  it('saves a normalized list and reads it back', () => {
    expect(setReachCheckCodePrefixes('mhc, cm')).toBe(true);
    expect(getReachCheckCodePrefixes()).toEqual(['MHC', 'CM']);
    expect(getReachCheckCodePrefixText()).toBe('MHC, CM');
    expect(
      (
        JSON.parse(localStorage.getItem(APP_SETTINGS_STORAGE_KEY) ?? '{}') as Record<
          string,
          unknown
        >
      ).meshcoreReachCheckCodePrefix,
    ).toBe('MHC, CM');
  });

  it('falls back to MHC for a saved value that is not a valid list', () => {
    localStorage.setItem(
      APP_SETTINGS_STORAGE_KEY,
      JSON.stringify({ meshcoreReachCheckCodePrefix: 'TOOLONG99' }),
    );
    expect(getReachCheckCodePrefixes()).toEqual(['MHC']);
    expect(getReachCheckCodePrefixText()).toBe('MHC');
  });

  it('refuses to save an invalid list', () => {
    expect(setReachCheckCodePrefixes('TOOLONG99')).toBe(false);
    expect(getReachCheckCodePrefixText()).toBe('MHC');
  });
});
