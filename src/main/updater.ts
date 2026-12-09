import type { BrowserWindow, IpcMainInvokeEvent } from 'electron';
import { app, ipcMain, net, shell } from 'electron';
import type { AppUpdater } from 'electron-updater';

import { autoUpdateDownloadEnabledFromStored } from '@/shared/autoUpdateDownload';
import { fetchAllGithubReleases } from '@/shared/fetchGithubReleases';
import {
  type GithubReleaseRow,
  pickLatestPublishedRelease,
  semverGt,
} from '@/shared/githubReleaseVersion';
import { isNetworkClassFailure } from '@/shared/networkFailure';

import { remapAppImageLauncherEnv } from './appImageLauncherEnv';
import { getDatabase } from './database';
import { sanitizeLogMessage } from './log-service';
import { assertIpcSender } from './validate-ipc-sender';

// electron-updater is a runtime dependency only in the packaged app path
// We do a dynamic require so the dev path still works without it installed

/** Silent periodic check (no renderer “checking” event). */
let checkNow: (() => void) | null = null;
/** App menu: emits `update:checking` with notify flag, then runs the same check as IPC. */
let checkFromMenu: (() => void) | null = null;

/** Last app release page URL (GitHub); set on update:available for download / macOS open-in-browser. */
let lastAppReleaseUrl: string | null = null;
/** Prevents duplicate IPC handler / autoUpdater listener / interval registration across macOS activate. */
let updaterInitialized = false;
let currentGetMainWindow: (() => BrowserWindow | null) | null = null;
let checkIntervalHandle: ReturnType<typeof setInterval> | null = null;

/** Test-only reset for unit suites that exercise multiple updater modes in one process. */
export function resetUpdaterForTest(): void {
  updaterInitialized = false;
  currentGetMainWindow = null;
  checkNow = null;
  checkFromMenu = null;
  lastAppReleaseUrl = null;
  if (checkIntervalHandle) {
    clearInterval(checkIntervalHandle);
    checkIntervalHandle = null;
  }
}

/** Menu “Check for Updates…” — shows footer progress + optional OS notify when settled. */
export function getCheckNowFromMenu(): (() => void) | null {
  return checkFromMenu;
}

const REPO = 'Colorado-Mesh/mesh-client';
const RELEASES_URL = `https://github.com/${REPO}/releases`;

/** `app_settings` key backing the App → Updates "download automatically" toggle. */
export const AUTO_UPDATE_DOWNLOAD_SETTING_KEY = 'autoUpdateDownloadEnabled';

type SendFn = (channel: string, payload?: unknown) => void;

/**
 * Whether packaged builds may auto-download update artifacts after a check. Persisted by the
 * renderer so package-manager deployments can keep the app quiet; manual "Download" still works.
 */
