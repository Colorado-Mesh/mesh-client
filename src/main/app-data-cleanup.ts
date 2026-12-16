import type { Session } from 'electron';
import fs from 'fs';
import path from 'path';

import type {
  AppDataCleanupCategoryId,
  AppDataCleanupCategoryResult,
  AppDataCleanupCategorySummary,
  AppDataCleanupResult,
  AppDataCleanupSummary,
} from '../shared/appDataCleanup';
import { joinUnderRoot } from '../shared/pathUnderRoot';
import { MS_PER_DAY } from '../shared/timeConstants';
import { AiModelPackManager } from './ai/local/modelPackManager';
import { fingerprintMlxHelperInstall, measureHelperDirectory } from './ai/os/helperStaleness';
import { logCaughtDebug } from './caughtDebugLog';

export type BrowserSession = Pick<
  Session,
  'clearCache' | 'clearCodeCaches' | 'clearStorageData' | 'clearSharedDictionaryCache'
>;

export interface AppDataCleanupDeps {
  getUserDataPath: () => string;
  getCrashDumpsPath?: () => string | null | undefined;
  getBrowserSession?: () => BrowserSession | null;
  getAppPath?: () => string;
  getResourcesPath?: () => string;
  isPackaged?: () => boolean;
  stopAiHelpers?: () => void;
  clearElevationCache?: () => Promise<void>;
  clearMecpAuditLog?: () => Promise<void>;
  now?: () => number;
}

const OLD_FILE_AGE_MS = 7 * MS_PER_DAY;
const MAX_SCAN_ENTRIES = 50_000;

const HEAP_SNAPSHOT_NAME_RE = /^renderer-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.heapsnapshot$/;
const LOG_STAGING_NAME_RE = /^mesh-client\.log\.1\.staging-\d+-\d+$/;
const LEGACY_DB_BACKUP_RE = /^mesh-client\.db\.(?:bak|pre-[A-Za-z0-9_-]+)$/;
const QUARANTINE_PREFIX = 'propagation.oversized-legacy-';
const QUARANTINE_SIBLING_SUFFIXES = [
  '.store-lock',
  '.migration',
  '.v2',
  '.legacy-quarantine',
] as const;

function isQuarantineBaseName(name: string): boolean {
  if (!name.startsWith(QUARANTINE_PREFIX)) return false;
  const rest = name.slice(QUARANTINE_PREFIX.length).split('-');
  if (rest.length < 1 || rest.length > 2) return false;
  return rest.every((part) => /^\d+$/.test(part));
}

function isQuarantineDirName(name: string): boolean {
  return isQuarantineBaseName(name);
}

function isQuarantineSiblingName(name: string): boolean {
  for (const suffix of QUARANTINE_SIBLING_SUFFIXES) {
    if (!name.endsWith(suffix)) continue;
    return isQuarantineBaseName(name.slice(0, -suffix.length));
  }
  return false;
}

const BROWSER_CACHE_DIRS = [
  'Cache',
  'Code Cache',
  'GPUCache',
  'GPUPersistentCache',
  'DawnGraphiteCache',
  'DawnWebGPUCache',
  'GraphiteDawnCache',
] as const;

const MECP_AUDIT_LOG_FILES = ['mecp-received.log', 'mecp-received.log.1'] as const;

interface PlannedItem {
  path: string;
  bytes: number;
  recursive?: boolean;
}

interface CategoryPlan {
  id: AppDataCleanupCategoryId;
  bytes: number;
  itemCount: number;
  items: PlannedItem[];
  run?: () => Promise<void>;
}

function errorCode(err: unknown): string | undefined {
  return err && typeof err === 'object' && 'code' in err
    ? String((err as { code?: unknown }).code)
    : undefined;
}

async function lstatSafe(target: string): Promise<fs.Stats | null> {
  try {
    return await fs.promises.lstat(target);
  } catch (err: unknown) {
    if (errorCode(err) === 'ENOENT' || errorCode(err) === 'ENOTDIR') return null;
    logCaughtDebug('app-data-cleanup:lstat failed', err);
    return null;
  }
}

async function readDirSafe(target: string): Promise<fs.Dirent[]> {
  try {
    return await fs.promises.readdir(target, { withFileTypes: true });
  } catch (err: unknown) {
    if (errorCode(err) === 'ENOENT' || errorCode(err) === 'ENOTDIR') return [];
    logCaughtDebug('app-data-cleanup:readdir failed', err);
    return [];
  }
}

