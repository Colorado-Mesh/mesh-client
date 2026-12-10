import { describe, expect, it } from 'vitest';

import {
  isReticulumStartAbortError,
  reticulumStartAbortError,
  reticulumStartAbortReason,
} from './reticulumStartAbort';

describe('reticulumStartAbort', () => {
  it('keeps the message prefix and exposes the reason', () => {
    const err = reticulumStartAbortError('quit', 'stop requested for quit');
    expect(err.message).toBe('RETICULUM_SIDECAR_START_ABORTED: stop requested for quit');
    expect(isReticulumStartAbortError(err)).toBe(true);
    expect(reticulumStartAbortReason(err)).toBe('quit');
  });

  it.each(['quit', 'stop', 'replaced'] as const)('tags the %s reason', (reason) => {
    expect(reticulumStartAbortReason(reticulumStartAbortError(reason, 'detail'))).toBe(reason);
  });

  it('does not treat unrelated errors as aborts', () => {
    expect(isReticulumStartAbortError(new Error('RETICULUM_SIDECAR_START_ABORTED: fake'))).toBe(
      false,
    );
    expect(reticulumStartAbortReason(new Error('boom'))).toBeNull();
    expect(reticulumStartAbortReason('RETICULUM_SIDECAR_START_ABORTED')).toBeNull();
    expect(reticulumStartAbortReason(null)).toBeNull();
  });
});
