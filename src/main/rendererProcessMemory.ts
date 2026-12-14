import type { ProcessMetric } from 'electron';

export type ProcessMemoryMetric = Pick<ProcessMetric, 'pid' | 'type'> & {
  memory: Pick<ProcessMetric['memory'], 'workingSetSize'> &
    Partial<Pick<ProcessMetric['memory'], 'privateBytes'>>;
};

/**
 * Electron reports memory sizes in KiB; scope this to the requesting renderer process.
 * OS-specific: on Windows (`win32`), minimizing or occluding the window trims `workingSetSize`
 * down to tens of MB while committed `privateBytes` keeps growing toward renderer OOM, so take
 * the larger of `workingSetSize` and `privateBytes` when both are available.
 */
export function rendererProcessMemoryBytes(
  metrics: readonly ProcessMemoryMetric[],
  rendererPid: number,
): number | undefined {
  if (!Number.isInteger(rendererPid) || rendererPid <= 0) return undefined;
  const metric = metrics.find((entry) => entry.pid === rendererPid && entry.type === 'Tab');
  if (!metric) return undefined;
  const ws = metric.memory.workingSetSize * 1024;
  const priv = (metric.memory.privateBytes ?? 0) * 1024;
  const bytes = Math.max(
    Number.isSafeInteger(ws) && ws > 0 ? ws : 0,
    Number.isSafeInteger(priv) && priv > 0 ? priv : 0,
  );
  return bytes > 0 ? bytes : undefined;
}
