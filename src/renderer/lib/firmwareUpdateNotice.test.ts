import { describe, expect, it } from 'vitest';

import type { FirmwareCheckResult } from './firmwareCheck';
import { firmwareUpdateNoticeCount } from './firmwareUpdateNotice';
import {
  MESHCOM_CAPABILITIES,
  MESHCORE_CAPABILITIES,
  MESHTASTIC_CAPABILITIES,
  RETICULUM_CAPABILITIES,
} from './radio/BaseRadioProvider';

const AVAILABLE: FirmwareCheckResult = { phase: 'update-available', latestVersion: '2.7.0' };

describe('firmwareUpdateNoticeCount', () => {
  it.each([
    ['meshtastic', MESHTASTIC_CAPABILITIES, 1],
    ['meshcore', MESHCORE_CAPABILITIES, 1],
    ['meshcom', MESHCOM_CAPABILITIES, 1],
    ['reticulum', RETICULUM_CAPABILITIES, 0],
  ] as const)('%s: follows hasFirmwareUpdateCheck', (_protocol, capabilities, expected) => {
    expect(
      firmwareUpdateNoticeCount({
        supported: capabilities.hasFirmwareUpdateCheck,
        result: AVAILABLE,
        dismissedVersion: null,
      }),
    ).toBe(expected);
  });

  it.each<FirmwareCheckResult['phase']>(['idle', 'checking', 'up-to-date', 'error'])(
    'is 0 for phase %s',
    (phase) => {
      expect(
        firmwareUpdateNoticeCount({
          supported: true,
          result: { phase, latestVersion: '2.7.0' },
          dismissedVersion: null,
        }),
      ).toBe(0);
    },
  );

  it('is 0 without a result or a version', () => {
    expect(
      firmwareUpdateNoticeCount({ supported: true, result: undefined, dismissedVersion: null }),
    ).toBe(0);
    expect(
      firmwareUpdateNoticeCount({
        supported: true,
        result: { phase: 'update-available' },
        dismissedVersion: null,
      }),
    ).toBe(0);
  });

  it('is 0 once that release is dismissed and returns for a newer one', () => {
    expect(
      firmwareUpdateNoticeCount({ supported: true, result: AVAILABLE, dismissedVersion: '2.7.0' }),
    ).toBe(0);
    expect(
      firmwareUpdateNoticeCount({ supported: true, result: AVAILABLE, dismissedVersion: '2.6.0' }),
    ).toBe(1);
  });
});
