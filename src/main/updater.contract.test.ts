// @vitest-environment node
import { createHash } from 'node:crypto';
import type * as FsMod from 'node:fs';
import { createRequire } from 'node:module';

import type { BrowserWindow, IpcMainInvokeEvent } from 'electron';
import { readFileSync } from 'fs';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as UpdateManifestMod from './updateManifest';
import {
  configureUpdaterRuntime,
  getCheckNowFromMenu,
  initUpdater,
  linuxShellEscapedInstallerPath,
  resetUpdaterForTest,
} from './updater';
import { assertIpcSender } from './validate-ipc-sender';

const PACKAGE_JSON = JSON.parse(
  readFileSync(join(__dirname, '..', '..', 'package.json'), 'utf-8'),
) as { dependencies?: Record<string, string> };

/**
 * updater.ts loads electron-updater through a runtime require() so dev mode
 * survives its absence. Vitest runs that require through the real Node module
 * system, so tests inject a fake module into the shared CJS cache.
 */
const cjsRequire = createRequire(join(__dirname, 'updater.ts'));
const ELECTRON_UPDATER_PATH = cjsRequire.resolve('electron-updater');

/**
 * Shared mutable harness: vi.mock factories run before test code, so the mocked
 * electron / electron-updater surface lives in vi.hoisted and each test
 * re-registers handlers by calling initUpdater() again.
 */
const harness = vi.hoisted(() => {
  type Listener = (info?: unknown) => void;
  const listeners = new Map<string, Listener[]>();
  /** In-memory `app_settings` KV backing the mocked database (auto-download toggle etc.). */
  const appSettings = new Map<string, string>();
  const getDatabase = vi.fn(() => ({
    prepareOnce: () => ({
      get: (key: string) => {
        const value = appSettings.get(key);
        return value === undefined ? undefined : { value };
      },
      run: (key: string, value: string) => {
        appSettings.set(key, value);
        return { changes: 1 };
      },
    }),
  }));
  return {
    listeners,
    autoUpdater: {
      autoDownload: undefined as boolean | undefined,
      autoInstallOnAppQuit: undefined as boolean | undefined,
      on(event: string, cb: Listener): void {
        listeners.set(event, [...(listeners.get(event) ?? []), cb]);
      },
      checkForUpdates: vi.fn((): Promise<unknown> => Promise.resolve()),
      downloadUpdate: vi.fn((): Promise<void> => Promise.resolve()),
      quitAndInstall: vi.fn(),
      /** Present on BaseUpdater (Windows/Linux). MacUpdater does not define it. */
      installerPath: null as string | null,
      /** Zip Squirrel.Mac is served. Set on every platform by electron-updater. */
      downloadedUpdateHelper: { file: null as string | null },
    },
    ipcHandlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
    send: vi.fn(),
    openExternal: vi.fn<(url: string) => Promise<void>>(),
    showItemInFolder: vi.fn<(filePath: string) => void>(),
    fetchAllGithubReleases: vi.fn<(...args: unknown[]) => Promise<unknown[]>>(),
    isPackaged: true,
    isOnline: true,
    electronUpdaterMissing: false,
    uninstallerError: null as string | null,
    appSettings,
    getDatabase,
  };
});

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof FsMod>();
  const nodePath = await import('node:path');
  const uninstaller = nodePath.join(
    nodePath.dirname(process.execPath),
    'Uninstall Mesh-client.exe',
  );
  const statSync = ((target: FsMod.PathLike, ...rest: unknown[]) => {
    if (target !== uninstaller) {
      return (actual.statSync as (...args: unknown[]) => unknown)(target, ...rest);
    }
    if (harness.uninstallerError) {
      throw Object.assign(new Error(harness.uninstallerError), { code: harness.uninstallerError });
    }
    return actual.statSync(process.execPath);
  }) as typeof actual.statSync;
  return { ...actual, default: { ...actual, statSync }, statSync };
});

vi.mock('electron', () => ({
  app: {
    getVersion: () => '5.32.0',
    get isPackaged() {
      return harness.isPackaged;
    },
  },
  ipcMain: {
    handle: vi.fn((channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) => {
      if (harness.ipcHandlers.has(channel)) {
        throw new Error(`Attempted to register a second handler for '${channel}'`);
      }
      harness.ipcHandlers.set(channel, fn);
    }),
  },
  shell: {
    openExternal: (url: string) => harness.openExternal(url),
    showItemInFolder: (filePath: string) => {
      harness.showItemInFolder(filePath);
    },
  },
  net: {
    isOnline: () => harness.isOnline,
  },
}));

vi.mock('./database', () => ({
  getDatabase: () => harness.getDatabase(),
}));

vi.mock('./log-service', async () => {
  const actual = await import('./sanitize-log-message');
  return { sanitizeLogMessage: actual.sanitizeLogMessage };
});

vi.mock('@/shared/fetchGithubReleases', () => ({
  fetchAllGithubReleases: (...args: unknown[]) => harness.fetchAllGithubReleases(...args),
}));

const manifestHarness = vi.hoisted(() => {
  const artifact = {
    name: 'Mesh-client-Setup-9.9.9.exe',
    size: 10,
    sha256: 'a'.repeat(64),
  };
  const manifest = {
    schemaVersion: 1 as const,
    product: 'mesh-client' as const,
    releaseVersion: '9.9.9',
    releaseTag: 'v9.9.9',
    manifestRevision: 42,
    issuedAt: '2026-12-01T00:00:00.000Z',
    expiresAt: '2099-12-01T00:00:00.000Z',
    artifacts: [artifact],
  };
  class MockUpdateManifestError extends Error {
    readonly code: string;
    constructor(code: string, message: string, cause?: unknown) {
      super(message, cause === undefined ? undefined : { cause });
      this.name = 'UpdateManifestError';
      this.code = code;
    }
  }
  return {
    artifact,
    manifest,
    verified: {
      manifest,
      signature: {
        schemaVersion: 1 as const,
        algorithm: 'ed25519' as const,
        keyId: 'f'.repeat(64),
        signature: 's',
      },
      keyId: 'f'.repeat(64),
      digest: 'b'.repeat(64),
    },
    loadVerifiedUpdateManifest: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
    verifyDownloadedUpdateFile: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
    UpdateManifestError: MockUpdateManifestError,
  };
});

