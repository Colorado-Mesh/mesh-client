import type { TFunction } from 'i18next';

/**
 * i18next 27 brands `TFunction`, and its overloads require the options object, so a
 * hand-written `(key, options?) => string` is no longer assignable to or from the
 * `t` returned by `useTranslation()`. Share one alias so helpers, components and
 * tests all take the real translator type.
 */
export type Translate = TFunction<'translation', undefined>;
