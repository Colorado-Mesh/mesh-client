import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { resetUpdateManifestCacheForTests } from './loadUpdateManifest';

const SOURCE = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), 'loadUpdateManifest.ts'),
  'utf8',
);

describe('loadUpdateManifest', () => {
  it('loads the production sibling chunk and exposes a test cache reset', () => {
    expect(SOURCE).toContain("path.join(__dirname, 'update-manifest.js')");
    expect(SOURCE).toContain('loadVerifiedUpdateManifestViaSibling');
    expect(SOURCE).toContain('advanceUpdateManifestWatermarkViaSibling');
    expect(SOURCE).toContain('requireManifestForDownloadViaSibling');
    expect(SOURCE).toContain('verifyDownloadedUpdateForVersionViaSibling');
    expect(SOURCE).toContain('resetUpdateManifestCacheForTests');
    expect(() => {
      resetUpdateManifestCacheForTests();
    }).not.toThrow();
  });
});
