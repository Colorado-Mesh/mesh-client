import { describe, expect, it } from 'vitest';

import {
  resolveSavedDeviceLiveBadge,
  type SavedDeviceLiveBadgeInput,
} from './savedDeviceLiveBadge';

function input(over: Partial<SavedDeviceLiveBadgeInput> = {}): SavedDeviceLiveBadgeInput {
  return {
    entryType: 'ble',
    isActive: false,
    entryKey: null,
    attemptTargetKey: null,
    isMostRecent: false,
    serialHolders: [],
    windowsSkip: null,
    reconnect: null,
    lastFailure: null,
    connected: false,
    nowMs: 10_000,
    ...over,
  };
}

describe('resolveSavedDeviceLiveBadge', () => {
  it('shows nothing for an idle row', () => {
    expect(resolveSavedDeviceLiveBadge(input())).toBeNull();
  });

  it('reports a serial port held by another protocol on inactive serial rows only', () => {
    expect(
      resolveSavedDeviceLiveBadge(input({ entryType: 'serial', serialHolders: ['meshcore'] })),
    ).toEqual({ kind: 'in_use', holders: ['meshcore'] });
    expect(
      resolveSavedDeviceLiveBadge(
        input({ entryType: 'serial', isActive: true, serialHolders: ['meshcore'] }),
      ),
    ).toBeNull();
    expect(
      resolveSavedDeviceLiveBadge(input({ entryType: 'tcp', serialHolders: ['meshcore'] })),
    ).toBeNull();
  });

  it.each([
    ['unpaired', 'windows_unpaired'],
    ['blocked', 'windows_needs_repair'],
  ] as const)('maps Windows %s skip to %s on BLE rows', (windowsSkip, kind) => {
    expect(resolveSavedDeviceLiveBadge(input({ windowsSkip }))).toEqual({ kind });
    expect(resolveSavedDeviceLiveBadge(input({ entryType: 'tcp', windowsSkip }))).toBeNull();
  });

  it('shows attempt, max and the retry countdown while the live endpoint reconnects', () => {
    expect(
      resolveSavedDeviceLiveBadge(
        input({
          isActive: true,
          reconnect: { attempt: 3, maxAttempts: 8, nextRetryAtMs: 14_000, exhaustedReason: null },
        }),
      ),
    ).toEqual({ kind: 'reconnecting', attempt: 3, max: 8, retryInSec: 4 });
  });

  it('drops the reconnecting badge once the link is back up, even if progress lingers', () => {
    expect(
      resolveSavedDeviceLiveBadge(
        input({
          isActive: true,
          connected: true,
          reconnect: { attempt: 1, maxAttempts: 5, nextRetryAtMs: 9_000, exhaustedReason: null },
        }),
      ),
    ).toBeNull();
  });

  it('omits the countdown while an attempt is in flight', () => {
    expect(
      resolveSavedDeviceLiveBadge(
        input({
          isActive: true,
          reconnect: { attempt: 1, maxAttempts: 8, nextRetryAtMs: null, exhaustedReason: null },
        }),
      ),
    ).toMatchObject({ kind: 'reconnecting', retryInSec: null });
  });

  it('explains an exhausted budget on the most recent row while disconnected', () => {
    expect(
      resolveSavedDeviceLiveBadge(
        input({
          isMostRecent: true,
          reconnect: {
            attempt: 8,
            maxAttempts: 8,
            nextRetryAtMs: null,
            exhaustedReason: 'Gave up after 8 attempts',
          },
        }),
      ),
    ).toEqual({ kind: 'exhausted', max: 8 });
  });

  it('shows the last failure on the most recent row only while disconnected', () => {
    const lastFailure = { code: 'timeout', message: 'timed out', at: 1 };
    expect(resolveSavedDeviceLiveBadge(input({ isMostRecent: true, lastFailure }))).toEqual({
      kind: 'last_failure',
      message: 'timed out',
    });
    expect(resolveSavedDeviceLiveBadge(input({ lastFailure }))).toBeNull();
    expect(
      resolveSavedDeviceLiveBadge(input({ isMostRecent: true, lastFailure, connected: true })),
    ).toBeNull();
  });

  it('puts a failure on the row its attempt targeted, not the most recent row', () => {
    const lastFailure = { code: 'timeout', message: 'timed out', at: 1, targetKey: 'ble:aa' };
    expect(
      resolveSavedDeviceLiveBadge(input({ entryKey: 'ble:aa', isMostRecent: false, lastFailure })),
    ).toEqual({ kind: 'last_failure', message: 'timed out' });
    expect(
      resolveSavedDeviceLiveBadge(input({ entryKey: 'tcp:host', isMostRecent: true, lastFailure })),
    ).toBeNull();
  });

  it('puts an exhausted budget on the current attempt target', () => {
    const reconnect = {
      attempt: 8,
      maxAttempts: 8,
      nextRetryAtMs: null,
      exhaustedReason: 'Gave up after 8 attempts',
    };
    expect(
      resolveSavedDeviceLiveBadge(
        input({ entryKey: 'serial:1', attemptTargetKey: 'serial:1', reconnect }),
      ),
    ).toEqual({ kind: 'exhausted', max: 8 });
    expect(
      resolveSavedDeviceLiveBadge(
        input({ entryKey: 'ble:aa', attemptTargetKey: 'serial:1', isMostRecent: true, reconnect }),
      ),
    ).toBeNull();
  });
});
