// @vitest-environment jsdom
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
    expect(getRendererPerfGauges()['perf.cpuPercent']).toBeUndefined();
    setRendererCpuPercent(0);
    expect(getRendererPerfGauges()['perf.cpuPercent']).toBe(0);
  });

  it('starts and stops idempotently', () => {
    vi.useFakeTimers();
    startRendererPerfTelemetry();
    startRendererPerfTelemetry();
    stopRendererPerfTelemetry();
    stopRendererPerfTelemetry();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('resets the lag baseline across hidden to visible transitions', () => {
    vi.useFakeTimers();
    let now = 0;
    let hidden = false;
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => now);
    const hiddenSpy = vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
    try {
      startRendererPerfTelemetry();
      now = 1_000;
      vi.advanceTimersByTime(1_000);
      hidden = true;
      document.dispatchEvent(new Event('visibilitychange'));
      // Simulate a throttled hidden interval with no timer callbacks firing.
      now = 60_000;
      hidden = false;
      document.dispatchEvent(new Event('visibilitychange'));
      now = 61_000;
      vi.advanceTimersByTime(1_000);
      expect(getRendererPerfGauges()['perf.eventLoopLagMsMax']).toBe(0);
    } finally {
      stopRendererPerfTelemetry();
      nowSpy.mockRestore();
      hiddenSpy.mockRestore();
    }
  });
});
