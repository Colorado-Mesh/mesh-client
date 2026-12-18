import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { resetUpdaterLoaderCacheForTests } from './loadUpdater';

const SOURCE = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), 'loadUpdater.ts'),
  'utf8',
);

describe('loadUpdater', () => {
  it('loads the production sibling chunk and exposes a test cache reset', () => {
    expect(SOURCE).toContain("path.join(__dirname, 'updater.js')");
    expect(SOURCE).toContain('configureUpdaterRuntime');
    expect(SOURCE).toContain('getCheckNowFromMenu');
    expect(SOURCE).toContain('initUpdater');
    expect(SOURCE).toContain('resetUpdaterLoaderCacheForTests');
    expect(() => {
      resetUpdaterLoaderCacheForTests();
    }).not.toThrow();
  });
});
