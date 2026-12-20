import { createInstance } from 'i18next';
import { beforeAll, describe, expect, it } from 'vitest';

import en from '../locales/en/translation.json';
import { asAppTranslationKey, tDynamic } from './i18nKeys';
import type { Translate } from './translateTypes';

const i18n = createInstance();

beforeAll(async () => {
  await i18n.init({ lng: 'en', resources: { en: { translation: en } } });
});

const translate = ((key: string, options?: Record<string, unknown>) =>
  options === undefined ? i18n.t(key) : i18n.t(key, options)) as Translate;

describe('typed i18n keys', () => {
  it('rejects a missing key at the translator boundary', () => {
    expect(translate('chatPanel.sendFailed')).toBe(i18n.t('chatPanel.sendFailed'));
    // @ts-expect-error missing English keys are not AppTranslationKey
    translate('not.a.real.translation.key');
  });

  it('resolves a registered dynamic prefix', () => {
    expect(tDynamic(translate, 'rrc.status.connecting')).toBe(i18n.t('rrc.status.connecting'));
    expect(translate(asAppTranslationKey('rrc.status.connecting'))).toBe('Connecting…');
  });
});
