import type { IpcMain, IpcMainInvokeEvent } from 'electron';

import {
  APP_DATA_CLEANUP_CATEGORY_IDS,
  type AppDataCleanupCategoryId,
  type AppDataCleanupResult,
  type AppDataCleanupSummary,
  isAppDataCleanupCategoryId,
} from '../../shared/appDataCleanup';
import { MS_PER_MINUTE } from '../../shared/timeConstants';
import {
  type AppDataCleanupDeps,
  cleanAppDataCleanup,
  scanAppDataCleanup,
} from '../app-data-cleanup';
import { createIpcRateLimiter } from '../ipcRateLimit';

export interface AppDataCleanupIpcDeps {
  ipcMain: Pick<IpcMain, 'handle'>;
  assertIpcSender: (event: IpcMainInvokeEvent, channel: string) => void;
  cleanup: AppDataCleanupDeps;
}

export function parseCleanupCategorySelection(raw: unknown): AppDataCleanupCategoryId[] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Invalid cleanup categories');
  }
  const categories = (raw as { categories?: unknown }).categories;
  if (
    !Array.isArray(categories) ||
    categories.length === 0 ||
    categories.length > APP_DATA_CLEANUP_CATEGORY_IDS.length
  ) {
    throw new Error('Invalid cleanup categories');
  }
  const selected = new Set<AppDataCleanupCategoryId>();
  for (const value of categories) {
    if (!isAppDataCleanupCategoryId(value)) throw new Error('Invalid cleanup categories');
    selected.add(value);
  }
  return [...selected];
}

export function registerAppDataCleanupIpcHandlers(deps: AppDataCleanupIpcDeps): void {
  const reads = createIpcRateLimiter({ max: 30, windowMs: MS_PER_MINUTE, label: 'appData:read' });
  const writes = createIpcRateLimiter({ max: 6, windowMs: MS_PER_MINUTE, label: 'appData:write' });

  deps.ipcMain.handle('appData:cleanupSummary', async (event): Promise<AppDataCleanupSummary> => {
    deps.assertIpcSender(event, 'appData:cleanupSummary');
    reads.checkOrThrow();
    return scanAppDataCleanup(deps.cleanup);
  });

  deps.ipcMain.handle(
    'appData:cleanup',
    async (event, raw: unknown): Promise<AppDataCleanupResult> => {
      deps.assertIpcSender(event, 'appData:cleanup');
      writes.checkOrThrow();
      const categories = parseCleanupCategorySelection(raw);
      return cleanAppDataCleanup(deps.cleanup, categories);
    },
  );
}
