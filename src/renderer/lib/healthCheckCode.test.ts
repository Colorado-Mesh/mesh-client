// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';

import { APP_SETTINGS_STORAGE_KEY } from './appSettingsStorage';
import { parseHealthCheckCode } from './healthCheckCode';

afterEach(() => {
  localStorage.clear();
});

describe('parseHealthCheckCode', () => {
  it.each([
    ['MHC-BBFDA0', 'MHC-BBFDA0'],
    ['MHC-3163e6', 'MHC-3163E6'],
    ['  mhc-298b99 ', 'MHC-298B99'],
    ['MHC-80BA4C', 'MHC-80BA4C'],
    ['MHC-0123456789ABCDEF', 'MHC-0123456789ABCDEF'],
  ])('parses default-prefix %j', (text, code) => {
    expect(parseHealthCheckCode(text)).toBe(code);
  });

  it.each([
    'MHC-12345',
    `MHC-${'A'.repeat(17)}`,
    'MHC-GGGGGG',
    'see MHC-ABCDEF',
    'MHC-ABCDEF thanks',
    'ABCDEFGHI-1A2B3C',
    '',
  ])('rejects %j', (text) => {
    expect(parseHealthCheckCode(text)).toBeNull();
  });

  it('parses a community prefix when it is configured', () => {
    expect(parseHealthCheckCode('CM-AF2F88', ['MHC', 'CM'])).toBe('CM-AF2F88');
    expect(parseHealthCheckCode('CM-FE2FF8514BB6E5E6', ['CM'])).toBe('CM-FE2FF8514BB6E5E6');
  });

  it('is case-insensitive for text and configured prefixes', () => {
    expect(parseHealthCheckCode('cm-af2f88', ['cm'])).toBe('CM-AF2F88');
  });

  it('rejects a prefix the user has not configured', () => {
    expect(parseHealthCheckCode('CM-AF2F88', ['MHC'])).toBeNull();
    expect(parseHealthCheckCode('MHC-80BA4C', ['CM'])).toBeNull();
  });

  it('uses the saved prefix list when no prefixes are passed', () => {
    localStorage.setItem(
      APP_SETTINGS_STORAGE_KEY,
      JSON.stringify({ meshcoreReachCheckCodePrefix: 'MHC, CM' }),
    );
    expect(parseHealthCheckCode('CM-AF2F88')).toBe('CM-AF2F88');
    expect(parseHealthCheckCode('MHC-80BA4C')).toBe('MHC-80BA4C');
  });
});