vi.mock('./updateManifest', async (importOriginal) => {
  const actual = await importOriginal<typeof UpdateManifestMod>();
  return {
    ...actual,
    loadVerifiedUpdateManifest: (...args: unknown[]) =>
      manifestHarness.loadVerifiedUpdateManifest(...args),
    verifyDownloadedUpdateFile: (...args: unknown[]) =>
      manifestHarness.verifyDownloadedUpdateFile(...args),
    verifyDownloadedUpdateForVersion: async (
      verified: Parameters<typeof actual.verifyDownloadedUpdateForVersion>[0],
      expectedVersion: Parameters<typeof actual.verifyDownloadedUpdateForVersion>[1],
      downloadedVersion: Parameters<typeof actual.verifyDownloadedUpdateForVersion>[2],
      filePath: Parameters<typeof actual.verifyDownloadedUpdateForVersion>[3],
      nowMs: Parameters<typeof actual.verifyDownloadedUpdateForVersion>[4],
    ) => {
      const manifest = actual.requireManifestForDownloadedVersion(
        verified,
        expectedVersion,
        downloadedVersion,
        nowMs,
      );
      await manifestHarness.verifyDownloadedUpdateFile(filePath, manifest.manifest);
      return actual.requireManifestForDownloadedVersion(
        manifest,
        expectedVersion,
        downloadedVersion,
        Date.now(),
      );
    },
  };
});

const REAL_PLATFORM = process.platform;

const win = {
  isDestroyed: () => false,
  webContents: {
    isDestroyed: () => false,
    // updater.ts always forwards a payload slot; drop it when it is just undefined.
    send: (channel: string, ...rest: unknown[]) =>
      rest.length === 1 && rest[0] === undefined
        ? harness.send(channel)
        : harness.send(channel, ...rest),
  },
} as unknown as BrowserWindow;

const trustedEvent = {
  senderFrame: { url: 'file:///Applications/Mesh-client.app/Contents/Resources/app.asar/x.html' },
} as unknown as IpcMainInvokeEvent;

const untrustedEvent = {
  senderFrame: { url: 'https://evil.example/' },
} as unknown as IpcMainInvokeEvent;

const NEWER_RELEASE_ROW = {
  tag_name: 'v9.9.9',
  draft: false,
  prerelease: false,
  html_url: 'https://github.com/Colorado-Mesh/mesh-client/releases/tag/v9.9.9',
};

function setPlatform(platform: 'darwin' | 'win32' | 'linux'): void {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true });
}

function emitUpdaterEvent(event: string, info?: unknown): void {
  for (const cb of harness.listeners.get(event) ?? []) cb(info);
}

async function flushMicrotasks(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
}

function configureTestUpdaterRuntime(): void {
  configureUpdaterRuntime({
    getDatabase: harness.getDatabase as unknown as Parameters<
      typeof configureUpdaterRuntime
    >[0]['getDatabase'],
    assertIpcSender,
  });
}

function setup(platform: 'darwin' | 'win32' | 'linux' = 'darwin'): void {
  resetUpdaterForTest();
  configureTestUpdaterRuntime();
  harness.ipcHandlers.clear();
  harness.listeners.clear();
  setPlatform(platform);
  Reflect.deleteProperty(cjsRequire.cache, ELECTRON_UPDATER_PATH);
  if (harness.electronUpdaterMissing) {
    // A cached module whose exports getter throws makes the require() fail like
    // a missing dependency, exercising the GitHub Releases API fallback.
    const broken = {
      id: ELECTRON_UPDATER_PATH,
      filename: ELECTRON_UPDATER_PATH,
      loaded: true,
    } as NodeJS.Module;
    Object.defineProperty(broken, 'exports', {
      get(): never {
        throw new Error("Cannot find module 'electron-updater'");
      },
    });
    cjsRequire.cache[ELECTRON_UPDATER_PATH] = broken;
  } else {
    cjsRequire.cache[ELECTRON_UPDATER_PATH] = {
      id: ELECTRON_UPDATER_PATH,
      filename: ELECTRON_UPDATER_PATH,
      loaded: true,
      exports: { autoUpdater: harness.autoUpdater },
    } as NodeJS.Module;
  }
  initUpdater(win);
}

function handler(channel: string): (event: unknown, ...args: unknown[]) => unknown {
  const fn = harness.ipcHandlers.get(channel);
  expect(fn, `IPC handler ${channel} registered`).toBeDefined();
  return fn!;
}

beforeEach(() => {
  resetUpdaterForTest();
  harness.listeners.clear();
  harness.ipcHandlers.clear();
  harness.send.mockReset();
  harness.openExternal.mockReset().mockResolvedValue(undefined);
  harness.showItemInFolder.mockReset();
  harness.fetchAllGithubReleases.mockReset().mockResolvedValue([]);
  harness.autoUpdater.checkForUpdates.mockReset().mockResolvedValue(undefined);
  harness.autoUpdater.downloadUpdate.mockReset().mockResolvedValue(undefined);
  harness.autoUpdater.quitAndInstall.mockReset();
  harness.autoUpdater.installerPath = null;
  harness.autoUpdater.downloadedUpdateHelper.file = null;
  harness.autoUpdater.autoDownload = undefined;
  harness.autoUpdater.autoInstallOnAppQuit = undefined;
  harness.isPackaged = true;
  harness.isOnline = true;
  harness.electronUpdaterMissing = false;
  harness.uninstallerError = null;
  harness.appSettings.clear();
  harness.getDatabase.mockClear();
  manifestHarness.loadVerifiedUpdateManifest
    .mockReset()
    .mockResolvedValue(manifestHarness.verified);
  manifestHarness.verifyDownloadedUpdateFile
    .mockReset()
    .mockResolvedValue(manifestHarness.artifact);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'debug').mockImplementation(() => {});
});

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: REAL_PLATFORM, configurable: true });
  Reflect.deleteProperty(cjsRequire.cache, ELECTRON_UPDATER_PATH);
  vi.restoreAllMocks();
});

