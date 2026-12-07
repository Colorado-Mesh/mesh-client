import type { FirmwareCheckResult } from './firmwareCheck';

/**
 * Badge count for the Connection tab: 1 while a firmware release is available that the user has
 * neither dismissed nor opened Connection for. `supported` is `capabilities.hasFirmwareUpdateCheck`
 * (never a protocol id), so Reticulum, which has no firmware check, never shows it.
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
