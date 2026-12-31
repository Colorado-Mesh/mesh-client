export interface RendererPerfSeriesSample {
  at: number;
  gauges?: Record<string, number>;
}

export interface RendererPerfSeriesRow {
  at: number;
  cpuPercent: number | null;
  eventLoopLagMs: number | null;
  longTaskMs: number | null;
  appRendersDelta: number | null;
  chatRendersDelta: number | null;
}

function gauge(sample: RendererPerfSeriesSample, key: string): number | null {
  const value = sample.gauges?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function delta(current: number | null, previous: number | null): number | null {
  if (current == null || previous == null) return null;
  return Math.max(0, current - previous);
}

/** Chart rows for renderer CPU, event-loop lag, long-task time, and render activity. */
export function buildRendererPerfSeries(
  samples: readonly RendererPerfSeriesSample[],
): RendererPerfSeriesRow[] {
  let prevLongTaskMs: number | null = null;
  let prevAppRenders: number | null = null;
  let prevChatRenders: number | null = null;
  const rows: RendererPerfSeriesRow[] = [];
  for (const sample of samples) {
    const longTaskMs = gauge(sample, 'perf.longTaskMs');
    const appRenders = gauge(sample, 'perf.appRenders');
    const chatRenders = gauge(sample, 'perf.chatRenders');
    rows.push({
      at: sample.at,
      cpuPercent: gauge(sample, 'perf.cpuPercent'),
      eventLoopLagMs: gauge(sample, 'perf.eventLoopLagMsLast'),
      longTaskMs: delta(longTaskMs, prevLongTaskMs),
      appRendersDelta: delta(appRenders, prevAppRenders),
      chatRendersDelta: delta(chatRenders, prevChatRenders),
    });
    prevLongTaskMs = longTaskMs;
    prevAppRenders = appRenders;
    prevChatRenders = chatRenders;
  }
  return rows;
}