describe('updater behavior (electron-updater path)', () => {
  function mockAvailableResult(version = '9.9.9'): void {
    harness.autoUpdater.checkForUpdates.mockResolvedValueOnce({
      isUpdateAvailable: true,
      updateInfo: { version },
    });
  }

  async function checkWithAvailableUpdate(
    platform: 'darwin' | 'win32' | 'linux',
    opts: { autoDownload?: boolean } = {},
  ): Promise<void> {
    if (opts.autoDownload === false) {
      harness.appSettings.set('autoUpdateDownloadEnabled', '0');
    }
    setup(platform);
    mockAvailableResult();
    await handler('update:check')(trustedEvent);
  }

  async function emitDownloaded(version = '9.9.9'): Promise<void> {
    const downloadedFile = `/tmp/Mesh-client-Setup-${version}.exe`;
    harness.autoUpdater.downloadedUpdateHelper.file = downloadedFile;
    harness.autoUpdater.installerPath = process.platform === 'darwin' ? null : downloadedFile;
    emitUpdaterEvent('update-downloaded', {
      version,
      downloadedFile,
    });
    await flushMicrotasks();
  }

  it.each(['darwin', 'win32', 'linux'] as const)(
    'never lets electron-updater auto-download or auto-install before manifest verification on %s',
    (platform) => {
      setup(platform);
      expect(harness.autoUpdater.autoDownload).toBe(false);
      expect(harness.autoUpdater.autoInstallOnAppQuit).toBe(false);
      expect(harness.autoUpdater.quitAndInstall).not.toHaveBeenCalled();
    },
  );

  it.each(['darwin', 'win32', 'linux'] as const)(
    'announces an available update and auto-downloads it by default on %s after the signed manifest matches',
    async (platform) => {
      await checkWithAvailableUpdate(platform);
      expect(harness.autoUpdater.checkForUpdates).toHaveBeenCalledTimes(1);
      expect(harness.autoUpdater.downloadUpdate).toHaveBeenCalledTimes(1);
      expect(harness.send).toHaveBeenCalledWith('update:available', {
        version: '9.9.9',
        releaseUrl: 'https://github.com/Colorado-Mesh/mesh-client/releases/tag/v9.9.9',
        isPackaged: true,
        isMac: platform === 'darwin',
      });
    },
  );

  it.each(['darwin', 'win32', 'linux'] as const)(
    'still announces an available update without downloading when auto-download is off on %s',
    async (platform) => {
      await checkWithAvailableUpdate(platform, { autoDownload: false });
      expect(harness.autoUpdater.checkForUpdates).toHaveBeenCalledTimes(1);
      expect(harness.autoUpdater.downloadUpdate).not.toHaveBeenCalled();
      expect(harness.send).toHaveBeenCalledWith('update:available', {
        version: '9.9.9',
        releaseUrl: 'https://github.com/Colorado-Mesh/mesh-client/releases/tag/v9.9.9',
        isPackaged: true,
        isMac: platform === 'darwin',
      });
    },
  );

  it.each(['darwin', 'win32', 'linux'] as const)(
    'manual update:download downloads after a verified check when auto-download is off on %s',
    async (platform) => {
      await checkWithAvailableUpdate(platform, { autoDownload: false });
      await handler('update:download')(trustedEvent);
      expect(harness.autoUpdater.downloadUpdate).toHaveBeenCalledTimes(1);
    },
  );

  it('re-reads the auto-download toggle before each check so a runtime change applies without restart', async () => {
    harness.appSettings.set('autoUpdateDownloadEnabled', '0');
    setup('darwin');
    harness.autoUpdater.checkForUpdates
      .mockResolvedValueOnce({ isUpdateAvailable: true, updateInfo: { version: '9.9.9' } })
      .mockResolvedValueOnce({ isUpdateAvailable: true, updateInfo: { version: '9.9.9' } });

    await handler('update:check')(trustedEvent);
    expect(harness.autoUpdater.downloadUpdate).not.toHaveBeenCalled();

    harness.appSettings.set('autoUpdateDownloadEnabled', '1');
    await handler('update:check')(trustedEvent);
    expect(harness.autoUpdater.downloadUpdate).toHaveBeenCalledTimes(1);
  });

  it('turns auto-download off for a non-1 stored setting value', async () => {
    harness.appSettings.set('autoUpdateDownloadEnabled', 'yes');
    setup('darwin');
    mockAvailableResult();
    await handler('update:check')(trustedEvent);
    expect(harness.autoUpdater.downloadUpdate).not.toHaveBeenCalled();
  });

  it.each(['darwin', 'win32', 'linux'] as const)(
    'installs only via update:install after the downloaded file verifies against the manifest on %s',
    async (platform) => {
      setup(platform);
      expect(harness.autoUpdater.quitAndInstall).not.toHaveBeenCalled();

      await handler('update:install')(trustedEvent);
      expect(harness.autoUpdater.quitAndInstall).not.toHaveBeenCalled();
      expect(harness.send).toHaveBeenCalledWith('update:error', {
        message: 'No verified update download is ready to install',
        code: 'UPDATE_NOT_VERIFIED',
      });

      harness.send.mockClear();
      harness.appSettings.set('autoUpdateDownloadEnabled', '0');
      setup(platform);
      mockAvailableResult();
      await handler('update:check')(trustedEvent);
      await handler('update:download')(trustedEvent);
      await emitDownloaded();

      expect(harness.send).toHaveBeenCalledWith('update:downloaded');
      expect(manifestHarness.verifyDownloadedUpdateFile).toHaveBeenCalledWith(
        '/tmp/Mesh-client-Setup-9.9.9.exe',
        manifestHarness.manifest,
      );

      await handler('update:install')(trustedEvent);
      expect(harness.autoUpdater.quitAndInstall).toHaveBeenCalledWith(false, true);
    },
  );

  it('keeps an already verified download installable across a later silent check', async () => {
    await checkWithAvailableUpdate('darwin', { autoDownload: false });
    await handler('update:download')(trustedEvent);
    await emitDownloaded();
    expect(harness.send).toHaveBeenCalledWith('update:downloaded');

    harness.autoUpdater.checkForUpdates.mockResolvedValueOnce({
      isUpdateAvailable: false,
      updateInfo: { version: '9.9.8' },
    });
    await handler('update:check')(trustedEvent);
    await handler('update:install')(trustedEvent);
    expect(harness.autoUpdater.quitAndInstall).toHaveBeenCalledWith(false, true);
  });

  it('clears a verified download when the next download starts and rechecks the installer', async () => {
    await checkWithAvailableUpdate('linux', { autoDownload: false });
    await handler('update:download')(trustedEvent);
    await emitDownloaded();
    expect(harness.send).toHaveBeenCalledWith('update:downloaded');

    harness.appSettings.set('autoUpdateDownloadEnabled', '1');
    harness.send.mockClear();
    harness.autoUpdater.downloadUpdate.mockClear();
    mockAvailableResult();
    await handler('update:check')(trustedEvent);
    expect(harness.autoUpdater.downloadUpdate).toHaveBeenCalledTimes(1);
    await handler('update:install')(trustedEvent);
    expect(harness.autoUpdater.quitAndInstall).not.toHaveBeenCalled();
    expect(harness.send).toHaveBeenCalledWith('update:error', {
      message: 'No verified update download is ready to install',
      code: 'UPDATE_NOT_VERIFIED',
    });

    harness.send.mockClear();
    await emitDownloaded();
    await handler('update:install')(trustedEvent);
    expect(harness.autoUpdater.quitAndInstall).toHaveBeenCalledWith(false, true);
    expect(manifestHarness.verifyDownloadedUpdateFile).toHaveBeenCalledWith(
      '/tmp/Mesh-client-Setup-9.9.9.exe',
      manifestHarness.manifest,
    );
  });

  it('refuses to install when the file electron-updater would run is not the verified download', async () => {
    await checkWithAvailableUpdate('win32', { autoDownload: false });
    await handler('update:download')(trustedEvent);
    await emitDownloaded();
    harness.autoUpdater.installerPath = '/tmp/other-update.exe';
    await handler('update:install')(trustedEvent);
    expect(harness.autoUpdater.quitAndInstall).not.toHaveBeenCalled();
    expect(harness.send).toHaveBeenCalledWith('update:error', {
      message: 'Update installer does not match the verified download',
      code: 'UPDATE_NOT_VERIFIED',
    });
  });

  it('installs a Linux update whose cache path needs shell escaping', async () => {
    const rawPath = '/home/a b/.cache/mesh-client-updater/Mesh-client-9.9.9.deb';
    const escapedPath = linuxShellEscapedInstallerPath(rawPath);
    await checkWithAvailableUpdate('linux', { autoDownload: false });
    await handler('update:download')(trustedEvent);
    harness.send.mockClear();
    harness.autoUpdater.downloadedUpdateHelper.file = rawPath;
    harness.autoUpdater.installerPath = escapedPath;
    emitUpdaterEvent('update-downloaded', { version: '9.9.9', downloadedFile: rawPath });
    await flushMicrotasks();
    expect(harness.send).toHaveBeenCalledWith('update:downloaded');
    expect(manifestHarness.verifyDownloadedUpdateFile).toHaveBeenCalledWith(
      rawPath,
      manifestHarness.manifest,
    );

    await handler('update:install')(trustedEvent);
    expect(harness.autoUpdater.quitAndInstall).toHaveBeenCalledWith(false, true);
    expect(manifestHarness.verifyDownloadedUpdateFile).toHaveBeenLastCalledWith(
      rawPath,
      manifestHarness.manifest,
    );
  });

  it('re-hashes the installer and blocks quitAndInstall when that check fails', async () => {
    await checkWithAvailableUpdate('darwin', { autoDownload: false });
    await handler('update:download')(trustedEvent);
    await emitDownloaded();
    manifestHarness.verifyDownloadedUpdateFile.mockRejectedValueOnce(
      new manifestHarness.UpdateManifestError(
        'DOWNLOADED_FILE_UNVERIFIED',
        'Downloaded update digest does not match the signed release manifest',
      ),
    );
    await handler('update:install')(trustedEvent);
    expect(harness.autoUpdater.quitAndInstall).not.toHaveBeenCalled();
    expect(harness.send).toHaveBeenCalledWith('update:error', {
      message: 'Downloaded update digest does not match the signed release manifest',
      code: 'DOWNLOADED_FILE_UNVERIFIED',
    });
  });

  it('blocks installation when downloaded file verification fails', async () => {
    await checkWithAvailableUpdate('win32', { autoDownload: false });
    await handler('update:download')(trustedEvent);
    manifestHarness.verifyDownloadedUpdateFile.mockRejectedValueOnce(
      new manifestHarness.UpdateManifestError(
        'DOWNLOADED_FILE_UNVERIFIED',
        'Downloaded update digest does not match the signed release manifest',
      ),
    );

    await emitDownloaded();
    expect(harness.send).not.toHaveBeenCalledWith('update:downloaded');
    expect(harness.send).toHaveBeenCalledWith('update:error', {
      message: 'Downloaded update digest does not match the signed release manifest',
      code: 'DOWNLOADED_FILE_UNVERIFIED',
    });

    await handler('update:install')(trustedEvent);
    expect(harness.autoUpdater.quitAndInstall).not.toHaveBeenCalled();
  });

  it.each([
    ['darwin', true],
    ['win32', false],
    ['linux', false],
  ] as const)('on %s reports an available update with isMac=%s', async (platform, isMac) => {
    await checkWithAvailableUpdate(platform, { autoDownload: false });
    expect(harness.send).toHaveBeenCalledWith('update:available', {
      version: '9.9.9',
      releaseUrl: 'https://github.com/Colorado-Mesh/mesh-client/releases/tag/v9.9.9',
      isPackaged: true,
      isMac,
    });
  });

  it('announces when no update is available', async () => {
    setup('linux');
    harness.autoUpdater.checkForUpdates.mockResolvedValueOnce({
      isUpdateAvailable: false,
      updateInfo: { version: '9.9.8' },
    });
    await handler('update:check')(trustedEvent);
    expect(harness.send).toHaveBeenCalledWith('update:not-available');
    expect(harness.send).not.toHaveBeenCalledWith('update:available', expect.anything());
  });

  it('forwards rounded download progress and announces readiness only after file verification', async () => {
    await checkWithAvailableUpdate('darwin', { autoDownload: false });

    await handler('update:download')(trustedEvent);
    emitUpdaterEvent('download-progress', { percent: 42.4 });
    expect(harness.send).toHaveBeenCalledWith('update:progress', { percent: 42 });

    await emitDownloaded();
    expect(harness.send).toHaveBeenCalledWith('update:downloaded');
  });

  it('surfaces a sanitized update:error when the manual download fails', async () => {
    await checkWithAvailableUpdate('darwin', { autoDownload: false });
    harness.autoUpdater.downloadUpdate.mockRejectedValueOnce(new Error('disk full\ninjected'));
    await handler('update:download')(trustedEvent);
    expect(harness.send).toHaveBeenCalledWith('update:error', { message: 'disk full injected' });
  });

  it('forwards updater error events as sanitized update:error payloads', () => {
    setup('win32');
    emitUpdaterEvent('error', new Error('boom\nforged log line'));
    expect(harness.send).toHaveBeenCalledWith('update:error', {
      message: 'boom forged log line',
    });
    expect(console.error).toHaveBeenCalled();
  });

  it('surfaces a sanitized update:offline when the update check fails with a network error', async () => {
    setup('darwin');
    harness.autoUpdater.checkForUpdates.mockRejectedValueOnce(new Error('offline\nnow'));
    await handler('update:check')(trustedEvent);
    expect(harness.send).toHaveBeenCalledWith('update:offline');
    expect(harness.send).not.toHaveBeenCalledWith('update:error', expect.anything());
  });

  it('surfaces update:offline and skips checks when net.isOnline is false', async () => {
    harness.isOnline = false;
    setup('darwin');
    await handler('update:check')(trustedEvent);
    expect(harness.send).toHaveBeenCalledWith('update:offline');
    expect(manifestHarness.loadVerifiedUpdateManifest).not.toHaveBeenCalled();
    expect(harness.autoUpdater.checkForUpdates).not.toHaveBeenCalled();
    expect(harness.send).not.toHaveBeenCalledWith('update:checking', expect.anything());
  });

  it('surfaces a sanitized update:error when the update check fails with a non-network error', async () => {
    setup('darwin');
    harness.autoUpdater.checkForUpdates.mockRejectedValueOnce(new Error('signature bad\ninjected'));
    await handler('update:check')(trustedEvent);
    expect(harness.send).toHaveBeenCalledWith('update:error', {
      message: 'signature bad injected',
    });
  });

  it.each(['darwin', 'win32', 'linux'] as const)(
    'surfaces a sanitized update:error when auto-download 404s on %s without an unhandled rejection',
    async (platform) => {
      const unhandled: unknown[] = [];
      const onUnhandled = (reason: unknown) => {
        unhandled.push(reason);
      };
      process.on('unhandledRejection', onUnhandled);
      try {
        setup(platform);
        mockAvailableResult();
        harness.autoUpdater.downloadUpdate.mockRejectedValueOnce(
          new Error('Cannot download Mesh-client-Setup-5.36.0.exe status:404\ninjected'),
        );
        await handler('update:check')(trustedEvent);
        await flushMicrotasks();
        expect(harness.send).toHaveBeenCalledWith('update:error', {
          message: 'Cannot download Mesh-client-Setup-5.36.0.exe status:404 injected',
        });
        expect(unhandled).toEqual([]);
      } finally {
        process.off('unhandledRejection', onUnhandled);
      }
    },
  );

  it.each(['darwin', 'win32', 'linux'] as const)(
    'does not emit update:error when auto-download starts successfully on %s',
    async (platform) => {
      setup(platform);
      mockAvailableResult();
      await handler('update:check')(trustedEvent);
      emitUpdaterEvent('download-progress', { percent: 10 });
      expect(harness.autoUpdater.downloadUpdate).toHaveBeenCalledTimes(1);
      expect(harness.send).not.toHaveBeenCalledWith('update:error', expect.anything());
    },
  );

  it('surfaces offline when the signed manifest fetch has a network cause', async () => {
    setup('darwin');
    manifestHarness.loadVerifiedUpdateManifest.mockRejectedValueOnce(
      new manifestHarness.UpdateManifestError(
        'MANIFEST_FETCH_FAILED',
        'Could not download Update manifest',
        new Error('getaddrinfo ENOTFOUND github.com'),
      ),
    );
    await handler('update:check')(trustedEvent);
    expect(harness.send).toHaveBeenCalledWith('update:offline');
    expect(harness.autoUpdater.checkForUpdates).not.toHaveBeenCalled();
  });

  it('fails closed with a typed update:error when the signed manifest is invalid', async () => {
    setup('darwin');
    manifestHarness.loadVerifiedUpdateManifest.mockRejectedValueOnce(
      new manifestHarness.UpdateManifestError(
        'MANIFEST_SIGNATURE_INVALID',
        'Update manifest signature is invalid',
      ),
    );
    await handler('update:check')(trustedEvent);
    expect(harness.send).toHaveBeenCalledWith('update:error', {
      message: 'Update manifest signature is invalid',
      code: 'MANIFEST_SIGNATURE_INVALID',
    });
    expect(harness.autoUpdater.checkForUpdates).not.toHaveBeenCalled();
  });

  it('blocks an offered update whose version differs from the signed manifest', async () => {
    setup('darwin');
    harness.autoUpdater.checkForUpdates.mockResolvedValueOnce({
      isUpdateAvailable: true,
      updateInfo: { version: '9.9.10' },
    });
    await handler('update:check')(trustedEvent);
    expect(harness.send).not.toHaveBeenCalledWith('update:available', expect.anything());
    expect(harness.autoUpdater.downloadUpdate).not.toHaveBeenCalled();
    expect(harness.send).toHaveBeenCalledWith('update:error', {
      message: 'Offered update version does not match the signed release manifest',
      code: 'UPDATE_VERSION_MISMATCH',
    });
  });

  it('rejects a replayed manifest with a lower revision than the stored watermark', async () => {
    harness.appSettings.set(
      'updateManifestState',
      JSON.stringify({
        revision: 43,
        digest: 'c'.repeat(64),
        releaseVersion: '9.9.10',
      }),
    );
    setup('darwin');
    await handler('update:check')(trustedEvent);
    expect(harness.autoUpdater.checkForUpdates).not.toHaveBeenCalled();
    expect(harness.send).toHaveBeenCalledWith('update:error', {
      message: 'Offered update manifest is older than one already verified',
      code: 'MANIFEST_ROLLBACK',
    });
  });

  it('fails closed when stored manifest verification state is corrupt', async () => {
    harness.appSettings.set('updateManifestState', '{not-json');
    setup('darwin');
    await handler('update:check')(trustedEvent);
    expect(harness.autoUpdater.checkForUpdates).not.toHaveBeenCalled();
    expect(harness.send).toHaveBeenCalledWith('update:error', {
      message: 'Stored update verification state is corrupt',
      code: 'MANIFEST_STATE_UNREADABLE',
    });
  });

  it('blocks manual downloads once the manifest is expired', async () => {
    const expired = {
      ...manifestHarness.verified,
      manifest: {
        ...manifestHarness.manifest,
        expiresAt: '2020-01-01T00:00:00.000Z',
      },
    };
    setup('darwin');
    harness.appSettings.set('autoUpdateDownloadEnabled', '0');
    manifestHarness.loadVerifiedUpdateManifest.mockResolvedValueOnce(expired);
    mockAvailableResult();
    await handler('update:check')(trustedEvent);
    await handler('update:download')(trustedEvent);
    expect(harness.autoUpdater.downloadUpdate).not.toHaveBeenCalled();
    expect(harness.send).toHaveBeenCalledWith('update:error', {
      message: 'Update manifest has expired',
      code: 'MANIFEST_EXPIRED',
    });
  });

  it('preserves active manual-download verification across a later check', async () => {
    await checkWithAvailableUpdate('darwin', { autoDownload: false });
    await handler('update:download')(trustedEvent);
    let resolveVerify: ((value: unknown) => void) | undefined;
    manifestHarness.verifyDownloadedUpdateFile.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveVerify = resolve;
      }),
    );
    harness.autoUpdater.downloadedUpdateHelper.file = '/tmp/Mesh-client-Setup-9.9.9.exe';
    harness.autoUpdater.installerPath =
      process.platform === 'darwin' ? null : '/tmp/Mesh-client-Setup-9.9.9.exe';
    emitUpdaterEvent('update-downloaded', {
      version: '9.9.9',
      downloadedFile: '/tmp/Mesh-client-Setup-9.9.9.exe',
    });
    await flushMicrotasks();

    harness.autoUpdater.checkForUpdates.mockResolvedValueOnce({
      isUpdateAvailable: false,
      updateInfo: { version: '9.9.8' },
    });
    await handler('update:check')(trustedEvent);
    harness.send.mockClear();
    resolveVerify?.(manifestHarness.artifact);
    await flushMicrotasks();

    expect(harness.send).toHaveBeenCalledWith('update:downloaded');
    await handler('update:install')(trustedEvent);
    expect(harness.autoUpdater.quitAndInstall).toHaveBeenCalledWith(false, true);
  });

  it('blocks installation and clears readiness when the manifest expired after download', async () => {
    await checkWithAvailableUpdate('win32', { autoDownload: false });
    await handler('update:download')(trustedEvent);
    await emitDownloaded();
    expect(harness.send).toHaveBeenCalledWith('update:downloaded');

    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2100-01-01T00:00:00.000Z'));
    await handler('update:install')(trustedEvent);
    expect(harness.autoUpdater.quitAndInstall).not.toHaveBeenCalled();
    expect(harness.send).toHaveBeenCalledWith('update:error', {
      message: 'Update manifest has expired',
      code: 'MANIFEST_EXPIRED',
    });
  });

  it('blocks auto-download when the manifest is no longer fresh at transfer start', async () => {
    setup('darwin');
    manifestHarness.loadVerifiedUpdateManifest.mockResolvedValueOnce({
      ...manifestHarness.verified,
      manifest: { ...manifestHarness.manifest, expiresAt: '2020-01-01T00:00:00.000Z' },
    });
    mockAvailableResult();
    await handler('update:check')(trustedEvent);
    expect(harness.autoUpdater.downloadUpdate).not.toHaveBeenCalled();
    expect(harness.send).toHaveBeenCalledWith('update:error', {
      message: 'Update manifest has expired',
      code: 'MANIFEST_EXPIRED',
    });
  });

  it('emits update:checking for IPC checks and exposes a notifying menu check', async () => {
    setup('darwin');
    await handler('update:check')(trustedEvent);
    expect(harness.send).toHaveBeenCalledWith('update:checking', { notifyOnSettled: false });
    expect(harness.autoUpdater.checkForUpdates).toHaveBeenCalledTimes(1);

    harness.send.mockClear();
    const checkFromMenu = getCheckNowFromMenu();
    expect(checkFromMenu).not.toBeNull();
    checkFromMenu!();
    await flushMicrotasks();
    expect(harness.send).toHaveBeenCalledWith('update:checking', { notifyOnSettled: true });
    expect(harness.autoUpdater.checkForUpdates).toHaveBeenCalledTimes(2);
  });

  it('opens only github.com release URLs', async () => {
    setup('darwin');
    await handler('update:open-releases')(
      trustedEvent,
      'https://github.com/Colorado-Mesh/mesh-client/releases/tag/v9.9.9',
    );
    expect(harness.openExternal).toHaveBeenCalledWith(
      'https://github.com/Colorado-Mesh/mesh-client/releases/tag/v9.9.9',
    );

    harness.openExternal.mockClear();
    await handler('update:open-releases')(trustedEvent, 'https://evil.example/clone');
    expect(harness.openExternal).toHaveBeenCalledWith(
      'https://github.com/Colorado-Mesh/mesh-client/releases',
    );
  });

  it('ignores duplicate initUpdater calls across window recreate and forwards events to the replacement window', () => {
    const sendA = vi.fn();
    const sendB = vi.fn();
    let currentWin = {
      isDestroyed: () => false,
      webContents: { isDestroyed: () => false, send: sendA },
    } as unknown as BrowserWindow;

    resetUpdaterForTest();
    configureTestUpdaterRuntime();
    harness.ipcHandlers.clear();
    harness.listeners.clear();
    setPlatform('darwin');
    cjsRequire.cache[ELECTRON_UPDATER_PATH] = {
      id: ELECTRON_UPDATER_PATH,
      filename: ELECTRON_UPDATER_PATH,
      loaded: true,
      exports: { autoUpdater: harness.autoUpdater },
    } as NodeJS.Module;

    initUpdater(() => currentWin);
    // Calling initUpdater again (e.g. macOS activate recreating a window) must not throw
    // duplicate ipcMain.handle registration or duplicate autoUpdater listeners.
    expect(() => {
      initUpdater(() => currentWin);
    }).not.toThrow();
    expect(harness.listeners.get('download-progress')).toHaveLength(1);

    emitUpdaterEvent('download-progress', { percent: 25 });
    expect(sendA).toHaveBeenCalledTimes(1);
    expect(sendB).not.toHaveBeenCalled();

    // Swap to a replacement BrowserWindow; events must now route to the live window.
    currentWin = {
      isDestroyed: () => false,
      webContents: { isDestroyed: () => false, send: sendB },
    } as unknown as BrowserWindow;
    emitUpdaterEvent('download-progress', { percent: 50 });
    expect(sendA).toHaveBeenCalledTimes(1);
    expect(sendB).toHaveBeenCalledTimes(1);
  });

  it.each(['update:check', 'update:download', 'update:install', 'update:open-releases'] as const)(
    'rejects untrusted senders on %s',
    async (channel) => {
      setup('darwin');
      await expect(Promise.resolve().then(() => handler(channel)(untrustedEvent))).rejects.toThrow(
        `${channel}: unauthorized sender`,
      );
      expect(harness.autoUpdater.checkForUpdates).not.toHaveBeenCalled();
      expect(harness.autoUpdater.downloadUpdate).not.toHaveBeenCalled();
      expect(harness.autoUpdater.quitAndInstall).not.toHaveBeenCalled();
      expect(harness.openExternal).not.toHaveBeenCalled();
    },
  );
});

