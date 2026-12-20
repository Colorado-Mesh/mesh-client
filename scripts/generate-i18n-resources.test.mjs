import fs from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  collectTranslationKeys,
  EN_PATH,
  GENERATED_PATH,
  renderI18nResourcesModule,
  withPluralBaseKeys,
} from './generate-i18n-resources.mjs';

describe('generate-i18n-resources', () => {
  it('collects dotted keys from nested English objects', () => {
    expect(
      collectTranslationKeys({
        common: { close: 'Close' },
        'odd-key': { nested: 'value' },
      }),
    ).toEqual(['common.close', 'odd-key.nested']);
  });

  it('adds plural base keys used by t(key, { count })', () => {
    expect(withPluralBaseKeys(['app.footerStats_one', 'app.footerStats_other'])).toEqual([
      'app.footerStats',
      'app.footerStats_one',
      'app.footerStats_other',
    ]);
  });

  it('emits single-quoted union members so Prettier does not rewrite the file', () => {
    const rendered = renderI18nResourcesModule({ common: { close: 'Close' } });
    expect(rendered).toContain("| 'common.close'");
    expect(rendered).not.toContain('| "common.close"');
  });

  it('keeps the committed generated module in sync with English', () => {
    const en = JSON.parse(fs.readFileSync(EN_PATH, 'utf8'));
    expect(fs.readFileSync(GENERATED_PATH, 'utf8')).toBe(renderI18nResourcesModule(en));
  });
});
