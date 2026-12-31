import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  getRendererPerfGauges,
  recordRendererAppRender,
  recordRendererChatRender,
  resetRendererPerfTelemetryForTests,
  setRendererCpuPercent,
  startRendererPerfTelemetry,
  stopRendererPerfTelemetry,
} from './rendererPerfTelemetry';

describe('rendererPerfTelemetry', () => {
  afterEach(() => {
    vi.useRealTimers();
    resetRendererPerfTelemetryForTests();
  });

  it('accumulates render counts and clamps CPU percent', () => {
    recordRendererAppRender();
    recordRendererAppRender();
    recordRendererChatRender();
    setRendererCpuPercent(250);
    expect(getRendererPerfGauges()).toMatchObject({
      'perf.appRenders': 2,
      'perf.chatRenders': 1,
      'perf.cpuPercent': 100,
    });
    setRendererCpuPercent(undefined);
    expect(getRendererPerfGauges()['perf.cpuPercent']).toBe(100);
  });

  it('starts and stops idempotently', () => {
    vi.useFakeTimers();
    startRendererPerfTelemetry();
    startRendererPerfTelemetry();
    stopRendererPerfTelemetry();
    stopRendererPerfTelemetry();
    expect(vi.getTimerCount()).toBe(0);
  });
});
