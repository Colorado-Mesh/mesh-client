export const SUPPORTED_LANGUAGES = [
  { code: 'en', label: 'English' },
  { code: 'es', label: 'Español' },
  { code: 'uk', label: 'Українська' },
  { code: 'de', label: 'Deutsch' },
  { code: 'zh', label: '中文' },
  { code: 'pt-BR', label: 'Português (Brasil)' },
  { code: 'fr', label: 'Français' },
  { code: 'it', label: 'Italiano' },
  { code: 'pl', label: 'Polski' },
  { code: 'cs', label: 'Čeština' },
  { code: 'ja', label: '日本語' },
  { code: 'ru', label: 'Русский' },
  { code: 'nl', label: 'Nederlands' },
  { code: 'ko', label: '한국어' },
  { code: 'tr', label: 'Türkçe' },
  { code: 'id', label: 'Bahasa Indonesia' },
] as const;

export type SupportedLocale = (typeof SUPPORTED_LANGUAGES)[number]['code'];

/** True when `value` is one of the selectable app locales. */
export function isSupportedLocale(value: unknown): value is SupportedLocale {
  return (
    typeof value === 'string' && SUPPORTED_LANGUAGES.some((language) => language.code === value)
  );
}

/**
 * Map a BCP-47 tag onto a shipped bundle code, or null when no bundle matches.
 * Exact codes win; otherwise base-language fallbacks apply (pt → pt-BR, zh-* → zh).
 */
export function normalizeLocaleTag(tag: unknown): SupportedLocale | null {
  if (typeof tag !== 'string' || !tag.trim()) return null;
  const normalized = tag.trim().replace(/_/g, '-');
  if (isSupportedLocale(normalized)) return normalized;

  const base = normalized.split('-')[0]?.toLowerCase() ?? '';
  if (base === 'pt') return 'pt-BR';
  if (base === 'zh') return 'zh';
  if (base === 'en') return 'en';

  const baseMatch = SUPPORTED_LANGUAGES.find((language) => language.code === base);
  if (baseMatch) return baseMatch.code;

  return null;
}

/**
 * First normalizable tag from `languages`, else English.
 * Defaults to `navigator.languages` when available.
 */
export function detectAppLocale(
  languages: readonly string[] = typeof navigator !== 'undefined'
    ? navigator.languages?.length
      ? [...navigator.languages]
      : navigator.language
        ? [navigator.language]
        : []
    : [],
): SupportedLocale {
  for (const tag of languages) {
    const normalized = normalizeLocaleTag(tag);
    if (normalized) return normalized;
  }
  return 'en';
}

/**
 * Resolve a persisted locale to a selectable app locale.
 * Unknown tags fall through to OS/browser detection when `languages` is supplied
 * (or navigator when omitted); otherwise English.
 */
export function resolveAppLocale(value: unknown, languages?: readonly string[]): SupportedLocale {
  const normalized = normalizeLocaleTag(value);
  if (normalized) return normalized;
  return detectAppLocale(languages);
}

/**
 * Language bases that use right-to-left script. Kept as plain tags (not
 * SupportedLocale) so RTL document plumbing works before ar/he ship as
 * selectable languages with translated bundles.
 */
const RTL_LANGUAGE_BASES = ['ar', 'he'] as const;

export type TextDirection = 'ltr' | 'rtl';

/** Base language subtag of a BCP-47 tag (`ar-EG` → `ar`). */
function baseLanguage(code: string): string {
  return code.split(/[-_]/)[0]?.toLowerCase() ?? '';
}

export function getTextDirection(code: string | null | undefined): TextDirection {
  if (!code) return 'ltr';
  const base = baseLanguage(code);
  return (RTL_LANGUAGE_BASES as readonly string[]).includes(base) ? 'rtl' : 'ltr';
}
