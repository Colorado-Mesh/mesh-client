import { createRequire } from 'node:module';
import path from 'node:path';

import type * as CrashReportBundleModule from './crash-report-bundle';
import * as crashReportBundleImpl from './crash-report-bundle';

const requireFromHere = createRequire(__filename);

export type CrashReportBundleApi = Pick<
  typeof CrashReportBundleModule,
  | 'buildCrashReportUrlFromPrepared'
  | 'collectRuntimeSnapshot'
  | 'createCrashReportBundleSync'
  | 'describeCrashNotice'
  | 'describeReportContents'
  | 'extractRecentLogLinesFromMemory'
>;

let cached: CrashReportBundleApi | undefined;

/**
 * Production loads sibling `crash-report-bundle.js` (out of measured main `index.js` budget).
 * Vitest uses the static TypeScript import; `process.env.VITEST` is defined away in prod esbuild
 * so the static import is tree-shaken out of `index.js`.
 */
export function loadCrashReportBundle(): CrashReportBundleApi {
  if (cached) return cached;
  if (process.env.VITEST) {
    cached = crashReportBundleImpl;
    return cached;
  }
  cached = requireFromHere(path.join(__dirname, 'crash-report-bundle.js')) as CrashReportBundleApi;
  return cached;
}

/** @internal */
export function resetCrashReportBundleCacheForTests(): void {
  cached = undefined;
}
