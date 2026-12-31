import type { ProcessMetric } from 'electron';

export type ProcessMemoryMetric = Pick<ProcessMetric, 'pid' | 'type'> & {
  memory: Pick<ProcessMetric['memory'], 'workingSetSize'> &
    Partial<Pick<ProcessMetric['memory'], 'privateBytes'>>;
  cpu?: { percentCPUUsage?: number };
};

/**
 * Electron reports memory sizes in KiB; scope this to the requesting renderer process.
 * OS-specific: on Windows (`win32`), minimizing or occluding the window trims `workingSetSize`
 * down to tens of MB while committed `privateBytes` keeps growing toward renderer OOM, so take
 * the larger of `workingSetSize` and `privateBytes` when both are available.
 */
function findRendererMetric(
  metrics: readonly ProcessMemoryMetric[],
  rendererPid: number,
): ProcessMemoryMetric | undefined {
  if (!Number.isInteger(rendererPid) || rendererPid <= 0) return undefined;
  return metrics.find((entry) => entry.pid === rendererPid && entry.type === 'Tab');
}

export function rendererProcessMemoryBytes(
  metrics: readonly ProcessMemoryMetric[],
  rendererPid: number,
): number | undefined {
  const metric = findRendererMetric(metrics, rendererPid);
  if (!metric) return undefined;
  const ws = metric.memory.workingSetSize * 1024;
  const priv = (metric.memory.privateBytes ?? 0) * 1024;
  const bytes = Math.max(
    Number.isSafeInteger(ws) && ws > 0 ? ws : 0,
    Number.isSafeInteger(priv) && priv > 0 ? priv : 0,
  );
  return bytes > 0 ? bytes : undefined;
}

/** Renderer process CPU percentage from Electron app metrics; undefined when unavailable. */
export function rendererProcessCpuPercent(
  metrics: readonly ProcessMemoryMetric[],
  rendererPid: number,
): number | undefined {
  const metric = findRendererMetric(metrics, rendererPid);
  const percent = metric?.cpu?.percentCPUUsage;
  if (typeof percent !== 'number' || !Number.isFinite(percent) || percent < 0) return undefined;
  return Math.min(100, percent);
}