describe('updater behavior (GitHub Releases API fallback)', () => {
  beforeEach(() => {
    harness.electronUpdaterMissing = true;
  });

  it('announces a newer published GitHub release and opens its page on download', async () => {
    harness.fetchAllGithubReleases.mockResolvedValue([NEWER_RELEASE_ROW]);
    setup('linux');
    await handler('update:check')(trustedEvent);
    expect(harness.send).toHaveBeenCalledWith('update:available', {
      version: '9.9.9',
      releaseUrl: 'https://github.com/Colorado-Mesh/mesh-client/releases/tag/v9.9.9',
      isPackaged: true,
      isMac: false,
    });

    await handler('update:download')(trustedEvent);
    expect(harness.openExternal).toHaveBeenCalledWith(
      'https://github.com/Colorado-Mesh/mesh-client/releases/tag/v9.9.9',
    );
    expect(harness.autoUpdater.downloadUpdate).not.toHaveBeenCalled();
  });

  it('reports not-available when no newer published release exists', async () => {
    setup('win32');
    await handler('update:check')(trustedEvent);
    expect(harness.send).toHaveBeenCalledWith('update:not-available');
  });

  it('emits update:offline when the GitHub API fetch fails with a network error', async () => {
    harness.fetchAllGithubReleases.mockRejectedValueOnce(new Error('getaddrinfo ENOTFOUND'));
    setup('darwin');
    await handler('update:check')(trustedEvent);
    expect(harness.send).toHaveBeenCalledWith('update:offline');
    expect(harness.send).not.toHaveBeenCalledWith('update:error', expect.anything());
  });

  it('emits update:error when the GitHub API fetch fails with a non-network error', async () => {
    harness.fetchAllGithubReleases.mockRejectedValueOnce(new Error('HTTP 503'));
    setup('darwin');
    await handler('update:check')(trustedEvent);
    expect(harness.send).toHaveBeenCalledWith('update:error', {
      message: 'Update check failed — check network connection',
    });
  });

  it('emits update:offline and skips GitHub fetch when net.isOnline is false', async () => {
    harness.isOnline = false;
    setup('linux');
    await handler('update:check')(trustedEvent);
    expect(harness.send).toHaveBeenCalledWith('update:offline');
    expect(harness.fetchAllGithubReleases).not.toHaveBeenCalled();
  });

  it.each(['failure', 'success'] as const)(
    'ignores a superseded check that ends in %s after a newer check',
    async (outcome) => {
      let settleStale: () => void = () => {};
      harness.fetchAllGithubReleases
        .mockImplementationOnce(
          () =>
            new Promise((resolve, reject) => {
              settleStale = () => {
                if (outcome === 'failure') reject(new Error('HTTP 503'));
                else resolve([]);
              };
            }),
        )
        .mockResolvedValueOnce([NEWER_RELEASE_ROW]);
      setup('win32');
      const stale = handler('update:check')(trustedEvent);
      await handler('update:check')(trustedEvent);
      harness.send.mockClear();
      settleStale();
      await stale;
      expect(harness.send).not.toHaveBeenCalled();
      await handler('update:download')(trustedEvent);
      expect(harness.openExternal).toHaveBeenCalledWith(NEWER_RELEASE_ROW.html_url);
    },
  );

  it('keeps update:download and update:install inert in dev (not packaged)', async () => {
    harness.isPackaged = false;
    harness.fetchAllGithubReleases.mockResolvedValue([NEWER_RELEASE_ROW]);
    setup('darwin');
    await handler('update:check')(trustedEvent);
    expect(harness.send).toHaveBeenCalledWith(
      'update:available',
      expect.objectContaining({ isPackaged: false, isMac: true }),
    );

    await handler('update:download')(trustedEvent);
    expect(harness.openExternal).not.toHaveBeenCalled();

    handler('update:install')(trustedEvent);
    expect(harness.autoUpdater.quitAndInstall).not.toHaveBeenCalled();
  });
});