async function measurePath(target: string): Promise<{ bytes: number; files: number }> {
  let bytes = 0;
  let files = 0;
  let visited = 0;
  const stack = [target];
  while (stack.length > 0) {
    if (visited >= MAX_SCAN_ENTRIES) {
      logCaughtDebug('app-data-cleanup:scan-entry-cap', new Error(`cap=${MAX_SCAN_ENTRIES}`));
      break;
    }
    visited += 1;
    const current = stack.pop();
    if (!current) break;
    const stat = await lstatSafe(current);
    if (!stat || stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) {
      for (const entry of await readDirSafe(current)) stack.push(path.join(current, entry.name));
      continue;
    }
    if (!stat.isFile()) continue;
    bytes += stat.size;
    files += 1;
  }
  return { bytes, files };
}

async function scanDirectFiles(
  root: string,
  matches: (name: string, stat: fs.Stats) => boolean,
  opts?: { recursive?: boolean; minAgeMs?: number; now?: number },
): Promise<PlannedItem[]> {
  const items: PlannedItem[] = [];
  const cutoff = opts?.minAgeMs != null && opts.now != null ? opts.now - opts.minAgeMs : undefined;
  let visited = 0;
  const stack = [root];
  while (stack.length > 0) {
    if (visited >= MAX_SCAN_ENTRIES) {
      logCaughtDebug('app-data-cleanup:scan-entry-cap', new Error(`cap=${MAX_SCAN_ENTRIES}`));
      break;
    }
    visited += 1;
    const current = stack.pop();
    if (!current) break;
    const stat = await lstatSafe(current);
    if (!stat || stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) {
      if (!opts?.recursive) continue;
      for (const entry of await readDirSafe(current)) stack.push(path.join(current, entry.name));
      continue;
    }
    if (!stat.isFile()) continue;
    if (!matches(path.basename(current), stat)) continue;
    if (cutoff != null && stat.mtimeMs > cutoff) continue;
    items.push({ path: current, bytes: stat.size });
  }
  return items;
}

async function scanFilesInRoot(
  root: string,
  names: (name: string, stat: fs.Stats) => boolean,
): Promise<{ items: PlannedItem[]; bytes: number }> {
  const items: PlannedItem[] = [];
  let bytes = 0;
  for (const entry of await readDirSafe(root)) {
    const target = joinUnderRoot(root, entry.name);
    const stat = await lstatSafe(target);
    if (!stat || stat.isSymbolicLink()) continue;
    if (!names(entry.name, stat)) continue;
    items.push({ path: target, bytes: stat.size });
    bytes += stat.size;
  }
  return { items, bytes };
}

function makePlan(id: AppDataCleanupCategoryId, items: PlannedItem[]): CategoryPlan {
  return {
    id,
    bytes: items.reduce((sum, item) => sum + item.bytes, 0),
    itemCount: items.length,
    items,
  };
}

function makeCallbackPlan(
  id: AppDataCleanupCategoryId,
  bytes: number,
  itemCount: number,
  run: () => Promise<void>,
): CategoryPlan {
  return { id, bytes, itemCount, items: [], run };
}

async function scanHeapSnapshots(userDataPath: string): Promise<CategoryPlan> {
  const root = joinUnderRoot(userDataPath, 'diagnostics');
  const result = await scanFilesInRoot(root, (name, stat) => {
    return stat.isFile() && HEAP_SNAPSHOT_NAME_RE.test(name);
  });
  return makePlan('heapSnapshots', result.items);
}

async function scanOldAppLogs(userDataPath: string): Promise<CategoryPlan> {
  const items: PlannedItem[] = [];
  const backup = path.join(userDataPath, 'mesh-client.log.1');
  const backupStat = await lstatSafe(backup);
  if (backupStat?.isFile() && !backupStat.isSymbolicLink()) {
    items.push({ path: backup, bytes: backupStat.size });
  }
  for (const entry of await readDirSafe(userDataPath)) {
    if (!LOG_STAGING_NAME_RE.test(entry.name)) continue;
    const target = path.join(userDataPath, entry.name);
    const stat = await lstatSafe(target);
    if (!stat?.isFile() || stat.isSymbolicLink()) continue;
    items.push({ path: target, bytes: stat.size });
  }
  return makePlan('oldAppLogs', items);
}

