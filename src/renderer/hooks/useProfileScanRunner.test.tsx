import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { SteppedProfileScanResult } from '@/renderer/lib/radioProfileScan/steppedScan';

const { pushAppToast } = vi.hoisted(() => ({ pushAppToast: vi.fn() }));
vi.mock('@/renderer/components/Toast', () => ({ pushAppToast }));

import { useProfileScanRunner } from './useProfileScanRunner';

beforeEach(() => {
  pushAppToast.mockReset();
});

const emptyResult = (restoreError?: string): SteppedProfileScanResult => ({
  results: [],
  cancelled: false,
  stoppedOnError: false,
  ...(restoreError ? { restoreError } : {}),
  startedAtMs: 1,
  finishedAtMs: 2,
});

describe('useProfileScanRunner', () => {
  it('keeps the lock after unmount until restore settles and surfaces restore failures as toasts', async () => {
    const first = renderHook(() => useProfileScanRunner());
    const second = renderHook(() => useProfileScanRunner());
    let resolveFirst!: (result: SteppedProfileScanResult) => void;
    const firstRunner = vi.fn(
      () =>
        new Promise<SteppedProfileScanResult>((resolve) => {
          resolveFirst = resolve;
        }),
    );
    const secondRunner = vi.fn().mockResolvedValue(emptyResult());

    let firstPromise: Promise<SteppedProfileScanResult | null> | undefined;
    act(() => {
      firstPromise = first.result.current.start(firstRunner, 'meshcore:radio-1');
    });
    // A freshly mounted hook for the same radio cannot start while the old scan owns it.
    expect(await second.result.current.start(secondRunner, 'meshcore:radio-1')).toBeNull();
    expect(secondRunner).not.toHaveBeenCalled();

    first.unmount();
    // Unmount aborts the runner but its restore still owns the lock until settled.
    expect(await second.result.current.start(secondRunner, 'meshcore:radio-1')).toBeNull();
    expect(secondRunner).not.toHaveBeenCalled();
    await act(async () => {
      resolveFirst(emptyResult('restore rejected'));
      await firstPromise;
    });
    expect(pushAppToast).toHaveBeenCalledWith(
      expect.stringContaining('restore rejected'),
      'error',
      8000,
    );

    const afterLock = await second.result.current.start(secondRunner, 'meshcore:radio-1');
    expect(afterLock).toEqual(emptyResult());
    expect(secondRunner).toHaveBeenCalledTimes(1);
  });
});
