import { describe, expect, it } from 'vitest';

import { formatBytes, missingPackIds, parseSetupArgs } from './setup-translation-packs.mjs';

describe('parseSetupArgs', () => {
  it('defaults to a full download', () => {
    expect(parseSetupArgs([])).toEqual({ check: false, locales: null });
  });

  it('parses --check and both --locales forms', () => {
    expect(parseSetupArgs(['--check'])).toEqual({ check: true, locales: null });
    expect(parseSetupArgs(['--locales', 'de, fr'])).toEqual({
      check: false,
      locales: ['de', 'fr'],
    });
    expect(parseSetupArgs(['--locales=ja'])).toEqual({ check: false, locales: ['ja'] });
  });

  it('ignores a leading pnpm -- separator', () => {
    expect(parseSetupArgs(['--', '--check'])).toEqual({ check: true, locales: null });
  });

  it('fails closed on a missing --locales operand', () => {
    expect(() => parseSetupArgs(['--locales'])).toThrow(/comma-separated/);
    expect(() => parseSetupArgs(['--locales', '--check'])).toThrow(/comma-separated/);
    expect(() => parseSetupArgs(['--locales='])).toThrow(/comma-separated/);
  });

  it('rejects unknown arguments', () => {
    expect(() => parseSetupArgs(['--all'])).toThrow(/unknown argument/);
  });
});

describe('missingPackIds', () => {
  it('lists wanted ids that are not installed, in order', () => {
    expect(missingPackIds(['engine', 'en-de', 'en-fr'], ['en-de'])).toEqual(['engine', 'en-fr']);
    expect(missingPackIds(['engine'], ['engine'])).toEqual([]);
  });
});

describe('formatBytes', () => {
  it('formats megabytes and kilobytes', () => {
    expect(formatBytes(24 * 1024 * 1024)).toBe('24 MB');
    expect(formatBytes(350 * 1024)).toBe('350 KB');
    expect(formatBytes(1)).toBe('1 KB');
  });
});
