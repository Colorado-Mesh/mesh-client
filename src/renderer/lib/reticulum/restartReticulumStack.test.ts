import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Translate } from '../translateTypes';

const restartStack = vi.fn();
const onRefresh = vi.fn().mockResolvedValue(undefined);

let mockSession: { restartStack: typeof restartStack } | null = { restartStack };

vi.mock('@/renderer/lib/sessions/reticulumSession', () => ({
  tryGetReticulumSession: () => mockSession,
}));

import {
  humanizeReticulumStackRestartError,
  isReticulumAutoDataBindBusyError,
  restartReticulumStack,
} from './restartReticulumStack';

describe('restartReticulumStack', () => {
  beforeEach(() => {
    mockSession = { restartStack };
    restartStack.mockReset();
    onRefresh.mockClear();
  });

  it('returns unavailable when session has no restartStack', async () => {
    mockSession = null;
    const result = await restartReticulumStack({ onRefresh });
    expect(result).toEqual({ ok: true, restarted: false, unavailable: true });
  });

  it('surfaces restart failures to the caller', async () => {
    restartStack.mockRejectedValueOnce(new Error('sidecar busy'));
    const result = await restartReticulumStack({ onRefresh, logTag: 'test' });
    expect(result).toEqual({ ok: false, message: 'sidecar busy' });
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it('refreshes after a successful restart', async () => {
    restartStack.mockResolvedValueOnce(undefined);
    const result = await restartReticulumStack({ onRefresh });
    expect(result).toEqual({ ok: true, restarted: true });
    expect(onRefresh).toHaveBeenCalledOnce();
  });

  it('passes suppressAnnounces through for scan-mode restarts', async () => {
    restartStack.mockResolvedValueOnce(undefined);
    const result = await restartReticulumStack({ onRefresh, suppressAnnounces: true });
    expect(result).toEqual({ ok: true, restarted: true });
    expect(restartStack).toHaveBeenCalledWith({ suppressAnnounces: true });
  });
});

describe('isReticulumAutoDataBindBusyError', () => {
  it('matches Windows Auto data socket bind 10048', () => {
    expect(
      isReticulumAutoDataBindBusyError(
        'Stack restart failed: RNS init failed: interface error: Auto: I/O error: data socket bind (fe80::1%Ethernet:42671): Only one usage of each socket address (protocol/network address/port) is normally permitted. (os error 10048)',
      ),
    ).toBe(true);
  });

  it('rejects unrelated restart errors', () => {
    expect(isReticulumAutoDataBindBusyError('identity not configured')).toBe(false);
  });

  it('rejects address-in-use without Auto or interface-error context', () => {
    expect(
      isReticulumAutoDataBindBusyError(
        'RNS init failed: shared instance bind failed: address already in use (os error 10048)',
      ),
    ).toBe(false);
  });

  it('rejects Auto data socket bind with a non-address-in-use OS error', () => {
    expect(
      isReticulumAutoDataBindBusyError(
        'RNS init failed: interface error: Auto: I/O error: data socket bind (fe80::1%Ethernet:42671): Permission denied (os error 13)',
      ),
    ).toBe(false);
  });
});

describe('humanizeReticulumStackRestartError', () => {
  const t = ((key: string, opts?: { message?: string }) =>
    opts?.message != null ? `${key}:${opts.message}` : key) as unknown as Translate;

  it('uses dedicated copy for Auto bind busy', () => {
    expect(
      humanizeReticulumStackRestartError(
        'RNS init failed: interface error: Auto: I/O error: data socket bind … (os error 10048)',
        t,
      ),
    ).toBe('connectionPanel.reticulumInterfaces.restartStackAutoBindBusy');
  });

  it('keeps generic failed toast otherwise', () => {
    expect(humanizeReticulumStackRestartError('sidecar busy', t)).toBe(
      'connectionPanel.reticulumInterfaces.restartStackFailed:sidecar busy',
    );
  });
});
