import type { i18n as I18nInstance } from 'i18next';

import type { Translate } from './lib/translateTypes';

declare module 'i18next' {
  interface i18n {
    t: Translate;
  }
}

declare module 'react-i18next' {
  export function useTranslation(): {
    t: Translate;
    i18n: I18nInstance;
    ready: boolean;
  };
}
