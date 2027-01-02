import { describe, expect, it } from 'vitest';

import { isDynamicImportLoadError } from './dynamicImportError';

describe('isDynamicImportLoadError', () => {
  it.each([
    'Failed to fetch dynamically imported module: mesh-client://renderer/assets/AppAboutSection-Cqr-mDZk.js',
    'error loading dynamically imported module: http://localhost:5173/src/Foo.tsx',
    'Importing a module script failed.',
    'ChunkLoadError: Loading chunk 12 failed.',
  ])('recognizes browser chunk-load failure %s', (message) => {
    expect(isDynamicImportLoadError(new Error(message))).toBe(true);
  });

  it('accepts string and error-like inputs', () => {
    expect(isDynamicImportLoadError('failed to fetch dynamically imported module')).toBe(true);
    expect(
      isDynamicImportLoadError({
        message: 'Failed to fetch dynamically imported module: foo.js',
      }),
    ).toBe(true);
  });

  it.each([
    new Error('transient component failure'),
    new Error(''),
    'plain string failure',
    null,
    undefined,
    {},
  ])('rejects unrelated failure %j', (error) => {
    expect(isDynamicImportLoadError(error)).toBe(false);
  });
});