async function scanCrashDumps(deps: AppDataCleanupDeps): Promise<CategoryPlan> {
  let root: string | null | undefined;
  try {
    root = deps.getCrashDumpsPath?.();
  } catch (err: unknown) {
    logCaughtDebug('app-data-cleanup:crashDumps path unavailable', err);
    return makePlan('crashDumps', []);
  }
  if (!root) return makePlan('crashDumps', []);
  const now = deps.now?.() ?? Date.now();
  const items = await scanDirectFiles(
    root,
    (name, stat) => stat.isFile() && name.toLowerCase().endsWith('.dmp'),
    { recursive: true, minAgeMs: OLD_FILE_AGE_MS, now },
  );
  return makePlan('crashDumps', items);
}

async function scanElevationCache(deps: AppDataCleanupDeps): Promise<CategoryPlan> {
  if (!deps.clearElevationCache) return makePlan('elevationCache', []);
  const root = joinUnderRoot(deps.getUserDataPath(), 'elevation-cache');
  const measured = await measurePath(root);
  if (measured.bytes <= 0) return makePlan('elevationCache', []);
  return makeCallbackPlan(
    'elevationCache',
    measured.bytes,
    measured.files,
    deps.clearElevationCache,
  );
}

async function clearBrowserCaches(deps: AppDataCleanupDeps): Promise<void> {
  const session = deps.getBrowserSession?.();
  if (!session) throw new Error('Browser session unavailable');
  await session.clearCache();
  await session.clearCodeCaches({ urls: [] });
  await session.clearStorageData({ storages: ['shadercache'] });
  await session.clearSharedDictionaryCache();
}

async function scanBrowserCaches(deps: AppDataCleanupDeps): Promise<CategoryPlan> {
  if (!deps.getBrowserSession) return makePlan('browserCaches', []);
  const userDataPath = deps.getUserDataPath();
  let bytes = 0;
  let files = 0;
  for (const dir of BROWSER_CACHE_DIRS) {
    const measured = await measurePath(joinUnderRoot(userDataPath, dir));
    bytes += measured.bytes;
    files += measured.files;
  }
  if (files <= 0) return makePlan('browserCaches', []);
  return makeCallbackPlan('browserCaches', bytes, files, () => clearBrowserCaches(deps));
}

async function scanLegacyDbBackups(userDataPath: string): Promise<CategoryPlan> {
  const items: PlannedItem[] = [];
  for (const entry of await readDirSafe(userDataPath)) {
    const target = joinUnderRoot(userDataPath, entry.name);
    const stat = await lstatSafe(target);
    if (!stat || stat.isSymbolicLink()) continue;
    if (
      stat.isFile() &&
      (LEGACY_DB_BACKUP_RE.test(entry.name) || entry.name.startsWith('.mesh-bak-'))
    ) {
      items.push({ path: target, bytes: stat.size });
      continue;
    }
    if (entry.name.startsWith('.mesh-bak-') && stat.isDirectory()) {
      const measured = await measurePath(target);
      items.push({ path: target, bytes: measured.bytes, recursive: true });
    }
  }
  return makePlan('legacyDbBackups', items);
}

async function scanReticulumLegacyQuarantine(deps: AppDataCleanupDeps): Promise<CategoryPlan> {
  const userDataPath = deps.getUserDataPath();
  const now = deps.now?.() ?? Date.now();
  const cutoff = now - OLD_FILE_AGE_MS;
  let root: string;
  try {
    root = joinUnderRoot(userDataPath, 'reticulum', 'storage');
  } catch (err: unknown) {
    logCaughtDebug('app-data-cleanup:reticulum storage root invalid', err);
    return makePlan('reticulumLegacyQuarantine', []);
  }
  const items: PlannedItem[] = [];
  for (const entry of await readDirSafe(root)) {
    const isDir = isQuarantineDirName(entry.name);
    const isSibling = isQuarantineSiblingName(entry.name);
    if (!isDir && !isSibling) continue;
    const target = joinUnderRoot(root, entry.name);
    const stat = await lstatSafe(target);
    if (!stat || stat.isSymbolicLink()) continue;
    if (isDir && !stat.isDirectory()) continue;
    if (isSibling && !stat.isFile()) continue;
    if (stat.mtimeMs > cutoff) continue;
    const measured = isDir ? await measurePath(target) : { bytes: stat.size };
    items.push({ path: target, bytes: measured.bytes, recursive: isDir });
  }
  return makePlan('reticulumLegacyQuarantine', items);
}

