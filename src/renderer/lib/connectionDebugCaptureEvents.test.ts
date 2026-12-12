import { describe, expect, it, vi } from 'vitest';

import type { ConnectionDebugCaptureStatus } from '@/shared/connectionDebugCapture';

import {
  publishConnectionDebugCaptureStatus,
  subscribeConnectionDebugCaptureStatus,
} from './connectionDebugCaptureEvents';

const sample: ConnectionDebugCaptureStatus = {
  active: true,
  startedAtMs: 1,
  untilMs: 2,
  linesCaptured: 0,
};

describe('connectionDebugCaptureEvents', () => {
  it('delivers status to subscribers and unsubscribes', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeConnectionDebugCaptureStatus(listener);
    publishConnectionDebugCaptureStatus(sample);
    expect(listener).toHaveBeenCalledWith(sample);
    unsubscribe();
    publishConnectionDebugCaptureStatus({ ...sample, active: false });
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
