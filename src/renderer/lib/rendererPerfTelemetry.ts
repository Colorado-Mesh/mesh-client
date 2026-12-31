/**
 * Lightweight permanent renderer performance counters sampled beside memory gauges.
 * Counters are cumulative; the charts derive per-interval deltas.
 */

import { errLikeToLogString } from './errLikeToLogString';

const RENDERER_PERF_TICK_MS = 1000;

let owners = 0;
let timer: ReturnType<typeof setInterval> | undefined;
let observer: PerformanceObserver | undefined;
let lastTick = 0;
let appRenderCount = 0;
let chatRenderCount = 0;
let longTaskCount = 0;
let longTaskMs = 0;
let lastEventLoopLagMs = 0;
let maxEventLoopLagMs = 0;
let cpuPercent = 0;

function documentHidden(): boolean {
  return typeof document !== 'undefined' && document.hidden;
}

function recordTick(): void {
  const now = performance.now();
  if (documentHidden()) {
    lastTick = now;
    return;
  }
  if (lastTick > 0) {
    const lagMs = Math.max(0, now - (lastTick + RENDERER_PERF_TICK_MS));
    lastEventLoopLagMs = lagMs;
    if (lagMs > maxEventLoopLagMs) maxEventLoopLagMs = lagMs;
  }
  lastTick = now;
}

export function startRendererPerfTelemetry(): void {
  owners += 1;
  if (owners > 1) return;
  lastTick = performance.now();
  timer = setInterval(recordTick, RENDERER_PERF_TICK_MS);
  const supportedEntryTypes =
    typeof PerformanceObserver === 'undefined'
      ? undefined
      : (PerformanceObserver as { supportedEntryTypes?: readonly string[] }).supportedEntryTypes;
  if (supportedEntryTypes?.includes('longtask')) {
    try {
      observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          longTaskCount += 1;
          longTaskMs += entry.duration;
        }
      });
      observer.observe({ entryTypes: ['longtask'] });
    } catch (e: unknown) {
      console.debug(
        '[rendererPerfTelemetry] longtask observer unavailable ' + errLikeToLogString(e),
      );
    }
  }
}

export function stopRendererPerfTelemetry(): void {
  if (owners === 0) return;
  owners -= 1;
  if (owners > 0) return;
  if (timer != null) clearInterval(timer);
  timer = undefined;
  observer?.disconnect();
  observer = undefined;
  lastTick = 0;
}

export function recordRendererAppRender(): void {
  appRenderCount += 1;
}

export function recordRendererChatRender(): void {
  chatRenderCount += 1;
}

export function setRendererCpuPercent(percent: number | undefined): void {
  if (typeof percent !== 'number' || !Number.isFinite(percent) || percent < 0) return;
  cpuPercent = Math.min(100, percent);
}

export function getRendererPerfGauges(): Record<string, number> {
  return {
    'perf.appRenders': appRenderCount,
    'perf.chatRenders': chatRenderCount,
    'perf.cpuPercent': Math.round(cpuPercent),
    'perf.eventLoopLagMsLast': Math.round(lastEventLoopLagMs),
    'perf.eventLoopLagMsMax': Math.round(maxEventLoopLagMs),
    'perf.longTaskCount': longTaskCount,
    'perf.longTaskMs': Math.round(longTaskMs),
  };
}

/** Test helper. */
export function resetRendererPerfTelemetryForTests(): void {
  appRenderCount = 0;
  chatRenderCount = 0;
  longTaskCount = 0;
  longTaskMs = 0;
  lastEventLoopLagMs = 0;
  maxEventLoopLagMs = 0;
  cpuPercent = 0;
  lastTick = 0;
}