describe('updater behavior (Windows zip copies)', () => {
  async function expectAutoUpdate(): Promise<void> {
    harness.autoUpdater.checkForUpdates.mockResolvedValueOnce({
      isUpdateAvailable: true,
      updateInfo: { version: '9.9.9' },
    });
    await handler('update:check')(trustedEvent);
    expect(harness.autoUpdater.checkForUpdates).toHaveBeenCalledTimes(1);
    expect(harness.send).toHaveBeenCalledWith(
      'update:available',
      expect.objectContaining({ isPackaged: true }),
    );
  }

  it('keeps auto-update for an installed Windows copy', async () => {
    setup('win32');
    await expectAutoUpdate();
  });

  it('downloads and verifies the signed portable zip and never runs the installer', async () => {
    harness.uninstallerError = 'ENOENT';
    const zipBytes = Buffer.from('signed portable zip bytes');
    const zipName = `Mesh-client-9.9.9-win-${process.arch === 'arm64' ? 'arm64' : 'x64'}.zip`;
    const zipArtifact = {
      name: zipName,
      size: zipBytes.length,
      sha256: createHash('sha256').update(zipBytes).digest('hex'),
    };
    manifestHarness.loadVerifiedUpdateManifest.mockResolvedValueOnce({
      ...manifestHarness.verified,
      manifest: {
        ...manifestHarness.manifest,
        artifacts: [...manifestHarness.manifest.artifacts, zipArtifact],
      },
    });
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(zipBytes, { status: 200 }));
    setup('win32');
    await handler('update:check')(trustedEvent);
    expect(harness.send).toHaveBeenCalledWith('update:available', {
      version: '9.9.9',
      releaseUrl: NEWER_RELEASE_ROW.html_url,
      isPackaged: true,
      isMac: false,
    });
    await handler('update:download')(trustedEvent);
    await handler('update:install')(trustedEvent);
    expect(manifestHarness.loadVerifiedUpdateManifest).toHaveBeenCalledTimes(1);
    expect(fetchSpy).toHaveBeenCalledWith(
      `https://github.com/Colorado-Mesh/mesh-client/releases/download/v9.9.9/${zipName}`,
      expect.objectContaining({ signal: expect.anything() }),
    );
    expect(harness.showItemInFolder).toHaveBeenCalledTimes(1);
    expect(harness.showItemInFolder.mock.calls[0][0].endsWith(zipName)).toBe(true);
    expect(harness.send).toHaveBeenCalledWith('update:portable-downloaded');
    expect(harness.appSettings.has('updateManifestState')).toBe(true);
    expect(harness.fetchAllGithubReleases).not.toHaveBeenCalled();
    expect(harness.autoUpdater.checkForUpdates).not.toHaveBeenCalled();
    expect(harness.autoUpdater.downloadUpdate).not.toHaveBeenCalled();
    expect(harness.autoUpdater.quitAndInstall).not.toHaveBeenCalled();
  });

  it('ignores duplicate portable download requests while one is in progress', async () => {
    harness.uninstallerError = 'ENOENT';
    const zipBytes = Buffer.from('signed portable zip bytes');
    const zipName = `Mesh-client-9.9.9-win-${process.arch === 'arm64' ? 'arm64' : 'x64'}.zip`;
    const zipArtifact = {
      name: zipName,
      size: zipBytes.length,
      sha256: createHash('sha256').update(zipBytes).digest('hex'),
    };
    manifestHarness.loadVerifiedUpdateManifest.mockResolvedValueOnce({
      ...manifestHarness.verified,
      manifest: {
        ...manifestHarness.manifest,
        artifacts: [...manifestHarness.manifest.artifacts, zipArtifact],
      },
    });
    let resolveFetch!: (response: Response) => void;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );
    setup('win32');
    await handler('update:check')(trustedEvent);
    const first = handler('update:download')(trustedEvent);
    await handler('update:download')(trustedEvent);
    await vi.waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });
    resolveFetch(new Response(zipBytes, { status: 200 }));
    await first;
    expect(harness.showItemInFolder).toHaveBeenCalledTimes(1);
  });

  it('fails closed without revealing a portable zip whose bytes do not match the manifest', async () => {
    harness.uninstallerError = 'ENOENT';
    const zipBytes = Buffer.from('signed portable zip bytes');
    const zipName = `Mesh-client-9.9.9-win-${process.arch === 'arm64' ? 'arm64' : 'x64'}.zip`;
    const zipArtifact = {
      name: zipName,
      size: zipBytes.length,
      sha256: createHash('sha256').update(zipBytes).digest('hex'),
    };
    manifestHarness.loadVerifiedUpdateManifest.mockResolvedValueOnce({
      ...manifestHarness.verified,
      manifest: {
        ...manifestHarness.manifest,
        artifacts: [...manifestHarness.manifest.artifacts, zipArtifact],
      },
    });
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(Buffer.from('tampered portable zip bytes'), { status: 200 }),
    );
    setup('win32');
    await handler('update:check')(trustedEvent);
    await handler('update:download')(trustedEvent);
    expect(harness.showItemInFolder).not.toHaveBeenCalled();
    expect(harness.send).toHaveBeenCalledWith('update:error', {
      message: 'Update zip exceeds the signed release manifest size',
      code: 'DOWNLOADED_FILE_UNVERIFIED',
    });
  });

  it('reports not-available when the signed release is not newer', async () => {
    harness.uninstallerError = 'ENOENT';
    harness.fetchAllGithubReleases.mockResolvedValue([NEWER_RELEASE_ROW]);
    manifestHarness.loadVerifiedUpdateManifest.mockResolvedValueOnce({
      ...manifestHarness.verified,
      manifest: { ...manifestHarness.manifest, releaseVersion: '5.32.0', releaseTag: 'v5.32.0' },
    });
    setup('win32');
    await handler('update:check')(trustedEvent);
    expect(harness.send).toHaveBeenCalledWith('update:not-available');
    expect(harness.send).not.toHaveBeenCalledWith('update:available', expect.anything());
  });

  it('fails closed when the signed manifest is invalid', async () => {
    harness.uninstallerError = 'ENOENT';
    harness.fetchAllGithubReleases.mockResolvedValue([NEWER_RELEASE_ROW]);
    manifestHarness.loadVerifiedUpdateManifest.mockRejectedValueOnce(
      new manifestHarness.UpdateManifestError(
        'MANIFEST_SIGNATURE_INVALID',
        'Update manifest signature is invalid',
      ),
    );
    setup('win32');
    await handler('update:check')(trustedEvent);
    expect(harness.send).toHaveBeenCalledWith('update:error', {
      message: 'Update manifest signature is invalid',
      code: 'MANIFEST_SIGNATURE_INVALID',
    });
    expect(harness.send).not.toHaveBeenCalledWith('update:available', expect.anything());
    expect(harness.fetchAllGithubReleases).not.toHaveBeenCalled();
  });

  it('rejects a replayed manifest older than the stored watermark', async () => {
    harness.uninstallerError = 'ENOENT';
    harness.appSettings.set(
      'updateManifestState',
      JSON.stringify({ revision: 43, digest: 'c'.repeat(64), releaseVersion: '9.9.10' }),
    );
    setup('win32');
    await handler('update:check')(trustedEvent);
    expect(harness.send).toHaveBeenCalledWith(
      'update:error',
      expect.objectContaining({ code: 'MANIFEST_ROLLBACK' }),
    );
    expect(harness.send).not.toHaveBeenCalledWith('update:available', expect.anything());
  });

  it('ignores a superseded signed-manifest check', async () => {
    harness.uninstallerError = 'ENOENT';
    let failStale: (error: Error) => void = () => {};
    manifestHarness.loadVerifiedUpdateManifest.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          failStale = reject;
        }),
    );
    setup('win32');
    const stale = handler('update:check')(trustedEvent);
    await handler('update:check')(trustedEvent);
    expect(harness.send).toHaveBeenCalledWith('update:available', expect.anything());
    harness.send.mockClear();
    failStale(new manifestHarness.UpdateManifestError('MANIFEST_EXPIRED', 'expired'));
    await stale;
    expect(harness.send).not.toHaveBeenCalled();
  });

  it('keeps auto-update when the uninstaller check fails unexpectedly', async () => {
    harness.uninstallerError = 'EACCES';
    setup('win32');
    await expectAutoUpdate();
  });

  it.each(['darwin', 'linux'] as const)('ignores a missing uninstaller on %s', async (platform) => {
    harness.uninstallerError = 'ENOENT';
    setup(platform);
    await expectAutoUpdate();
  });

  it('looks for the same uninstaller the packaging smoke tests check', () => {
    const source = readFileSync(
      join(__dirname, '..', '..', 'scripts', 'win-zip-payload.mjs'),
      'utf-8',
    );
    expect(source).toContain("WIN_NSIS_UNINSTALLER = 'Uninstall Mesh-client.exe'");
  });
});

describe('updater packaging contracts', () => {
  it('declares builder-util-runtime so electron-updater resolves in packaged Windows builds', () => {
    expect(PACKAGE_JSON.dependencies?.['builder-util-runtime']).toBeTruthy();
  });

  it('declares semver so electron-updater resolves in hoisted Windows app.asar builds', () => {
    expect(PACKAGE_JSON.dependencies?.semver).toBeTruthy();
  });
});
