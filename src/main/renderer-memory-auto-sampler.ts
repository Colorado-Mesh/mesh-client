import { randomInt } from 'crypto';
import type { BrowserWindow } from 'electron';

import {
  RENDERER_MEMORY_AUTO_SAMPLE_CHANNEL,
  type RendererMemoryAutoSamplePayload,
} from '../shared/rendererMemoryAutoSample';
import { MS_PER_MINUTE, RENDERER_MEMORY_AUTO_SAMPLE_INTERVAL_MS } from '../shared/timeConstants';
import type { NodeSqliteDB } from './db-compat';
import { insertRendererMemorySample } from './renderer-memory-samples';
import { rendererProcessCpuPercent, rendererProcessMemoryBytes } from './rendererProcessMemory';
import { sanitizeLogMessage } from './sanitize-log-message';

/** Unit interval in [0, 1) for sampler jitter — crypto random, not Math.random. */
function unitIntervalRandom(): number {
  return randomInt(0, 1_000_000) / 1_000_000;
}

export { RENDERER_MEMORY_AUTO_SAMPLE_CHANNEL, type RendererMemoryAutoSamplePayload };

/** Delay before the first sample so the renderer can subscribe after load. */
export const RENDERER_MEMORY_AUTO_SAMPLE_INITIAL_DELAY_MS = 5_000;

/** Edge-triggered warning thresholds so the default log records a pre-OOM ramp. */
export const RENDERER_MEMORY_WARNING_THRESHOLDS_BYTES = [
  1024 * 1024 * 1024,
  2 * 1024 * 1024 * 1024,
  3 * 1024 * 1024 * 1024,
] as const;

/**
 * V8 heap snapshots temporarily inflate renderer working-set memory (often several GB for a
 * 100 MB heap), and macOS keeps reporting the elevated working set afterwards while the pages
 * are reclaimable. Suppress threshold warnings briefly so a user-requested snapshot is not
 * logged as a real memory ramp.
 */
export const RENDERER_MEMORY_HEAP_SNAPSHOT_SUPPRESS_MS = 30 * MS_PER_MINUTE;

export interface RendererMemoryAutoSamplerDeps {
  getWindow: () => BrowserWindow | null;
  getDb: () => NodeSqliteDB | null;
  getAppMetrics: () => Parameters<typeof rendererProcessMemoryBytes>[0];
  getAppVersion: () => string;
  now?: () => number;
  random?: () => number;
  intervalMs?: number;
  initialDelayMs?: number;
  sessionId?: string;
  schedule?: (fn: () => void, ms: number) => unknown;
  clearSchedule?: (id: unknown) => void;
}

export function createRendererMemoryAutoSampler(deps: RendererMemoryAutoSamplerDeps) {
  const now = deps.now ?? Date.now;
  const random = deps.random ?? unitIntervalRandom;
  const intervalMs = deps.intervalMs ?? RENDERER_MEMORY_AUTO_SAMPLE_INTERVAL_MS;
  const initialDelayMs = deps.initialDelayMs ?? RENDERER_MEMORY_AUTO_SAMPLE_INITIAL_DELAY_MS;
  const schedule: (fn: () => void, ms: number) => unknown =
    deps.schedule ?? ((fn, ms) => setTimeout(fn, ms));
  const clearSchedule: (id: unknown) => void =
    deps.clearSchedule ??
    ((id) => {
      clearTimeout(id as ReturnType<typeof setTimeout>);
    });
  const sessionId = deps.sessionId ?? `main-${now()}`;

  let timer: unknown;
  let running = false;
  let warnedThreshold = -1;
  let suppressedPid: number | null = null;
  let suppressHighMemoryWarningsUntil = 0;

  function warnOnHighRendererMemory(bytes: number, pid: number): void {
    if (pid === suppressedPid && now() < suppressHighMemoryWarningsUntil) return;
    let highest = -1;
    for (let i = RENDERER_MEMORY_WARNING_THRESHOLDS_BYTES.length - 1; i >= 0; i -= 1) {
      if (bytes >= RENDERER_MEMORY_WARNING_THRESHOLDS_BYTES[i]) {
        highest = i;
        break;
      }
    }
    if (highest <= warnedThreshold) return;
    warnedThreshold = highest;
    const mib = Math.round(bytes / (1024 * 1024));
    const thresholdMib = Math.round(
      RENDERER_MEMORY_WARNING_THRESHOLDS_BYTES[highest] / (1024 * 1024),
    );
    console.warn(
      `mcL1639 [mem-sampler] high renderer memory ${mib} MiB pid=${pid} threshold=${thresholdMib} MiB`,
    );
  }

  function clearTimer() {
    if (timer === undefined) return;
    clearSchedule(timer);
    timer = undefined;
  }

  function nextIntervalMs(): number {
    // Jitter prevents periodic work from aligning across installs.
    return intervalMs * (0.8 + random() * 0.4);
  }

  function takeSample(): void {
    const win = deps.getWindow();
    if (!win || win.isDestroyed()) return;
    let pid: number;
    try {
      pid = win.webContents.getOSProcessId();
    } catch (error: unknown) {
      console.debug(
        '[mem-sampler] no pid ' +
          sanitizeLogMessage(error instanceof Error ? error.message : String(error)),
      );
      return;
    }
    const appMetrics = deps.getAppMetrics();
    const bytes = rendererProcessMemoryBytes(appMetrics, pid);
    if (bytes === undefined) {
      console.debug('[mem-sampler] no working-set metric');
      return;
    }
    warnOnHighRendererMemory(bytes, pid);
    const capturedAt = now();
    const db = deps.getDb();
    if (db) {
      try {
        insertRendererMemorySample(db, {
          captured_at: capturedAt,
          bytes,
          source: 'renderer-process',
          app_version: deps.getAppVersion(),
          session_id: sessionId,
        });
      } catch (error: unknown) {
        console.warn(
          'mcL0276 [renderer-memory-auto-sampler] persist failed ' +
            sanitizeLogMessage(error instanceof Error ? error.message : String(error)),
        );
      }
    }
    if (win.isDestroyed()) return;
    const cpuPercent = rendererProcessCpuPercent(appMetrics, pid);
    const payload: RendererMemoryAutoSamplePayload = {
      capturedAt,
      bytes,
      source: 'renderer-process',
      ...(cpuPercent === undefined ? {} : { cpuPercent }),
    };
    try {
      win.webContents.send(RENDERER_MEMORY_AUTO_SAMPLE_CHANNEL, payload);
    } catch (error: unknown) {
      console.debug(
        '[mem-sampler] push failed ' +
          sanitizeLogMessage(error instanceof Error ? error.message : String(error)),
      );
    }
  }

  function arm(delayMs: number) {
    clearTimer();
    if (!running) return;
    timer = schedule(() => {
      timer = undefined;
      try {
        takeSample();
      } finally {
        if (running) arm(nextIntervalMs());
      }
    }, delayMs);
  }

  return {
    start() {
      if (running) return;
      running = true;
      warnedThreshold = -1;
      arm(Math.max(0, initialDelayMs));
    },
    stop() {
      running = false;
      clearTimer();
    },
    noteSnapshot(rendererPid: number) {
      const win = deps.getWindow();
      if (!win || win.isDestroyed() || win.webContents.getOSProcessId() !== rendererPid) return;
      suppressedPid = rendererPid;
      suppressHighMemoryWarningsUntil = now() + RENDERER_MEMORY_HEAP_SNAPSHOT_SUPPRESS_MS;
    },
  };
}
