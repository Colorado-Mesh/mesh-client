import type { AppTranslationKey } from './i18nResources.generated';
import type { Translate, TranslateOptions } from './translateTypes';

export type { AppTranslationKey };

/** Brand a runtime-composed key so a typed translator can accept it. */
export function asAppTranslationKey(key: string): AppTranslationKey {
  return key as AppTranslationKey;
}

/** Translate a key composed from a registered dynamic prefix. */
export function tDynamic(t: Translate, key: string, options?: TranslateOptions): string {
  return options === undefined ? t(asAppTranslationKey(key)) : t(asAppTranslationKey(key), options);
}
