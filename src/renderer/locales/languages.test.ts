import { describe, expect, it } from 'vitest';

import {
  detectAppLocale,
  isSupportedLocale,
  normalizeLocaleTag,
  resolveAppLocale,
  SUPPORTED_LANGUAGES,
} from './languages';

describe('isSupportedLocale', () => {
  it.each(SUPPORTED_LANGUAGES.map((language) => language.code))(
    'accepts supported locale %s',
    (code) => {
      expect(isSupportedLocale(code)).toBe(true);
    },
  );

  it.each([undefined, null, '', 'ko-KR', 'en-US', 'ko_KR', 'xx', 42, {}, []] as const)(
    'rejects %j',
    (value) => {
      expect(isSupportedLocale(value)).toBe(false);
    },
  );
});

describe('normalizeLocaleTag', () => {
  it.each([
    ['en', 'en'],
    ['de', 'de'],
    ['ko', 'ko'],
    ['pt-BR', 'pt-BR'],
    ['ko-KR', 'ko'],
    ['de-AT', 'de'],
    ['uk-UA', 'uk'],
    ['es-MX', 'es'],
    ['pt', 'pt-BR'],
    ['pt-PT', 'pt-BR'],
    ['zh', 'zh'],
    ['zh-CN', 'zh'],
    ['en-US', 'en'],
    ['en-GB', 'en'],
  ] as const)('normalizes %s → %s', (input, expected) => {
    expect(normalizeLocaleTag(input)).toBe(expected);
  });

  it('returns null for unknown tags', () => {
    expect(normalizeLocaleTag('xx')).toBeNull();
    expect(normalizeLocaleTag('')).toBeNull();
    expect(normalizeLocaleTag(undefined)).toBeNull();
  });
});

describe('detectAppLocale', () => {
  it('picks the first normalizable language', () => {
    expect(detectAppLocale(['xx', 'de-AT', 'en'])).toBe('de');
  });

  it('falls back to English', () => {
    expect(detectAppLocale(['xx-YY'])).toBe('en');
    expect(detectAppLocale([])).toBe('en');
  });
});

describe('resolveAppLocale', () => {
  it.each(['en', 'de', 'ko', 'pt-BR'] as const)('keeps supported locale %s', (code) => {
    expect(resolveAppLocale(code)).toBe(code);
  });

  it('normalizes region tags when stored', () => {
    expect(resolveAppLocale('ko-KR')).toBe('ko');
    expect(resolveAppLocale('en-US')).toBe('en');
  });

  it('detects from injected languages when stored value is unknown', () => {
    expect(resolveAppLocale('xx', ['fr-FR'])).toBe('fr');
  });
});