function createAiModelPackManager(deps: AppDataCleanupDeps): AiModelPackManager {
  const directory = path.join(deps.getUserDataPath(), 'ai-models');
  return new AiModelPackManager({
    directory: () => directory,
    enabled: () => true,
    fetch: globalThis.fetch,
    onProgress: () => {
      // Scan/delete does not emit install progress.
    },
  });
}

async function scanRetiredAiModels(deps: AppDataCleanupDeps): Promise<CategoryPlan> {
  try {
    const modelsDir = path.join(deps.getUserDataPath(), 'ai-models');
    const stat = await lstatSafe(modelsDir);
    if (!stat?.isDirectory() || stat.isSymbolicLink()) return makePlan('retiredAiModels', []);
    const packs = createAiModelPackManager(deps);
    const models = await packs.list();
    const orphans = models.filter((model) => model.orphan === true && model.installed);
    if (orphans.length === 0) return makePlan('retiredAiModels', []);
    const ids = orphans.map((model) => model.id);
    const bytes = orphans.reduce((sum, model) => sum + Math.max(0, model.diskBytes), 0);
    return makeCallbackPlan('retiredAiModels', bytes, orphans.length, async () => {
      deps.stopAiHelpers?.();
      const current = await packs.list();
      const orphanIds = new Set(
        current
          .filter((model) => model.orphan === true && model.installed)
          .map((model) => model.id),
      );
      for (const id of ids) {
        if (orphanIds.has(id)) await packs.delete(id);
      }
    });
  } catch (err: unknown) {
    logCaughtDebug('app-data-cleanup:retired AI models', err);
    return makePlan('retiredAiModels', []);
  }
}

function getAiHelperPaths(deps: AppDataCleanupDeps): {
  userDir: string;
  userBinary: string;
  candidates: string[];
} {
  const userDir = path.join(deps.getUserDataPath(), 'ai-helper');
  const appPath = deps.getAppPath?.() ?? '';
  if (!appPath && !deps.isPackaged?.()) {
    return { userDir, userBinary: path.join(userDir, 'mesh-ai-mlx'), candidates: [] };
  }
  const helperRoot = deps.isPackaged?.()
    ? path.join(deps.getResourcesPath?.() ?? '', 'ai-helper')
    : path.join(appPath, 'resources', 'ai-helper', 'active');
  return {
    userDir,
    userBinary: path.join(userDir, 'mesh-ai-mlx'),
    candidates: [
      path.join(helperRoot, 'mesh-ai-mlx'),
      path.join(appPath, 'resources', 'ai-helper', 'staged', 'darwin', 'mesh-ai-mlx'),
      path.join(appPath, 'resources', 'ai-helper', 'mesh-ai-mlx'),
    ],
  };
}

async function scanStaleAiHelper(deps: AppDataCleanupDeps): Promise<CategoryPlan> {
  try {
    const paths = getAiHelperPaths(deps);
    if (paths.candidates.length === 0) return makePlan('staleAiHelper', []);
    const dirStat = await lstatSafe(paths.userDir);
    if (!dirStat?.isDirectory() || dirStat.isSymbolicLink()) return makePlan('staleAiHelper', []);
    let bundledFingerprint: string | null = null;
    for (const candidate of paths.candidates) {
      const fingerprint = await fingerprintMlxHelperInstall(candidate);
      if (fingerprint) {
        bundledFingerprint = fingerprint;
        break;
      }
    }
    if (!bundledFingerprint) return makePlan('staleAiHelper', []);
    const userFingerprint = await fingerprintMlxHelperInstall(paths.userBinary);
    if (userFingerprint === bundledFingerprint) return makePlan('staleAiHelper', []);
    const measured = await measureHelperDirectory(paths.userDir);
    if (measured.files <= 0) return makePlan('staleAiHelper', []);
    return makeCallbackPlan('staleAiHelper', measured.bytes, 1, async () => {
      deps.stopAiHelpers?.();
      await fs.promises.rm(paths.userDir, { recursive: true, force: true });
    });
  } catch (err: unknown) {
    logCaughtDebug('app-data-cleanup:stale AI helper', err);
    return makePlan('staleAiHelper', []);
  }
}

