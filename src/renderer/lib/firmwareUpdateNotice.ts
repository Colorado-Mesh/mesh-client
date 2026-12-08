import type { FirmwareCheckResult } from './firmwareCheck';

/**
 * Badge count for the Connection tab / Device firmware triangle: 1 while a firmware release is
 * available that the user has not explicitly dismissed (toast action). Visiting Connection alone
 * does not clear it. `supported` is `capabilities.hasFirmwareUpdateCheck` (never a protocol id),
 * so Reticulum, which has no firmware check, never shows it.
 */
export function firmwareUpdateNoticeCount(opts: {
  supported: boolean;
  result: FirmwareCheckResult | undefined;
  dismissedVersion: string | null;
}): number {
  const { supported, result, dismissedVersion } = opts;
  if (!supported || result?.phase !== 'update-available') return 0;
  if (result.latestVersion == null || result.latestVersion === '') return 0;
  return dismissedVersion === result.latestVersion ? 0 : 1;
}
