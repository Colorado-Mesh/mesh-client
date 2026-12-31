import { describe, expect, it } from 'vitest';

import { rendererProcessCpuPercent, rendererProcessMemoryBytes } from './rendererProcessMemory';

describe('renderer process physical memory', () => {
  it.each(['linux', 'darwin', 'win32'] as const)(
    'selects the requesting renderer and converts KB to bytes on %s',
    (platform) => {
      const memory = {
        workingSetSize: 1234,
        ...(platform === 'win32' ? { privateBytes: 123 } : {}),
      };
      expect(
        rendererProcessMemoryBytes(
          [
            { pid: 1, type: 'Browser', memory: { workingSetSize: 9000 } },
            { pid: 2, type: 'GPU', memory: { workingSetSize: 8000 } },
            { pid: 3, type: 'Tab', memory: { workingSetSize: 7000 } },
            { pid: 4, type: 'Tab', memory },
          ],
          4,
        ),
      ).toBe(1234 * 1024);
    },
  );

  it('does not substitute another process when the renderer metric is missing', () => {
    expect(
      rendererProcessMemoryBytes(
        [{ pid: 1, type: 'Browser', memory: { workingSetSize: 9000 } }],
        1,
      ),
    ).toBeUndefined();
    expect(rendererProcessMemoryBytes([], 4)).toBeUndefined();
  });

  it.each([0, -1, NaN, Infinity, 1.5])('rejects an unavailable renderer PID: %s', (pid) => {
    expect(
      rendererProcessMemoryBytes([{ pid, type: 'Tab', memory: { workingSetSize: 100 } }], pid),
    ).toBeUndefined();
  });

  it.each([0, -1, NaN, Infinity, Number.MAX_VALUE])(
    'rejects an unavailable or invalid working set: %s',
    (workingSetSize) => {
      expect(
        rendererProcessMemoryBytes([{ pid: 1, type: 'Tab', memory: { workingSetSize } }], 1),
      ).toBeUndefined();
    },
  );

  it('uses Windows privateBytes when larger than trimmed workingSetSize', () => {
    // Minimized/occluded Windows tray renderers report a tiny workingSetSize while privateBytes climbs.
    expect(
      rendererProcessMemoryBytes(
        [
          {
            pid: 9,
            type: 'Tab',
            memory: { workingSetSize: 25_000, privateBytes: 1_800_000 },
          },
        ],
        9,
      ),
    ).toBe(1_800_000 * 1024);
  });

  it('ignores non-finite privateBytes and still returns valid workingSetSize', () => {
    expect(
      rendererProcessMemoryBytes(
        [
          {
            pid: 9,
            type: 'Tab',
            memory: { workingSetSize: 1024, privateBytes: Number.MAX_VALUE },
          },
        ],
        9,
      ),
    ).toBe(1024 * 1024);
  });

  it('reports clamped renderer CPU percent and rejects missing metrics', () => {
    expect(
      rendererProcessCpuPercent(
        [
          { pid: 1, type: 'Browser', memory: { workingSetSize: 1 }, cpu: { percentCPUUsage: 5 } },
          { pid: 4, type: 'Tab', memory: { workingSetSize: 1 }, cpu: { percentCPUUsage: 175 } },
        ],
        4,
      ),
    ).toBe(100);
    expect(rendererProcessCpuPercent([], 4)).toBeUndefined();
    expect(
      rendererProcessCpuPercent(
        [{ pid: 4, type: 'Tab', memory: { workingSetSize: 1 }, cpu: { percentCPUUsage: NaN } }],
        4,
      ),
    ).toBeUndefined();
  });
});
