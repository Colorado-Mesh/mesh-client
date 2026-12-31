import { describe, expect, it } from 'vitest';

import { buildRendererPerfSeries } from './rendererPerfSeries';

describe('buildRendererPerfSeries', () => {
  it('maps CPU and lag gauges and derives per-sample deltas for cumulative counters', () => {
    const rows = buildRendererPerfSeries([
      {
        at: 1_000,
        gauges: {
          'perf.cpuPercent': 40,
          'perf.eventLoopLagMsLast': 12,
          'perf.eventLoopLagMsMax': 120,
          'perf.longTaskMs': 500,
          'perf.appRenders': 100,
          'perf.chatRenders': 50,
        },
      },
      {
        at: 61_000,
        gauges: {
          'perf.cpuPercent': 55,
          'perf.eventLoopLagMsLast': 8,
          'perf.eventLoopLagMsMax': 120,
          'perf.longTaskMs': 900,
          'perf.appRenders': 140,
          'perf.chatRenders': 55,
        },
      },
    ]);
    expect(rows).toEqual([
      {
        at: 1_000,
        cpuPercent: 40,
        eventLoopLagMs: 12,
        longTaskMs: null,
        appRendersDelta: null,
        chatRendersDelta: null,
      },
      {
        at: 61_000,
        cpuPercent: 55,
        eventLoopLagMs: 8,
        longTaskMs: 400,
        appRendersDelta: 40,
        chatRendersDelta: 5,
      },
    ]);
  });

  it('keeps missing gauges as null and never reports negative deltas', () => {
    const rows = buildRendererPerfSeries([
      { at: 1, gauges: { 'perf.longTaskMs': 100 } },
      { at: 2, gauges: { 'perf.longTaskMs': 50 } },
      { at: 3 },
    ]);
    expect(rows[1]?.longTaskMs).toBe(0);
    expect(rows[2]).toMatchObject({
      cpuPercent: null,
      eventLoopLagMs: null,
      longTaskMs: null,
    });
  });
});
