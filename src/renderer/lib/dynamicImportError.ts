/**
 * Dynamic `import()` failures that mean the renderer asked for a chunk URL that the
 * currently installed/built assets no longer provide (for example, after a rebuild
 * while an Electron window stayed open, or an in-place app update).
 *
 * Retrying the same import cannot recover because the hashed URL is gone; a full
 * page reload fetches the current `index.html` and its chunk manifest instead.
 */
const DYNAMIC_IMPORT_ERROR_FRAGMENTS = [
  'failed to fetch dynamically imported module',
  'error loading dynamically imported module',
  'importing a module script failed',
  'chunkloaderror',
  'loading chunk',
];

export function isDynamicImportLoadError(error: unknown): boolean {
  const message =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : typeof (error as { message?: unknown } | null)?.message === 'string'
          ? (error as { message: string }).message
          : '';
  const lower = message.toLowerCase();
  return DYNAMIC_IMPORT_ERROR_FRAGMENTS.some((fragment) => lower.includes(fragment));
}
