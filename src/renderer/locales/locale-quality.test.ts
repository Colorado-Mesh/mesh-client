import { execFileSync } from 'child_process';
import { readdirSync, readFileSync } from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';

const LOCALES_DIR = import.meta.dirname ?? __dirname;
const LOCALES = readdirSync(LOCALES_DIR, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);

describe('locale translation files', () => {
  it('passes check:i18n (keys, no CAT/XML artifacts, placeholder parity vs English)', () => {
    const projectRoot = path.resolve(LOCALES_DIR, '..', '..', '..');
    const output = execFileSync('node', [path.join(projectRoot, 'scripts', 'check-i18n.mjs')], {
      encoding: 'utf8',
      stdio: 'pipe',
      cwd: projectRoot,
    });
    expect(output).toContain('check:i18n passed');
    // Runs the whole i18n checker in a child process (about 5 s alone), so the 5 s default
    // fails under the load of a full test run.
  }, 30_000);

  it.each(LOCALES)(
    'names a packet feed the same way on its row and in its heading (%s)',
    (locale) => {
      const { meshcoreFeeds } =
        (
          JSON.parse(readFileSync(path.join(LOCALES_DIR, locale, 'translation.json'), 'utf8')) as {
            connectionPanel?: { meshcoreFeeds?: { roleFeed?: unknown; advancedTitle?: unknown } };
          }
        ).connectionPanel ?? {};
      // check:i18n reports missing keys in a locale as warnings (rate limits can leave gaps);
      // this assertion only applies when both strings are present.
      if (
        typeof meshcoreFeeds?.roleFeed !== 'string' ||
        typeof meshcoreFeeds?.advancedTitle !== 'string'
      ) {
        return;
      }
      expect(meshcoreFeeds.advancedTitle.toLowerCase()).toContain(
        meshcoreFeeds.roleFeed.toLowerCase(),
      );
    },
  );
});
