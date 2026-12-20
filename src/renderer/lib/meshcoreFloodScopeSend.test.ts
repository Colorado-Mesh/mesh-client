import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  clearPendingMeshcoreFloodScopeRestores,
  hasPendingMeshcoreFloodScopeRestore,
  isMeshcoreFloodScopeOverrideActive,
  resetMeshcoreFloodScopeOverrideForTests,
  withMeshcoreFloodScopeOverride,
} from './meshcoreFloodScopeSend';

vi.mock('./meshcoreRepeaterRpcInFlight', () => ({
  meshcoreCompanionRepeaterRfBusy: vi.fn(() => false),
}));

import { meshcoreCompanionRepeaterRfBusy } from './meshcoreRepeaterRpcInFlight';
import { withMockedConsoleWarn } from './vitestConsoleMock';

describe('withMeshcoreFloodScopeOverride', () => {
  beforeEach(() => {
    resetMeshcoreFloodScopeOverrideForTests();
  });

  it('skips apply when no override', async () => {
    const apply = vi.fn();
    const send = vi.fn().mockResolvedValue(undefined);
    await withMeshcoreFloodScopeOverride(apply, '#colorado', undefined, send);
    expect(apply).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledOnce();
  });

  it('waits for a scoped send to restore before sending on the inherited default', async () => {
    const apply = vi.fn().mockResolvedValue(undefined);
    let finish!: () => void;
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const scopedSend = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
          entered();
        }),
    );
    const scoped = withMeshcoreFloodScopeOverride(apply, '#us-southeast', '#us-tn-tri', scopedSend);
    await started;
    const inheritedSend = vi.fn().mockResolvedValue(undefined);
    const inherited = withMeshcoreFloodScopeOverride(
      apply,
      '#us-southeast',
      undefined,
      inheritedSend,
    );
    await Promise.resolve();
    try {
      expect(inheritedSend).not.toHaveBeenCalled();
    } finally {
      finish();
    }
    await Promise.all([scoped, inherited]);
    expect(apply.mock.calls).toEqual([['#us-tn-tri'], ['#us-southeast']]);
    expect(apply.mock.invocationCallOrder[1]).toBeLessThan(
      inheritedSend.mock.invocationCallOrder[0],
    );
  });

  it('restores scope when send rejects', async () => {
    const apply = vi.fn().mockResolvedValue(undefined);
    const send = vi.fn().mockRejectedValue(new Error('rf busy'));
    await expect(
      withMeshcoreFloodScopeOverride(apply, '#colorado', '#denver', send),
    ).rejects.toThrow('rf busy');
    expect(apply).toHaveBeenNthCalledWith(1, '#denver');
    expect(apply).toHaveBeenNthCalledWith(2, '#colorado');
  });

  it('restores scope after successful send', async () => {
    const apply = vi.fn().mockResolvedValue(undefined);
    const send = vi.fn().mockResolvedValue(undefined);
    await withMeshcoreFloodScopeOverride(apply, '', '#denver', send);
    expect(apply.mock.calls).toEqual([['#denver'], ['']]);
  });

  it('refuses override while companion RF is busy', async () => {
    vi.mocked(meshcoreCompanionRepeaterRfBusy).mockReturnValueOnce(true);
    const apply = vi.fn();
    const send = vi.fn();
    await expect(
      withMeshcoreFloodScopeOverride(apply, '#colorado', '#denver', send),
    ).rejects.toThrow('meshcore.errors.floodScopeBusy');
    expect(apply).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('marks override active during send', async () => {
    const apply = vi.fn().mockResolvedValue(undefined);
    let sawActive = false;
    const send = vi.fn().mockImplementation(() => {
      sawActive = isMeshcoreFloodScopeOverrideActive();
      return Promise.resolve();
    });
    await withMeshcoreFloodScopeOverride(apply, '', '#denver', send);
    expect(sawActive).toBe(true);
    expect(isMeshcoreFloodScopeOverrideActive()).toBe(false);
  });

  it('does not send after a rejected apply and releases the mutex for the next send', async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    await expect(
      withMeshcoreFloodScopeOverride(
        vi.fn().mockRejectedValue(new Error('disconnected')),
        '#us-co',
        '#metro',
        send,
      ),
    ).rejects.toThrow('disconnected');
    expect(send).not.toHaveBeenCalled();
    expect(isMeshcoreFloodScopeOverrideActive()).toBe(false);
    await withMeshcoreFloodScopeOverride(
      vi.fn().mockResolvedValue(undefined),
      '#us-co',
      '#metro',
      send,
    );
    expect(send).toHaveBeenCalledOnce();
  });

  it.each([true, false])(
    'logs rejected restore and preserves send outcome (failed=%s)',
    async (failed) => {
      const apply = vi
        .fn()
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new Error('reconnect'));
      const send = failed
        ? vi.fn().mockRejectedValue(new Error('send failed'))
        : vi.fn().mockResolvedValue(undefined);
      await withMockedConsoleWarn(async () => {
        const result = withMeshcoreFloodScopeOverride(apply, '#us-co', '', send);
        if (failed) await expect(result).rejects.toThrow('send failed');
        else await expect(result).resolves.toBeUndefined();
      });
      expect(apply.mock.calls).toEqual([[''], ['#us-co']]);
      expect(isMeshcoreFloodScopeOverrideActive()).toBe(false);
      expect(hasPendingMeshcoreFloodScopeRestore()).toBe(true);
    },
  );

  it('restores a previously failed scope before allowing later unscoped traffic', async () => {
    let restoreAttempts = 0;
    const apply = vi.fn((hashtag: string) => {
      if (hashtag === '#us-co' && restoreAttempts++ === 0) {
        return Promise.reject(new Error('reconnect'));
      }
      return Promise.resolve();
    });
    const send = vi.fn().mockResolvedValue(undefined);
    await withMockedConsoleWarn(async () => {
      await withMeshcoreFloodScopeOverride(apply, '#us-co', '', send);
      expect(isMeshcoreFloodScopeOverrideActive()).toBe(false);
      expect(hasPendingMeshcoreFloodScopeRestore()).toBe(true);
      await withMeshcoreFloodScopeOverride(apply, '#us-co', undefined, send);
    });
    expect(apply.mock.calls).toEqual([[''], ['#us-co'], ['#us-co']]);
    expect(apply.mock.invocationCallOrder[2]).toBeLessThan(send.mock.invocationCallOrder[1]);
    expect(send).toHaveBeenCalledTimes(2);
    expect(hasPendingMeshcoreFloodScopeRestore()).toBe(false);
  });

  it('uses the current persisted scope when retrying a failed restore', async () => {
    let restoreAttempts = 0;
    const apply = vi.fn((hashtag: string) => {
      if (hashtag === '#us-co' && restoreAttempts++ === 0) {
        return Promise.reject(new Error('reconnect'));
      }
      return Promise.resolve();
    });
    const send = vi.fn().mockResolvedValue(undefined);
    await withMockedConsoleWarn(async () => {
      await withMeshcoreFloodScopeOverride(apply, '#us-co', '', send);
      await withMeshcoreFloodScopeOverride(apply, '#eu', undefined, send);
    });
    expect(apply.mock.calls).toEqual([[''], ['#us-co'], ['#eu']]);
    expect(hasPendingMeshcoreFloodScopeRestore()).toBe(false);
  });

  it('clears a deferred restore after a newer saved-scope apply or reconnect reapply', async () => {
    const apply = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('reconnect'));
    const send = vi.fn().mockResolvedValue(undefined);
    await withMockedConsoleWarn(async () => {
      await withMeshcoreFloodScopeOverride(apply, '#us-co', '', send);
      expect(hasPendingMeshcoreFloodScopeRestore()).toBe(true);
      clearPendingMeshcoreFloodScopeRestores();
      await withMeshcoreFloodScopeOverride(apply, '#eu', undefined, send);
    });
    expect(apply.mock.calls).toEqual([[''], ['#us-co']]);
    expect(send).toHaveBeenCalledTimes(2);
    expect(hasPendingMeshcoreFloodScopeRestore()).toBe(false);
  });

  it('blocks later unscoped traffic while the failed scope still cannot be restored', async () => {
    const apply = vi.fn((hashtag: string) => {
      if (hashtag === '#us-co') return Promise.reject(new Error('still disconnected'));
      return Promise.resolve();
    });
    const send = vi.fn().mockResolvedValue(undefined);
    await withMockedConsoleWarn(async () => {
      await withMeshcoreFloodScopeOverride(apply, '#us-co', '', send);
      expect(isMeshcoreFloodScopeOverrideActive()).toBe(false);
      await expect(
        withMeshcoreFloodScopeOverride(apply, '#us-co', undefined, send),
      ).rejects.toThrow('still disconnected');
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(hasPendingMeshcoreFloodScopeRestore()).toBe(true);
  });
});
