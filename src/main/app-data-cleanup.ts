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
import { isPathInsideRoot, joinUnderRoot } from '../shared/pathUnderRoot';
import { MS_PER_DAY } from '../shared/timeConstants';
import { AiModelPackManager } from './ai/local/modelPackManager';
import { fingerprintMlxHelperInstall, measureHelperDirectory } from './ai/os/helperStaleness';
import { logCaughtDebug } from './caughtDebugLog';

export type BrowserSession = Pick<
  Session,
  'clearCache' | 'clearCodeCaches' | 'clearStorageData' | 'clearSharedDictionaryCache'
>;

export interface CleanupProgress {
  bytesFreed: number;
  itemsRemoved: number;
  failedCount: number;
}

export interface AppDataCleanupDeps {
  getUserDataPath: () => string;
  getCrashDumpsPath?: () => string | null | undefined;
  getBrowserSession?: () => BrowserSession | null;
  getAppPath?: () => string;
  getResourcesPath?: () => string;
  isPackaged?: () => boolean;
  stopAiHelpers?: () => void;
  notifyAiChanged?: () => void;
  clearElevationCache?: () => Promise<void>;
  clearMecpAuditLog?: () => Promise<CleanupProgress | undefined>;
  clearRrcHubAuditLog?: () => Promise<CleanupProgress | undefined>;
  now?: () => number;
}

const OLD_FILE_AGE_MS = 7 * MS_PER_DAY;
const MAX_SCAN_WORK = 50_000;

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
const RRC_HUB_AUDIT_FILE = 'rrc_hub_audit.json';

interface PlannedItem {
  path: string;
  bytes: number;
  recursive?: boolean;
  /** Base directory under which this path was enumerated for delete-time containment checks. */
  root?: string;
}

interface CategoryPlan {
  id: AppDataCleanupCategoryId;
  bytes: number;
  itemCount: number;
  items: PlannedItem[];
  run?: (progress: CleanupProgress) => Promise<void>;
}

interface WorkBudget {
  remaining: number;
}

interface ScanContext {
  deps: AppDataCleanupDeps;
  profileRoot: string;
  budget: WorkBudget;
}

interface PlanBuildResult {
  plans: CategoryPlan[];
  failures: Map<AppDataCleanupCategoryId, number>;
  profileRoot: string | null;
}

function newBudget(): WorkBudget {
  return { remaining: MAX_SCAN_WORK };
}

function consumeWork(budget: WorkBudget): void {
  if (budget.remaining <= 0) throw new Error('cleanup scan work budget exceeded');
  budget.remaining -= 1;
}

function errorCode(err: unknown): string | undefined {
  return err && typeof err === 'object' && 'code' in err
    ? String((err as { code?: unknown }).code)
    : undefined;
}

function isMissingPathError(err: unknown): boolean {
  const code = errorCode(err);
  return code === 'ENOENT' || code === 'ENOTDIR';
}

async function lstatOrNull(target: string): Promise<fs.Stats | null> {
  try {
    return await fs.promises.lstat(target);
  } catch (err: unknown) {
    if (isMissingPathError(err)) return null;
    throw err;
  }
}

async function readDirBounded(dir: string, budget: WorkBudget): Promise<string[]> {
  const handle = await fs.promises.opendir(dir).catch((err: unknown) => {
    if (isMissingPathError(err)) return null;
    throw err;
  });
  if (!handle) return [];
  const names: string[] = [];
  try {
    for await (const entry of handle) {
      consumeWork(budget);
      names.push(entry.name);
    }
  } finally {
    await handle.close().catch(() => {
      // catch-no-log-ok directory stream already closed by iterator completion/error
    });
  }
  return names;
}

async function resolveProfileRoot(userDataPath: string): Promise<string | null> {
  try {
    return await fs.promises.realpath(userDataPath);
  } catch (err: unknown) {
    if (isMissingPathError(err)) return null;
    throw err;
  }
}

