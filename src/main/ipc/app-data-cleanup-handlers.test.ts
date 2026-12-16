import { describe, expect, it, vi } from 'vitest';

import { parseCleanupCategorySelection } from './app-data-cleanup-handlers';

describe('app data cleanup IPC handlers', () => {
  it('validates category selection shapes strictly and deduplicates valid IDs', () => {
    expect(parseCleanupCategorySelection({ categories: ['oldAppLogs', 'oldAppLogs'] })).toEqual([
      'oldAppLogs',
    ]);
    for (const bad of [
      null,
      {},
      [],
      { categories: [] },
      { categories: 'oldAppLogs' },
      { categories: ['bogus'] },
      { categories: ['oldAppLogs', 1] },
      { categories: Array.from({ length: 20 }, () => 'oldAppLogs') },
    ]) {
      expect(() => parseCleanupCategorySelection(bad)).toThrow('Invalid cleanup categories');
    }
  });

  it('guards sender, rate-limits, and forwards validated categories', async () => {
    const handlers = new Map<string, (event: unknown, value?: unknown) => Promise<unknown>>();
    const ipcMain = {
      handle: (channel: string, fn: (event: unknown, value?: unknown) => Promise<unknown>) => {
        handlers.set(channel, fn);
      },
    };
    const assertIpcSender = vi.fn();
    const scanAppDataCleanup = vi.fn();
    const cleanAppDataCleanup = vi.fn().mockResolvedValue({ categories: [], totalBytesFreed: 0 });
    vi.resetModules();
    vi.doMock('../app-data-cleanup', () => ({
      scanAppDataCleanup,
      cleanAppDataCleanup,
    }));
    const mod = await import('./app-data-cleanup-handlers');
    mod.registerAppDataCleanupIpcHandlers({
      ipcMain: ipcMain as never,
      assertIpcSender,
      cleanup: { getUserDataPath: () => '/var/empty/mesh-app-cleanup-test' },
    });
    expect([...handlers.keys()].sort()).toEqual(['appData:cleanup', 'appData:cleanupSummary']);

    const event = { sender: {} };
    scanAppDataCleanup.mockResolvedValue({ categories: [] });
    await expect(handlers.get('appData:cleanupSummary')!(event)).resolves.toEqual({
      categories: [],
    });
    expect(assertIpcSender).toHaveBeenCalledWith(event, 'appData:cleanupSummary');

    await expect(
      handlers.get('appData:cleanup')!(event, { categories: ['oldAppLogs'] }),
    ).resolves.toEqual({ categories: [], totalBytesFreed: 0 });
    expect(assertIpcSender).toHaveBeenCalledWith(event, 'appData:cleanup');
    expect(cleanAppDataCleanup).toHaveBeenCalledWith({ getUserDataPath: expect.any(Function) }, [
      'oldAppLogs',
    ]);

    await expect(
      handlers.get('appData:cleanup')!(event, { categories: ['bogus'] }),
    ).rejects.toThrow('Invalid cleanup categories');
    for (let index = 0; index < 4; index += 1) {
      await expect(
        handlers.get('appData:cleanup')!(event, { categories: ['oldAppLogs'] }),
      ).resolves.toEqual({ categories: [], totalBytesFreed: 0 });
    }
    await expect(
      handlers.get('appData:cleanup')!(event, { categories: ['oldAppLogs'] }),
    ).rejects.toThrow('appData:write: rate limit exceeded');
    vi.doUnmock('../app-data-cleanup');
  });
});