function readAutoUpdateDownloadEnabled(): boolean {
  try {
    const row = getDatabase()
      .prepareOnce('SELECT value FROM app_settings WHERE key = ?')
      .get(AUTO_UPDATE_DOWNLOAD_SETTING_KEY) as { value: string } | undefined;
    return autoUpdateDownloadEnabledFromStored(row?.value);
  } catch (e) {
    // A read error is not a stored "on" value; leave auto-download off.
    console.debug(
      '[updater] auto-download flag read failed:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
    return false;
  }
}

function releaseUrlForVersion(version: string): string {
  return `${RELEASES_URL}/tag/v${version}`;
}

async function fetchGithubReleases(): Promise<GithubReleaseRow[]> {
  return fetchAllGithubReleases(REPO, `mesh-client/${app.getVersion()}`);
}

function emitOffline(send: SendFn, detail: string): void {
  console.debug('[updater] offline / network skip:', sanitizeLogMessage(detail));
  send('update:offline');
}

function reportCheckFailure(send: SendFn, err: unknown, warnPrefix: string): void {
  const msg = err instanceof Error ? err.message : String(err);
  const safe = sanitizeLogMessage(msg);
  if (isNetworkClassFailure(err)) {
    emitOffline(send, safe);
    return;
  }
  console.warn('mcL0313 %s %s', warnPrefix, safe);
  send('update:error', { message: safe });
}

async function openAppReleasePage(send: SendFn): Promise<void> {
  try {
    await shell.openExternal(lastAppReleaseUrl ?? RELEASES_URL);
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    const safe = sanitizeLogMessage(msg);
    console.warn('mcL0314 [updater] open release page failed:', safe);
    send('update:error', { message: safe });
  }
}

function beginCheckOrOffline(send: SendFn, notifyOnSettled: boolean): boolean {
  if (!net.isOnline()) {
    emitOffline(send, 'net.isOnline()===false');
    return false;
  }
  send('update:checking', { notifyOnSettled });
  return true;
}

/**
 * GitHub Releases API check — used in dev, and as a fallback when packaged but
 * electron-updater is missing or failed to load (so IPC handlers still register).
 */
function registerGithubReleaseApiHandlers(send: SendFn, uiReportsPackaged: boolean): void {
  const doCheck = async () => {
    if (!net.isOnline()) {
      emitOffline(send, 'net.isOnline()===false');
      return;
    }
    lastAppReleaseUrl = null;
    try {
      const releases = await fetchGithubReleases();
      const latest = pickLatestPublishedRelease(releases);
      const localVersion = app.getVersion();
      if (latest && semverGt(latest.version, localVersion)) {
        lastAppReleaseUrl = latest.releaseUrl;
        send('update:available', {
          version: latest.version,
          releaseUrl: latest.releaseUrl,
          isPackaged: uiReportsPackaged,
          isMac: process.platform === 'darwin',
        });
      } else {
        send('update:not-available');
      }
    } catch (e: unknown) {
      if (isNetworkClassFailure(e)) {
        emitOffline(send, e instanceof Error ? e.message : String(e));
        return;
      }
      console.warn(
        'mcL0315 [updater] GitHub API fetch failed:',
        sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );
      send('update:error', { message: 'Update check failed — check network connection' });
    }
  };

  checkNow = () => {
    void doCheck();
  };
  checkFromMenu = () => {
    if (!beginCheckOrOffline(send, true)) return;
    void doCheck();
  };

  ipcMain.handle('update:check', async (event: IpcMainInvokeEvent) => {
    assertIpcSender(event, 'update:check');
    if (!beginCheckOrOffline(send, false)) return;
    await doCheck();
  });

  ipcMain.handle('update:download', async (event: IpcMainInvokeEvent) => {
    assertIpcSender(event, 'update:download');
    if (!uiReportsPackaged) return;
    await openAppReleasePage(send);
  });

  ipcMain.handle('update:install', (event: IpcMainInvokeEvent) => {
    assertIpcSender(event, 'update:install');
    /* no-op — no downloaded artifact in this path */
  });
}

function registerElectronUpdaterHandlers(send: SendFn): boolean {
  // Must run before electron-updater reads $APPIMAGE (AppImageLauncher FUSE mount).
  const appImageRemap = remapAppImageLauncherEnv();
  if (appImageRemap.remapped) {
    console.debug(
      '[updater] AppImageLauncher: remapped APPIMAGE',
      sanitizeLogMessage(`${appImageRemap.from ?? '(unset)'} → ${appImageRemap.to ?? ''}`),
    );
  }

  let updater: AppUpdater;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    updater = (require('electron-updater') as { autoUpdater: AppUpdater }).autoUpdater;
  } catch (e) {
    console.error(
      'mcL0316 [updater] electron-updater not available:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
    return false;
  }

  // Download in the background after every startup/periodic check. Installation
  // stays user-controlled so active radio sessions are never interrupted. The
  // App → Updates toggle can disable the auto-download for package-manager users.
  updater.autoDownload = readAutoUpdateDownloadEnabled();
  updater.autoInstallOnAppQuit = false;

  updater.on('update-available', (info: { version: string }) => {
    const releaseUrl = releaseUrlForVersion(info.version);
    lastAppReleaseUrl = releaseUrl;
    send('update:available', {
      version: info.version,
      releaseUrl,
      isPackaged: true,
      isMac: process.platform === 'darwin',
    });
    void (async () => {
      try {
        const releases = await fetchGithubReleases();
        const match = pickLatestPublishedRelease(releases);
        if (match?.version === info.version) {
          lastAppReleaseUrl = match.releaseUrl;
          send('update:available', {
            version: match.version,
            releaseUrl: match.releaseUrl,
            isPackaged: true,
            isMac: process.platform === 'darwin',
          });
        }
      } catch (e: unknown) {
        console.debug(
          '[updater] release URL enrichment skipped:',
          sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
        );
      }
    })();
  });

  updater.on('update-not-available', () => {
    send('update:not-available');
  });

  updater.on('download-progress', (progress: { percent: number }) => {
    send('update:progress', { percent: Math.round(progress.percent) });
  });

  updater.on('update-downloaded', () => {
    send('update:downloaded');
  });

  updater.on('error', (err: Error) => {
    if (isNetworkClassFailure(err)) {
      emitOffline(send, err.message);
      return;
    }
    console.error('mcL0317 [updater] error:', sanitizeLogMessage(err.message));
    send('update:error', { message: sanitizeLogMessage(err.message) });
  });

  const doCheck = async () => {
    if (!net.isOnline()) {
      emitOffline(send, 'net.isOnline()===false');
      return;
    }
    // Re-read each time so an App → Updates toggle change applies without an app restart.
    updater.autoDownload = readAutoUpdateDownloadEnabled();
    try {
      const result: unknown = await updater.checkForUpdates();
      const download =
        result &&
        typeof result === 'object' &&
        'downloadPromise' in result &&
        result.downloadPromise instanceof Promise
          ? result.downloadPromise
          : undefined;
      if (download) {
        try {
          await download;
        } catch (e: unknown) {
          console.debug(
            '[main/updater] catch:',
            sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
          );

          reportCheckFailure(send, e, '[updater] auto-download failed:');
        }
      }
    } catch (e: unknown) {
      console.debug(
        '[main/updater] catch:',
        sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );

      reportCheckFailure(send, e, '[updater] checkForUpdates failed:');
    }
  };

  checkNow = () => {
    void doCheck();
  };
  checkFromMenu = () => {
    if (!beginCheckOrOffline(send, true)) return;
    void doCheck();
  };

  ipcMain.handle('update:check', async (event: IpcMainInvokeEvent) => {
    assertIpcSender(event, 'update:check');
    if (!beginCheckOrOffline(send, false)) return;
    await doCheck();
  });

  ipcMain.handle('update:download', async (event: IpcMainInvokeEvent) => {
    assertIpcSender(event, 'update:download');
    try {
      await updater.downloadUpdate();
    } catch (e: unknown) {
      console.debug(
        '[main/updater] catch:',
        sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );

      reportCheckFailure(send, e, '[updater] update:download failed:');
    }
  });

  ipcMain.handle('update:install', (event: IpcMainInvokeEvent) => {
    assertIpcSender(event, 'update:install');
    updater.quitAndInstall(false, true);
  });

  return true;
}

export function initUpdater(winOrGetter: BrowserWindow | (() => BrowserWindow | null)): void {
  currentGetMainWindow = typeof winOrGetter === 'function' ? winOrGetter : () => winOrGetter;
  if (updaterInitialized) return;
  updaterInitialized = true;

  const send = (channel: string, payload?: unknown) => {
    const win = currentGetMainWindow?.();
    if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return;
    win.webContents.send(channel, payload);
  };

  if (app.isPackaged) {
    const ok = registerElectronUpdaterHandlers(send);
    if (!ok) {
      console.warn('mcL0318 [updater] falling back to GitHub Releases API (packaged build)');
      registerGithubReleaseApiHandlers(send, true);
    }
  } else {
    registerGithubReleaseApiHandlers(send, false);
  }

  const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;
  checkIntervalHandle = setInterval(() => {
    if (!net.isOnline()) return;
    checkNow?.();
  }, CHECK_INTERVAL_MS);
  checkIntervalHandle.unref();

  ipcMain.handle('update:open-releases', async (event: IpcMainInvokeEvent, url?: string) => {
    assertIpcSender(event, 'update:open-releases');
    try {
      console.debug('[IPC] update:open-releases');
      let parsedUrl: URL | null = null;
      try {
        if (typeof url === 'string') parsedUrl = new URL(url);
      } catch (e: unknown) {
        console.debug(
          '[main/updater] catch:',
          sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
        );
      }
      const target =
        parsedUrl?.hostname === 'github.com' && parsedUrl.protocol === 'https:'
          ? url!
          : RELEASES_URL;
      await shell.openExternal(target);
    } catch (err) {
      console.error(
        'mcL0319 [IPC] update:open-releases failed:',
        sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
      );
      throw err;
    }
  });
}
