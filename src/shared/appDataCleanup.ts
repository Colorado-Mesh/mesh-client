/**
 * App data cleanup categories and IPC payload shapes.
 *
 * The renderer only sends category IDs; the main process owns every path and pattern.
 */
export const APP_DATA_CLEANUP_CATEGORY_IDS = [
  'heapSnapshots',
  'oldAppLogs',
  'crashDumps',
  'elevationCache',
  'browserCaches',
  'legacyDbBackups',
  'reticulumLegacyQuarantine',
  'retiredAiModels',
  'staleAiHelper',
  'mecpAuditLog',
  'rrcHubAuditLog',
] as const;

export type AppDataCleanupCategoryId = (typeof APP_DATA_CLEANUP_CATEGORY_IDS)[number];

export function isAppDataCleanupCategoryId(value: unknown): value is AppDataCleanupCategoryId {
  return (
    typeof value === 'string' &&
    (APP_DATA_CLEANUP_CATEGORY_IDS as readonly string[]).includes(value)
  );
}

export interface AppDataCleanupCategorySummary {
  id: AppDataCleanupCategoryId;
  bytes: number;
  itemCount: number;
}

export interface AppDataCleanupSummary {
  categories: AppDataCleanupCategorySummary[];
}

export interface AppDataCleanupCategoryResult {
  id: AppDataCleanupCategoryId;
  bytesFreed: number;
  itemsRemoved: number;
  failedCount: number;
}

export interface AppDataCleanupResult {
  categories: AppDataCleanupCategoryResult[];
  totalBytesFreed: number;
}
