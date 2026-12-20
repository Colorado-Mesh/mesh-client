import type { AppTranslationKey } from './i18nResources.generated';

/**
 * Interpolation bag for `t()`. Existing call sites pass display strings for
 * `count` (for example `99+`); key existence is the typecheck, and `check:i18n`
 * still validates placeholders.
 */
export type TranslateOptions = object;

/**
 * App translator. i18next `TFunction` plus `CustomTypeOptions.resources` builds a
 * 10k-key overload set that crashes tsc, so call sites share this narrower type.
 * Runtime `t` from `useTranslation()` / `i18n.t` is structurally assignable.
 */
export type Translate = (key: AppTranslationKey, options?: TranslateOptions) => string;