/** Resolve a directory below a real base while rejecting symlinked ancestors or leaves. */
async function resolveContainedDirectory(
  baseDir: string,
  ...segments: string[]
): Promise<string | null> {
  let current = baseDir;
  for (const segment of segments) {
    const next = joinUnderRoot(current, segment);
    const stat = await lstatOrNull(next);
    if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) return null;
    current = next;
  }
  return current;
}

async function verifyContainedAncestors(profileRoot: string, target: string): Promise<void> {
  if (!isPathInsideRoot(profileRoot, target)) throw new Error('cleanup target outside profile');
  const relative = path.relative(profileRoot, target);
  const parts = relative.split(path.sep).filter((part) => part.length > 0);
  let current = profileRoot;
  for (let index = 0; index < parts.length - 1; index += 1) {
    current = joinUnderRoot(current, parts[index]);
    const stat = await lstatOrNull(current);
    if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new Error('unsafe cleanup ancestor');
    }
  }
}

async function measurePath(
  target: string,
  budget: WorkBudget,
): Promise<{ bytes: number; files: number }> {
  let bytes = 0;
  let files = 0;
  const stack = [target];
  while (stack.length > 0) {
    consumeWork(budget);
    const current = stack.pop();
    if (!current) break;
    const stat = await lstatOrNull(current);
    if (!stat || stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) {
      for (const entry of await readDirBounded(current, budget)) {
        stack.push(joinUnderRoot(current, entry));
      }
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
  opts: {
    budget: WorkBudget;
    recursive?: boolean;
    minAgeMs?: number;
    now?: number;
    itemRoot?: string;
  },
): Promise<PlannedItem[]> {
  const items: PlannedItem[] = [];
  const cutoff = opts.minAgeMs != null && opts.now != null ? opts.now - opts.minAgeMs : undefined;
  const stack = [root];
  while (stack.length > 0) {
    consumeWork(opts.budget);
    const current = stack.pop();
    if (!current) break;
    const stat = await lstatOrNull(current);
    if (!stat || stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) {
      if (!opts.recursive) continue;
      for (const entry of await readDirBounded(current, opts.budget)) {
        stack.push(joinUnderRoot(current, entry));
      }
      continue;
    }
    if (!stat.isFile()) continue;
    if (!matches(path.basename(current), stat)) continue;
    if (cutoff != null && stat.mtimeMs > cutoff) continue;
    items.push({ path: current, bytes: stat.size, root: opts.itemRoot ?? root });
  }
  return items;
}

async function scanFilesInRoot(
  root: string,
  names: (name: string, stat: fs.Stats) => boolean,
  budget: WorkBudget,
): Promise<PlannedItem[]> {
  const items: PlannedItem[] = [];
  for (const entry of await readDirBounded(root, budget)) {
    const target = joinUnderRoot(root, entry);
    const stat = await lstatOrNull(target);
    if (!stat || stat.isSymbolicLink()) continue;
    if (!names(entry, stat)) continue;
    items.push({ path: target, bytes: stat.size });
  }
  return items;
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
  run: (progress: CleanupProgress) => Promise<void>,
): CategoryPlan {
  return { id, bytes, itemCount, items: [], run };
}

function recordDelta(
  progress: CleanupProgress,
  before: { bytes: number; files: number },
  after: { bytes: number; files: number },
): void {
  progress.bytesFreed += Math.max(0, before.bytes - after.bytes);
  progress.itemsRemoved += Math.max(0, before.files - after.files);
}

async function scanHeapSnapshots(ctx: ScanContext): Promise<CategoryPlan> {
  const root = await resolveContainedDirectory(ctx.profileRoot, 'diagnostics');
  if (!root) return makePlan('heapSnapshots', []);
  const items = await scanFilesInRoot(
    root,
    (name, stat) => stat.isFile() && HEAP_SNAPSHOT_NAME_RE.test(name),
    ctx.budget,
  );
  return makePlan('heapSnapshots', items);
}

async function scanOldAppLogs(ctx: ScanContext): Promise<CategoryPlan> {
  const items: PlannedItem[] = [];
  const backup = joinUnderRoot(ctx.profileRoot, 'mesh-client.log.1');
  const backupStat = await lstatOrNull(backup);
  if (backupStat?.isFile() && !backupStat.isSymbolicLink()) {
    items.push({ path: backup, bytes: backupStat.size });
  }
  for (const entry of await readDirBounded(ctx.profileRoot, ctx.budget)) {
    if (!LOG_STAGING_NAME_RE.test(entry)) continue;
    const target = joinUnderRoot(ctx.profileRoot, entry);
    const stat = await lstatOrNull(target);
    if (!stat?.isFile() || stat.isSymbolicLink()) continue;
    items.push({ path: target, bytes: stat.size });
  }
  return makePlan('oldAppLogs', items);
}

async function resolveCrashDumpRoot(ctx: ScanContext): Promise<string | null> {
  const root = ctx.deps.getCrashDumpsPath?.();
  if (!root) return null;
  if (isPathInsideRoot(ctx.profileRoot, root)) {
    const relative = path.relative(ctx.profileRoot, root);
    const parts = relative.split(path.sep).filter((part) => part.length > 0);
    if (parts.length === 0) return ctx.profileRoot;
    return resolveContainedDirectory(ctx.profileRoot, ...parts);
  }
  const stat = await lstatOrNull(root);
  if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) return null;
  return root;
}

async function scanCrashDumps(ctx: ScanContext): Promise<CategoryPlan> {
  const root = await resolveCrashDumpRoot(ctx);
  if (!root) return makePlan('crashDumps', []);
  const now = ctx.deps.now?.() ?? Date.now();
  const items = await scanDirectFiles(
    root,
    (name, stat) => stat.isFile() && name.toLowerCase().endsWith('.dmp'),
    {
      budget: ctx.budget,
      recursive: true,
      minAgeMs: OLD_FILE_AGE_MS,
      now,
      itemRoot: root,
    },
  );
  return makePlan('crashDumps', items);
}

async function measureElevationCacheFiles(
  profileRoot: string,
  budget: WorkBudget,
): Promise<{ bytes: number; files: number }> {
  const root = await resolveContainedDirectory(profileRoot, 'elevation-cache');
  if (!root) return { bytes: 0, files: 0 };
  let bytes = 0;
  let files = 0;
  const samples = joinUnderRoot(root, 'samples.json');
  const samplesStat = await lstatOrNull(samples);
  if (samplesStat?.isFile() && !samplesStat.isSymbolicLink()) {
    bytes += samplesStat.size;
    files += 1;
  }
  const hgtRoot = await resolveContainedDirectory(root, 'hgt');
  if (!hgtRoot) return { bytes, files };
  for (const name of await readDirBounded(hgtRoot, budget)) {
    if (!name.endsWith('.hgt')) continue;
    const target = joinUnderRoot(hgtRoot, name);
    const stat = await lstatOrNull(target);
    if (!stat?.isFile() || stat.isSymbolicLink()) continue;
    bytes += stat.size;
    files += 1;
  }
  return { bytes, files };
}

async function scanElevationCache(ctx: ScanContext): Promise<CategoryPlan> {
  if (!ctx.deps.clearElevationCache) return makePlan('elevationCache', []);
  const measured = await measureElevationCacheFiles(ctx.profileRoot, ctx.budget);
  if (measured.files <= 0) return makePlan('elevationCache', []);
  const profileRoot = ctx.profileRoot;
  const clear = ctx.deps.clearElevationCache;
  return makeCallbackPlan('elevationCache', measured.bytes, measured.files, async (progress) => {
    const before = await measureElevationCacheFiles(profileRoot, newBudget());
    try {
      await clear();
    } finally {
      const after = await measureElevationCacheFiles(profileRoot, newBudget());
      recordDelta(progress, before, after);
    }
  });
}

async function measureBrowserCacheDirs(
  profileRoot: string,
  budget: WorkBudget,
): Promise<{ bytes: number; files: number }> {
  let bytes = 0;
  let files = 0;
  for (const dir of BROWSER_CACHE_DIRS) {
    const root = await resolveContainedDirectory(profileRoot, dir);
    if (!root) continue;
    const measured = await measurePath(root, budget);
    bytes += measured.bytes;
    files += measured.files;
  }
  return { bytes, files };
}

async function scanBrowserCaches(ctx: ScanContext): Promise<CategoryPlan> {
  if (!ctx.deps.getBrowserSession) return makePlan('browserCaches', []);
  const measured = await measureBrowserCacheDirs(ctx.profileRoot, ctx.budget);
  if (measured.files <= 0) return makePlan('browserCaches', []);
  const profileRoot = ctx.profileRoot;
  const deps = ctx.deps;
  return makeCallbackPlan('browserCaches', measured.bytes, measured.files, async (progress) => {
    const session = deps.getBrowserSession?.();
    if (!session) throw new Error('browser session unavailable');
    let remaining = await measureBrowserCacheDirs(profileRoot, newBudget());
    const steps: (() => Promise<void>)[] = [
      () => session.clearCache(),
      () => session.clearCodeCaches({ urls: [] }),
      () => session.clearStorageData({ storages: ['shadercache'] }),
      () => session.clearSharedDictionaryCache(),
    ];
    for (const step of steps) {
      try {
        await step();
      } catch (err: unknown) {
        progress.failedCount += 1;
        logCaughtDebug('app-data-cleanup:browser cache clear failed', err);
      }
      const after = await measureBrowserCacheDirs(profileRoot, newBudget());
      recordDelta(progress, remaining, after);
      remaining = after;
    }
  });
}

async function scanLegacyDbBackups(ctx: ScanContext): Promise<CategoryPlan> {
  const items: PlannedItem[] = [];
  for (const entry of await readDirBounded(ctx.profileRoot, ctx.budget)) {
    const target = joinUnderRoot(ctx.profileRoot, entry);
    const stat = await lstatOrNull(target);
    if (!stat || stat.isSymbolicLink()) continue;
    if (stat.isFile() && (LEGACY_DB_BACKUP_RE.test(entry) || entry.startsWith('.mesh-bak-'))) {
      items.push({ path: target, bytes: stat.size });
      continue;
    }
    if (entry.startsWith('.mesh-bak-') && stat.isDirectory()) {
      const measured = await measurePath(target, ctx.budget);
      items.push({ path: target, bytes: measured.bytes, recursive: true });
    }
  }
  return makePlan('legacyDbBackups', items);
}

async function scanReticulumLegacyQuarantine(ctx: ScanContext): Promise<CategoryPlan> {
  const root = await resolveContainedDirectory(ctx.profileRoot, 'reticulum', 'storage');
  if (!root) return makePlan('reticulumLegacyQuarantine', []);
  const now = ctx.deps.now?.() ?? Date.now();
  const cutoff = now - OLD_FILE_AGE_MS;
  const items: PlannedItem[] = [];
  for (const entry of await readDirBounded(root, ctx.budget)) {
    const isDirName = isQuarantineDirName(entry);
    const isSiblingName = isQuarantineSiblingName(entry);
    if (!isDirName && !isSiblingName) continue;
    const target = joinUnderRoot(root, entry);
    const stat = await lstatOrNull(target);
    if (!stat || stat.isSymbolicLink()) continue;
    if (isDirName && !stat.isDirectory()) continue;
    if (isSiblingName && !stat.isDirectory() && !stat.isFile()) continue;
    if (stat.mtimeMs > cutoff) continue;
    const recursive = stat.isDirectory();
    const measured = recursive ? await measurePath(target, ctx.budget) : { bytes: stat.size };
    items.push({ path: target, bytes: measured.bytes, recursive });
  }
  return makePlan('reticulumLegacyQuarantine', items);
}

function createAiModelPackManager(modelsDir: string): AiModelPackManager {
  return new AiModelPackManager({
    directory: () => modelsDir,
    enabled: () => true,
    fetch: globalThis.fetch,
    onProgress: () => {
      // Scan/delete does not emit install progress.
    },
  });
}

async function scanRetiredAiModels(ctx: ScanContext): Promise<CategoryPlan> {
  const modelsDir = await resolveContainedDirectory(ctx.profileRoot, 'ai-models');
  if (!modelsDir) return makePlan('retiredAiModels', []);
  const packs = createAiModelPackManager(modelsDir);
  const models = await packs.list();
  const orphans = models.filter((model) => model.orphan === true && model.installed);
  if (orphans.length === 0) return makePlan('retiredAiModels', []);
  const ids = orphans.map((model) => model.id);
  const bytes = orphans.reduce((sum, model) => sum + Math.max(0, model.diskBytes), 0);
  return makeCallbackPlan('retiredAiModels', bytes, orphans.length, async (progress) => {
    try {
      ctx.deps.stopAiHelpers?.();
      const current = await packs.list();
      const currentOrphans = new Map(
        current
          .filter((model) => model.orphan === true && model.installed)
          .map((model) => [model.id, Math.max(0, model.diskBytes)]),
      );
      for (const id of ids) {
        const diskBytes = currentOrphans.get(id);
        if (diskBytes === undefined) continue;
        try {
          await packs.delete(id);
          progress.bytesFreed += diskBytes;
          progress.itemsRemoved += 1;
        } catch (err: unknown) {
          progress.failedCount += 1;
          logCaughtDebug('app-data-cleanup:retired AI model delete failed', err);
        }
      }
    } finally {
      ctx.deps.notifyAiChanged?.();
    }
  });
}

function getAiHelperCandidatePaths(deps: AppDataCleanupDeps): string[] {
  const appPath = deps.getAppPath?.() ?? '';
  if (!appPath && !deps.isPackaged?.()) return [];
  const helperRoot = deps.isPackaged?.()
    ? path.join(deps.getResourcesPath?.() ?? '', 'ai-helper')
    : path.join(appPath, 'resources', 'ai-helper', 'active');
  return [
    path.join(helperRoot, 'mesh-ai-mlx'),
    path.join(appPath, 'resources', 'ai-helper', 'staged', 'darwin', 'mesh-ai-mlx'),
    path.join(appPath, 'resources', 'ai-helper', 'mesh-ai-mlx'),
  ];
}

async function scanStaleAiHelper(ctx: ScanContext): Promise<CategoryPlan> {
  const userDir = await resolveContainedDirectory(ctx.profileRoot, 'ai-helper');
  if (!userDir) return makePlan('staleAiHelper', []);
  const userBinary = joinUnderRoot(userDir, 'mesh-ai-mlx');
  const candidates = getAiHelperCandidatePaths(ctx.deps);
  if (candidates.length === 0) return makePlan('staleAiHelper', []);
  let bundledFingerprint: string | null = null;
  for (const candidate of candidates) {
    const fingerprint = await fingerprintMlxHelperInstall(candidate);
    if (fingerprint) {
      bundledFingerprint = fingerprint;
      break;
    }
  }
  if (!bundledFingerprint) return makePlan('staleAiHelper', []);
  const userFingerprint = await fingerprintMlxHelperInstall(userBinary);
  if (userFingerprint === bundledFingerprint) return makePlan('staleAiHelper', []);
  const measured = await measureHelperDirectory(userDir);
  if (measured.files <= 0) return makePlan('staleAiHelper', []);
  return makeCallbackPlan('staleAiHelper', measured.bytes, measured.files, async (progress) => {
    try {
      const before = await measureHelperDirectory(userDir);
      try {
        ctx.deps.stopAiHelpers?.();
        await fs.promises.rm(userDir, { recursive: true, force: true });
      } finally {
        const after = await measureHelperDirectory(userDir);
        recordDelta(progress, before, after);
      }
    } finally {
      ctx.deps.notifyAiChanged?.();
    }
  });
}

async function scanMecpAuditLog(ctx: ScanContext): Promise<CategoryPlan> {
  if (!ctx.deps.clearMecpAuditLog) return makePlan('mecpAuditLog', []);
  const items: PlannedItem[] = [];
  for (const name of MECP_AUDIT_LOG_FILES) {
    const target = joinUnderRoot(ctx.profileRoot, name);
    const stat = await lstatOrNull(target);
    if (!stat?.isFile() || stat.isSymbolicLink()) continue;
    items.push({ path: target, bytes: stat.size });
  }
  if (items.length === 0) return makePlan('mecpAuditLog', []);
  const bytes = items.reduce((sum, item) => sum + item.bytes, 0);
  const clear = ctx.deps.clearMecpAuditLog;
  return makeCallbackPlan('mecpAuditLog', bytes, items.length, async (progress) => {
    const result = await clear();
    if (!result) return;
    progress.bytesFreed += Math.max(0, result.bytesFreed);
    progress.itemsRemoved += Math.max(0, result.itemsRemoved);
    progress.failedCount += Math.max(0, result.failedCount);
  });
}

async function scanRrcHubAuditLog(ctx: ScanContext): Promise<CategoryPlan> {
  const root = await resolveContainedDirectory(ctx.profileRoot, 'reticulum', 'storage');
  if (!root) return makePlan('rrcHubAuditLog', []);
  const target = joinUnderRoot(root, RRC_HUB_AUDIT_FILE);
  const stat = await lstatOrNull(target);
  if (!stat?.isFile() || stat.isSymbolicLink() || stat.size === 0) {
    return makePlan('rrcHubAuditLog', []);
  }
  const clear = ctx.deps.clearRrcHubAuditLog;
  if (clear) {
    return makeCallbackPlan('rrcHubAuditLog', stat.size, 1, async (progress) => {
      const result = await clear();
      if (!result) return;
      progress.bytesFreed += Math.max(0, result.bytesFreed);
      progress.itemsRemoved += Math.max(0, result.itemsRemoved);
      progress.failedCount += Math.max(0, result.failedCount);
    });
  }
  return makePlan('rrcHubAuditLog', [{ path: target, bytes: stat.size, root }]);
}

const SCAN_SPECS: {
  id: AppDataCleanupCategoryId;
  scan: (ctx: ScanContext) => Promise<CategoryPlan>;
}[] = [
  { id: 'heapSnapshots', scan: scanHeapSnapshots },
  { id: 'oldAppLogs', scan: scanOldAppLogs },
  { id: 'crashDumps', scan: scanCrashDumps },
  { id: 'elevationCache', scan: scanElevationCache },
  { id: 'browserCaches', scan: scanBrowserCaches },
  { id: 'legacyDbBackups', scan: scanLegacyDbBackups },
  { id: 'reticulumLegacyQuarantine', scan: scanReticulumLegacyQuarantine },
  { id: 'retiredAiModels', scan: scanRetiredAiModels },
  { id: 'staleAiHelper', scan: scanStaleAiHelper },
  { id: 'mecpAuditLog', scan: scanMecpAuditLog },
  { id: 'rrcHubAuditLog', scan: scanRrcHubAuditLog },
];

async function buildPlans(deps: AppDataCleanupDeps): Promise<PlanBuildResult> {
  let profileRoot: string | null;
  try {
    profileRoot = await resolveProfileRoot(deps.getUserDataPath());
  } catch (err: unknown) {
    logCaughtDebug('app-data-cleanup:profile path failed', err);
    return {
      plans: [],
      failures: new Map(SCAN_SPECS.map((spec) => [spec.id, 1])),
      profileRoot: null,
    };
  }
  if (!profileRoot) return { plans: [], failures: new Map(), profileRoot: null };
  const plans: CategoryPlan[] = [];
  const failures = new Map<AppDataCleanupCategoryId, number>();
  for (const spec of SCAN_SPECS) {
    try {
      const plan = await spec.scan({
        deps,
        profileRoot,
        budget: newBudget(),
      });
      if (plan.itemCount > 0) plans.push(plan);
    } catch (err: unknown) {
      failures.set(spec.id, 1);
      logCaughtDebug(`app-data-cleanup:${spec.id} scan failed`, err);
    }
  }
  return { plans, failures, profileRoot };
}

/** Read-only scan of known app-data cleanup candidates. Never throws for missing paths. */
export async function scanAppDataCleanup(deps: AppDataCleanupDeps): Promise<AppDataCleanupSummary> {
  const { plans } = await buildPlans(deps);
  const categories: AppDataCleanupCategorySummary[] = plans.map((plan) => ({
    id: plan.id,
    bytes: plan.bytes,
    itemCount: plan.itemCount,
  }));
  return { categories };
}

async function deletePlanItems(
  profileRoot: string,
  items: readonly PlannedItem[],
): Promise<CleanupProgress> {
  const progress: CleanupProgress = { bytesFreed: 0, itemsRemoved: 0, failedCount: 0 };
  for (const item of items) {
    try {
      await verifyContainedAncestors(item.root ?? profileRoot, item.path);
      const stat = await lstatOrNull(item.path);
      if (!stat) continue;
      if (stat.isSymbolicLink()) {
        progress.failedCount += 1;
        continue;
      }
      let bytes = 0;
      if (item.recursive === true) {
        if (!stat.isDirectory()) {
          progress.failedCount += 1;
          continue;
        }
        const measured = await measurePath(item.path, newBudget());
        bytes = measured.bytes;
      } else {
        if (!stat.isFile()) {
          progress.failedCount += 1;
          continue;
        }
        bytes = stat.size;
      }
      await fs.promises.rm(item.path, { recursive: item.recursive === true, force: true });
      progress.bytesFreed += bytes;
      progress.itemsRemoved += 1;
    } catch (err: unknown) {
      progress.failedCount += 1;
      logCaughtDebug('app-data-cleanup:delete failed', err);
    }
  }
  return progress;
}

/** Delete selected cleanup categories after a fresh eligibility scan. */
export async function cleanAppDataCleanup(
  deps: AppDataCleanupDeps,
  categoryIds: readonly AppDataCleanupCategoryId[],
): Promise<AppDataCleanupResult> {
  const requested = new Set(categoryIds);
  const { plans, failures, profileRoot } = await buildPlans(deps);
  const categories: AppDataCleanupCategoryResult[] = [];
  let totalBytesFreed = 0;
  for (const plan of plans) {
    if (!requested.has(plan.id)) continue;
    let progress: CleanupProgress;
    if (plan.run) {
      progress = { bytesFreed: 0, itemsRemoved: 0, failedCount: 0 };
      try {
        await plan.run(progress);
      } catch (err: unknown) {
        progress.failedCount += 1;
        logCaughtDebug('app-data-cleanup:callback failed', err);
      }
    } else if (profileRoot) {
      progress = await deletePlanItems(profileRoot, plan.items);
    } else {
      progress = { bytesFreed: 0, itemsRemoved: 0, failedCount: 0 };
    }
    const result: AppDataCleanupCategoryResult = { id: plan.id, ...progress };
    totalBytesFreed += result.bytesFreed;
    categories.push(result);
  }
  for (const spec of SCAN_SPECS) {
    if (!requested.has(spec.id)) continue;
    const failedCount = failures.get(spec.id);
    if (failedCount === undefined) continue;
    categories.push({
      id: spec.id,
      bytesFreed: 0,
      itemsRemoved: 0,
      failedCount,
    });
  }
  return { categories, totalBytesFreed };
}