async function scanMecpAuditLog(deps: AppDataCleanupDeps): Promise<CategoryPlan> {
  if (!deps.clearMecpAuditLog) return makePlan('mecpAuditLog', []);
  const userDataPath = deps.getUserDataPath();
  const items: PlannedItem[] = [];
  for (const name of MECP_AUDIT_LOG_FILES) {
    const target = joinUnderRoot(userDataPath, name);
    const stat = await lstatSafe(target);
    if (!stat?.isFile() || stat.isSymbolicLink()) continue;
    items.push({ path: target, bytes: stat.size });
  }
  if (items.length === 0) return makePlan('mecpAuditLog', []);
  const bytes = items.reduce((sum, item) => sum + item.bytes, 0);
  return makeCallbackPlan('mecpAuditLog', bytes, items.length, deps.clearMecpAuditLog);
}

async function buildPlans(deps: AppDataCleanupDeps): Promise<CategoryPlan[]> {
  const userDataPath = deps.getUserDataPath();
  const scans: (() => Promise<CategoryPlan>)[] = [
    () => scanHeapSnapshots(userDataPath),
    () => scanOldAppLogs(userDataPath),
    () => scanCrashDumps(deps),
    () => scanElevationCache(deps),
    () => scanBrowserCaches(deps),
    () => scanLegacyDbBackups(userDataPath),
    () => scanReticulumLegacyQuarantine(deps),
    () => scanRetiredAiModels(deps),
    () => scanStaleAiHelper(deps),
    () => scanMecpAuditLog(deps),
  ];
  const plans: CategoryPlan[] = [];
  for (const scan of scans) {
    try {
      const plan = await scan();
      if (plan.itemCount > 0) plans.push(plan);
    } catch (err: unknown) {
      logCaughtDebug('app-data-cleanup:category scan failed', err);
    }
  }
  return plans;
}

/** Read-only scan of known app-data cleanup candidates. Never throws for missing paths. */
export async function scanAppDataCleanup(deps: AppDataCleanupDeps): Promise<AppDataCleanupSummary> {
  const plans = await buildPlans(deps);
  const categories: AppDataCleanupCategorySummary[] = plans.map((plan) => ({
    id: plan.id,
    bytes: plan.bytes,
    itemCount: plan.itemCount,
  }));
  return { categories };
}

async function deletePlanItems(items: readonly PlannedItem[]): Promise<{
  bytesFreed: number;
  itemsRemoved: number;
  failedCount: number;
}> {
  let bytesFreed = 0;
  let itemsRemoved = 0;
  let failedCount = 0;
  for (const item of items) {
    try {
      await fs.promises.rm(item.path, { recursive: item.recursive === true, force: true });
      bytesFreed += item.bytes;
      itemsRemoved += 1;
    } catch (err: unknown) {
      failedCount += 1;
      logCaughtDebug('app-data-cleanup:delete failed', err);
    }
  }
  return { bytesFreed, itemsRemoved, failedCount };
}

/** Delete selected cleanup categories after a fresh eligibility scan. */
export async function cleanAppDataCleanup(
  deps: AppDataCleanupDeps,
  categoryIds: readonly AppDataCleanupCategoryId[],
): Promise<AppDataCleanupResult> {
  const requested = new Set(categoryIds);
  const plans = await buildPlans(deps);
  const categories: AppDataCleanupCategoryResult[] = [];
  let totalBytesFreed = 0;
  for (const plan of plans) {
    if (!requested.has(plan.id)) continue;
    let result: AppDataCleanupCategoryResult;
    if (plan.run) {
      try {
        await plan.run();
        result = {
          id: plan.id,
          bytesFreed: plan.bytes,
          itemsRemoved: plan.itemCount,
          failedCount: 0,
        };
      } catch (err: unknown) {
        logCaughtDebug('app-data-cleanup:callback failed', err);
        result = {
          id: plan.id,
          bytesFreed: 0,
          itemsRemoved: 0,
          failedCount: 1,
        };
      }
    } else {
      const deleted = await deletePlanItems(plan.items);
      result = { id: plan.id, ...deleted };
    }
    totalBytesFreed += result.bytesFreed;
    categories.push(result);
  }
  return { categories, totalBytesFreed };
}
