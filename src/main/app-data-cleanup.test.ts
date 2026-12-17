import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MS_PER_DAY } from '../shared/timeConstants';
import { cleanAppDataCleanup, scanAppDataCleanup } from './app-data-cleanup';

const NOW = Date.UTC(2026, 11, 15, 12, 0, 0);
const OLD = new Date(NOW - 30 * MS_PER_DAY);
const RECENT = new Date(NOW - 1 * MS_PER_DAY);

function write(filePath: string, content = 'x', mtime?: Date): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
  if (mtime) fs.utimesSync(filePath, mtime, mtime);
}

function makeHelper(dir: string, binaryContent: string): void {
  write(path.join(dir, 'mesh-ai-mlx'), binaryContent);
  write(
    path.join(dir, 'mlx-swift_Cmlx.bundle', 'Contents', 'Resources', 'default.metallib'),
    'bundle',
  );
}

function fakeBrowserSession() {
  return {
    clearCache: vi.fn().mockResolvedValue(undefined),
    clearCodeCaches: vi.fn().mockResolvedValue(undefined),
    clearStorageData: vi.fn().mockResolvedValue(undefined),
    clearSharedDictionaryCache: vi.fn().mockResolvedValue(undefined),
  };
}

describe('app data cleanup', () => {
  let userData: string;
  let crashDumps: string;
  let appPath: string;
  let resourcesPath: string;

  beforeEach(() => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-app-cleanup-'));
    userData = path.join(root, 'userdata');
    crashDumps = path.join(root, 'crashdumps');
    appPath = path.join(root, 'app');
    resourcesPath = path.join(root, 'resources');
    fs.mkdirSync(userData, { recursive: true });
    fs.mkdirSync(crashDumps, { recursive: true });
    fs.mkdirSync(appPath, { recursive: true });
    fs.mkdirSync(resourcesPath, { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(path.dirname(userData), { recursive: true, force: true });
  });

  function deps(overrides: Partial<Parameters<typeof scanAppDataCleanup>[0]> = {}) {
    return {
      getUserDataPath: () => userData,
      getCrashDumpsPath: () => crashDumps,
      getAppPath: () => appPath,
      getResourcesPath: () => resourcesPath,
      isPackaged: () => false,
      now: () => NOW,
      ...overrides,
    };
  }

  it('scans and removes only known heap snapshots, old log copies, and old crash dumps', async () => {
    const snapshot = path.join(
      userData,
      'diagnostics',
      'renderer-2026-12-15T10-00-00-000Z.heapsnapshot',
    );
    const otherDiagnostic = path.join(userData, 'diagnostics', 'notes.txt');
    write(snapshot, 'snapshot');
    write(otherDiagnostic, 'keep');
    const oldLog = path.join(userData, 'mesh-client.log.1');
    const stagingLog = path.join(userData, 'mesh-client.log.1.staging-123-456');
    const activeLog = path.join(userData, 'mesh-client.log');
    write(oldLog, 'oldlog');
    write(stagingLog, 'staging');
    write(activeLog, 'active');
    const oldDump = path.join(crashDumps, 'pending', 'old.dmp');
    const recentDump = path.join(crashDumps, 'pending', 'recent.dmp');
    const settings = path.join(crashDumps, 'settings.dat');
    write(oldDump, 'old-dump', OLD);
    write(recentDump, 'recent-dump', RECENT);
    write(settings, 'settings', OLD);

    const summary = await scanAppDataCleanup(deps());
    expect(summary.categories.map((c) => c.id)).toEqual([
      'heapSnapshots',
      'oldAppLogs',
      'crashDumps',
    ]);

    const result = await cleanAppDataCleanup(deps(), ['heapSnapshots', 'oldAppLogs', 'crashDumps']);
    expect(result.totalBytesFreed).toBeGreaterThan(0);
    expect(fs.existsSync(snapshot)).toBe(false);
    expect(fs.existsSync(oldLog)).toBe(false);
    expect(fs.existsSync(stagingLog)).toBe(false);
    expect(fs.existsSync(oldDump)).toBe(false);
    expect(fs.existsSync(otherDiagnostic)).toBe(true);
    expect(fs.existsSync(activeLog)).toBe(true);
    expect(fs.existsSync(recentDump)).toBe(true);
    expect(fs.existsSync(settings)).toBe(true);
  });

  it('removes legacy DB backups without touching the live database or sidecars', async () => {
    const bak = path.join(userData, 'mesh-client.db.bak');
    const pre = path.join(userData, 'mesh-client.db.pre-channel-repair');
    const stagingDir = path.join(userData, '.mesh-bak-stale');
    const live = path.join(userData, 'mesh-client.db');
    const wal = path.join(userData, 'mesh-client.db-wal');
    const shm = path.join(userData, 'mesh-client.db-shm');
    const journal = path.join(userData, 'mesh-client.db-journal');
    const manual = path.join(userData, 'mesh-client.db.manual');
    write(bak, 'backup');
    write(pre, 'prepair');
    write(path.join(stagingDir, 'snap.db'), 'staged');
    write(live, 'main');
    write(wal, 'wal');
    write(shm, 'shm');
    write(journal, 'journal');
    write(manual, 'manual');

    const diff = await scanAppDataCleanup(deps());
    expect(diff.categories.find((c) => c.id === 'legacyDbBackups')).toMatchObject({
      itemCount: 3,
    });

    await cleanAppDataCleanup(deps(), ['legacyDbBackups']);
    expect(fs.existsSync(bak)).toBe(false);
    expect(fs.existsSync(pre)).toBe(false);
    expect(fs.existsSync(stagingDir)).toBe(false);
    for (const kept of [live, wal, shm, journal, manual]) expect(fs.existsSync(kept)).toBe(true);
  });

  it('removes only old Reticulum oversized-legacy quarantine entries', async () => {
    const storage = path.join(userData, 'reticulum', 'storage');
    const oldQuarantine = path.join(storage, 'propagation.oversized-legacy-123');
    const oldLock = path.join(storage, 'propagation.oversized-legacy-123.store-lock');
    const recentQuarantine = path.join(storage, 'propagation.oversized-legacy-456');
    const active = path.join(storage, 'propagation.v2');
    const migration = path.join(storage, 'propagation.migration');
    write(path.join(oldQuarantine, 'blob'), 'legacy');
    fs.utimesSync(oldQuarantine, OLD, OLD);
    write(oldLock, 'lock', OLD);
    write(path.join(recentQuarantine, 'blob'), 'recent');
    fs.utimesSync(recentQuarantine, RECENT, RECENT);
    write(path.join(active, 'blob'), 'active', OLD);
    write(migration, 'migration', OLD);

    const summary = await scanAppDataCleanup(deps());
    expect(summary.categories.find((c) => c.id === 'reticulumLegacyQuarantine')?.itemCount).toBe(2);

    await cleanAppDataCleanup(deps(), ['reticulumLegacyQuarantine']);
    expect(fs.existsSync(oldQuarantine)).toBe(false);
    expect(fs.existsSync(oldLock)).toBe(false);
    expect(fs.existsSync(recentQuarantine)).toBe(true);
    expect(fs.existsSync(active)).toBe(true);
    expect(fs.existsSync(migration)).toBe(true);
  });

  it('cleans elevation, browser, retired AI, stale helper, and MECP categories', async () => {
    write(path.join(userData, 'elevation-cache', 'hgt', 'N39W105.hgt'), 'hgt');
    write(path.join(userData, 'elevation-cache', 'samples.json'), '{}');
    write(path.join(userData, 'Cache', 'data_0'), 'cache');
    write(path.join(userData, 'Code Cache', 'js', 'index'), 'code');
    write(path.join(userData, 'mecp-received.log'), 'mecp');
    write(path.join(userData, 'mecp-received.log.1'), 'mecp-old');
    write(path.join(userData, 'ai-models', 'old-model', 'model.bin'), 'old');
    makeHelper(path.join(appPath, 'resources', 'ai-helper', 'active'), 'new-helper');
    makeHelper(path.join(userData, 'ai-helper'), 'old-helper');

    const clearElevationCache = vi.fn().mockResolvedValue(undefined);
    const clearMecpAuditLog = vi.fn().mockResolvedValue(undefined);
    const stopAiHelpers = vi.fn();
    const session = fakeBrowserSession();
    const cleanupDeps = deps({
      clearElevationCache,
      clearMecpAuditLog,
      stopAiHelpers,
      getBrowserSession: () => session,
    });

    const summary = await scanAppDataCleanup(cleanupDeps);
    expect(summary.categories.map((c) => c.id)).toEqual([
      'elevationCache',
      'browserCaches',
      'retiredAiModels',
      'staleAiHelper',
      'mecpAuditLog',
    ]);
    expect(summary.categories.find((c) => c.id === 'mecpAuditLog')?.itemCount).toBe(2);
    expect(summary.categories.find((c) => c.id === 'retiredAiModels')?.itemCount).toBe(1);
    // Elevation and browser cleanup only run through callbacks, not raw deletion.
    expect(fs.existsSync(path.join(userData, 'elevation-cache', 'samples.json'))).toBe(true);
    expect(fs.existsSync(path.join(userData, 'Cache', 'data_0'))).toBe(true);

    const result = await cleanAppDataCleanup(cleanupDeps, [
      'elevationCache',
      'browserCaches',
      'retiredAiModels',
      'staleAiHelper',
      'mecpAuditLog',
    ]);
    expect(clearElevationCache).toHaveBeenCalledTimes(1);
    expect(session.clearCache).toHaveBeenCalledTimes(1);
    expect(session.clearCodeCaches).toHaveBeenCalledWith({ urls: [] });
    expect(session.clearStorageData).toHaveBeenCalledWith({ storages: ['shadercache'] });
    expect(session.clearSharedDictionaryCache).toHaveBeenCalledTimes(1);
    expect(clearMecpAuditLog).toHaveBeenCalledTimes(1);
    expect(stopAiHelpers).toHaveBeenCalled();
    expect(fs.existsSync(path.join(userData, 'ai-models', 'old-model'))).toBe(false);
    expect(fs.existsSync(path.join(userData, 'ai-helper'))).toBe(false);
    expect(
      fs.existsSync(path.join(appPath, 'resources', 'ai-helper', 'active', 'mesh-ai-mlx')),
    ).toBe(true);
    expect(result.categories.every((c) => c.failedCount === 0)).toBe(true);
  });

  it('omits unavailable callback categories and reports callback failures', async () => {
    write(path.join(userData, 'Cache', 'data_0'), 'cache');
    write(path.join(userData, 'elevation-cache', 'hgt', 'N39W105.hgt'), 'hgt');
    write(path.join(userData, 'mecp-received.log'), 'mecp');
    const summary = await scanAppDataCleanup(deps());
    expect(summary.categories).toEqual([]);

    const failingSession = {
      ...fakeBrowserSession(),
      clearCache: vi.fn().mockRejectedValue(new Error('session busy')),
    };
    const failing = deps({
      getBrowserSession: () => failingSession,
    });
    const result = await cleanAppDataCleanup(failing, ['browserCaches']);
    expect(result.categories).toEqual([
      { id: 'browserCaches', bytesFreed: 0, itemsRemoved: 0, failedCount: 1 },
    ]);
    expect(result.totalBytesFreed).toBe(0);
    // Nothing was deleted because the callback owns removal.
    expect(fs.existsSync(path.join(userData, 'Cache', 'data_0'))).toBe(true);
  });

  it('skips a stale AI helper when it matches the bundled helper', async () => {
    makeHelper(path.join(appPath, 'resources', 'ai-helper', 'active'), 'same-helper');
    makeHelper(path.join(userData, 'ai-helper'), 'same-helper');
    const summary = await scanAppDataCleanup(deps());
    expect(summary.categories).toEqual([]);
  });

  it('rejects symlinked cleanup ancestors under the profile and leaves outside files intact', async () => {
    if (process.platform === 'win32') return;
    const outside = path.join(path.dirname(userData), 'outside');
    const outsideSnapshot = path.join(
      outside,
      'diagnostics',
      'renderer-2026-12-15T10-00-00-000Z.heapsnapshot',
    );
    const outsideQuarantine = path.join(
      outside,
      'reticulum',
      'storage',
      'propagation.oversized-legacy-777',
      'blob',
    );
    write(outsideSnapshot, 'secret');
    write(outsideQuarantine, 'secret');
    fs.symlinkSync(path.join(outside, 'diagnostics'), path.join(userData, 'diagnostics'));
    fs.symlinkSync(path.join(outside, 'reticulum'), path.join(userData, 'reticulum'));

    const summary = await scanAppDataCleanup(deps());
    expect(summary.categories).toEqual([]);
    const result = await cleanAppDataCleanup(deps(), [
      'heapSnapshots',
      'reticulumLegacyQuarantine',
    ]);
    expect(result.categories).toEqual([]);
    expect(fs.existsSync(outsideSnapshot)).toBe(true);
    expect(fs.existsSync(outsideQuarantine)).toBe(true);
  });

  it('removes old quarantine sibling directories recursively without touching live stores', async () => {
    const storage = path.join(userData, 'reticulum', 'storage');
    const siblingDir = path.join(storage, 'propagation.oversized-legacy-999.migration');
    const live = path.join(storage, 'propagation.v2');
    write(path.join(siblingDir, 'nested', 'journal'), 'journal');
    fs.utimesSync(siblingDir, OLD, OLD);
    write(path.join(live, 'blob'), 'live');

    const summary = await scanAppDataCleanup(deps());
    expect(summary.categories.find((c) => c.id === 'reticulumLegacyQuarantine')).toMatchObject({
      itemCount: 1,
    });
    await cleanAppDataCleanup(deps(), ['reticulumLegacyQuarantine']);
    expect(fs.existsSync(siblingDir)).toBe(false);
    expect(fs.existsSync(live)).toBe(true);
  });

  it('measures only elevation cache files the cleanup removes and ignores leftover temp files', async () => {
    const cacheRoot = path.join(userData, 'elevation-cache');
    const samples = path.join(cacheRoot, 'samples.json');
    const hgt = path.join(cacheRoot, 'hgt', 'N39W105.hgt');
    const temp = path.join(cacheRoot, 'samples.123.456.tmp');
    write(samples, '{}');
    write(hgt, 'hgt');
    write(temp, 'partial');
    const clearElevationCache = vi.fn(() => {
      fs.rmSync(samples, { force: true });
      fs.rmSync(hgt, { force: true });
      return Promise.resolve();
    });
    const cleanupDeps = deps({ clearElevationCache });
    const summary = await scanAppDataCleanup(cleanupDeps);
    expect(summary.categories.find((c) => c.id === 'elevationCache')).toEqual({
      id: 'elevationCache',
      bytes: 5,
      itemCount: 2,
    });
    const result = await cleanAppDataCleanup(cleanupDeps, ['elevationCache']);
    expect(result.categories).toEqual([
      { id: 'elevationCache', bytesFreed: 5, itemsRemoved: 2, failedCount: 0 },
    ]);
    expect(fs.existsSync(temp)).toBe(true);
    const rescan = await scanAppDataCleanup(cleanupDeps);
    expect(rescan.categories).toEqual([]);
  });

  it('treats skipped callbacks as zero removals and preserves partial progress on failure', async () => {
    write(path.join(userData, 'elevation-cache', 'samples.json'), '{}');
    const skipped = await cleanAppDataCleanup(deps({ clearElevationCache: vi.fn() }), [
      'elevationCache',
    ]);
    expect(skipped.categories).toEqual([
      { id: 'elevationCache', bytesFreed: 0, itemsRemoved: 0, failedCount: 0 },
    ]);
    expect(skipped.totalBytesFreed).toBe(0);

    write(path.join(userData, 'mecp-received.log'), 'mecp');
    const partial = await cleanAppDataCleanup(
      deps({
        clearMecpAuditLog: () =>
          Promise.resolve({ bytesFreed: 4, itemsRemoved: 1, failedCount: 1 }),
      }),
      ['mecpAuditLog'],
    );
    expect(partial.categories).toEqual([
      { id: 'mecpAuditLog', bytesFreed: 4, itemsRemoved: 1, failedCount: 1 },
    ]);
    expect(partial.totalBytesFreed).toBe(4);
  });

  it('reports category scan failures during cleanup instead of treating them as empty', async () => {
    const failing = deps({
      getCrashDumpsPath: () => {
        throw new Error('crash dump path unavailable');
      },
    });
    const result = await cleanAppDataCleanup(failing, ['crashDumps']);
    expect(result.categories).toEqual([
      { id: 'crashDumps', bytesFreed: 0, itemsRemoved: 0, failedCount: 1 },
    ]);
  });

  it('preserves partial browser cache progress when a later clear step fails', async () => {
    write(path.join(userData, 'Cache', 'data_0'), 'cache');
    const session = fakeBrowserSession();
    session.clearCache.mockImplementation(() => {
      fs.rmSync(path.join(userData, 'Cache', 'data_0'), { force: true });
      return Promise.resolve();
    });
    session.clearCodeCaches.mockRejectedValue(new Error('code cache busy'));
    const result = await cleanAppDataCleanup(deps({ getBrowserSession: () => session }), [
      'browserCaches',
    ]);
    expect(result.categories).toEqual([
      { id: 'browserCaches', bytesFreed: 5, itemsRemoved: 1, failedCount: 1 },
    ]);
  });
  it('cleans the RRC hub moderation audit without touching hub state', async () => {
    const storage = path.join(userData, 'reticulum', 'storage');
    write(path.join(storage, 'rrc_hub.json'), '{"rooms":{},"config":{}}');
    write(path.join(storage, 'rrc_hub_identity'), 'identity');
    write(path.join(storage, 'rrc_hub_audit.json'), '{"version":1,"entries":[1]}');
    const summary = await scanAppDataCleanup(deps());
    expect(summary.categories.find((c) => c.id === 'rrcHubAuditLog')?.itemCount).toBe(1);
    const result = await cleanAppDataCleanup(deps(), ['rrcHubAuditLog']);
    expect(result.categories[0]?.failedCount).toBe(0);
    expect(fs.existsSync(path.join(storage, 'rrc_hub_audit.json'))).toBe(false);
    expect(fs.existsSync(path.join(storage, 'rrc_hub.json'))).toBe(true);
    expect(fs.existsSync(path.join(storage, 'rrc_hub_identity'))).toBe(true);
  });

  it('prefers the sidecar-backed RRC hub audit clear callback when provided', async () => {
    const storage = path.join(userData, 'reticulum', 'storage');
    const auditPath = path.join(storage, 'rrc_hub_audit.json');
    const raw = '{"version":1,"entries":[1]}';
    const bytes = Buffer.byteLength(raw);
    write(auditPath, raw);
    const clearRrcHubAuditLog = vi.fn().mockImplementation(() => {
      fs.rmSync(auditPath, { force: true });
      return Promise.resolve({ bytesFreed: bytes, itemsRemoved: 1, failedCount: 0 });
    });
    const summary = await scanAppDataCleanup(deps({ clearRrcHubAuditLog }));
    expect(summary.categories.find((c) => c.id === 'rrcHubAuditLog')?.bytes).toBe(bytes);
    const result = await cleanAppDataCleanup(deps({ clearRrcHubAuditLog }), ['rrcHubAuditLog']);
    expect(clearRrcHubAuditLog).toHaveBeenCalledTimes(1);
    expect(result.categories[0]).toMatchObject({
      id: 'rrcHubAuditLog',
      bytesFreed: bytes,
      itemsRemoved: 1,
      failedCount: 0,
    });
  });
});
