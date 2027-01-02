import { createHash } from 'node:crypto';
import { statSync } from 'node:fs';
import { mkdtemp, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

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
import { formatLogId, type LogMessageId } from '@/shared/logMessageIds';
import { isNetworkClassFailure } from '@/shared/networkFailure';
import {
  UPDATE_PORTABLE_DOWNLOAD_IDLE_TIMEOUT_MS,
  UPDATE_PORTABLE_DOWNLOAD_MAX_DURATION_MS,
} from '@/shared/timeConstants';
import {
  isUpdateManifestError,
  UPDATE_MANIFEST_DOWNLOAD_BASE_URL,
  UPDATE_MANIFEST_STATE_SETTING_KEY,
  type UpdateErrorPayload,
  UpdateManifestError,
  type UpdateManifestErrorCode,
} from '@/shared/updateManifestProtocol';

import { remapAppImageLauncherEnv } from './appImageLauncherEnv';
import type * as DatabaseMod from './database';
import {
  advanceUpdateManifestWatermarkViaSibling,
  loadVerifiedUpdateManifestViaSibling,
  requireManifestForDownloadViaSibling,
  verifyDownloadedUpdateForVersionViaSibling,
} from './loadUpdateManifest';
import { sanitizeLogMessage } from './sanitize-log-message';
import type { VerifiedUpdateManifest } from './updateManifest';
import type * as ValidateIpcSenderMod from './validate-ipc-sender';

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

interface VerifiedDownload {
  filePath: string;
  version: string;
  expiresAt: string;
  manifest: VerifiedUpdateManifest;
}

interface ActiveDownload {
  manifest: VerifiedUpdateManifest;
  version: string;
}

/** Electron-updater path only: latest signature-verified manifest and download state. */
let currentVerifiedManifest: VerifiedUpdateManifest | null = null;
let offeredVersion: string | null = null;
let verifiedDownload: VerifiedDownload | null = null;
let activeDownload: ActiveDownload | null = null;
let offeredVersionFromEvent: string | null = null;
let manualVerifiedManifest: VerifiedUpdateManifest | null = null;
let manualOfferedVersion: string | null = null;
let portableDownloadInProgress = false;
let downloadInProgress = false;
/** Increments on every check; stale async manifest/download work checks ownership before emitting. */
let updateCheckEpoch = 0;

/** Test-only reset for unit suites that exercise multiple updater modes in one process. */
export function resetUpdaterForTest(): void {
  updaterInitialized = false;
  currentGetMainWindow = null;
  checkNow = null;
  checkFromMenu = null;
  lastAppReleaseUrl = null;
  currentVerifiedManifest = null;
  offeredVersion = null;
  verifiedDownload = null;
  activeDownload = null;
  offeredVersionFromEvent = null;
  manualVerifiedManifest = null;
  manualOfferedVersion = null;
  portableDownloadInProgress = false;
  downloadInProgress = false;
  updateCheckEpoch += 1;
  runtimeDeps = null;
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

/** Written by NSIS beside the app. Must match WIN_NSIS_UNINSTALLER in scripts/win-zip-payload.mjs. */
const WIN_NSIS_UNINSTALLER = 'Uninstall Mesh-client.exe';

/** `app_settings` key backing the App → Updates "download automatically" toggle. */
export const AUTO_UPDATE_DOWNLOAD_SETTING_KEY = 'autoUpdateDownloadEnabled';

type SendFn = (channel: string, payload?: unknown) => void;

export interface UpdaterRuntimeDeps {
  getDatabase: typeof DatabaseMod.getDatabase;
  assertIpcSender: typeof ValidateIpcSenderMod.assertIpcSender;
}

let runtimeDeps: UpdaterRuntimeDeps | null = null;

/** Injected by index.ts so this module can ship as a sibling without duplicating DB/IPC singletons. */
export function configureUpdaterRuntime(deps: UpdaterRuntimeDeps): void {
  runtimeDeps = deps;
}

/** LinuxUpdater escapes POSIX shell metacharacters in `installerPath` for shell spawn. */
export function linuxShellEscapedInstallerPath(rawPath: string): string {
  return rawPath
    .replace(/\\/g, '\\\\')
    .replace(/([`$!" ;|&()<>])/g, '\\$1')
    .replace(/[\r\n]/g, '');
}

/**
 * File `quitAndInstall` will run. `downloadedUpdateHelper.file` is the real filesystem path;
 * Linux overrides `installerPath` with a shell-escaped form of that same path. Windows/Linux
 * `BaseUpdater` exposes `installerPath`, while `MacUpdater` relies on the helper file.
 */
function updaterExecutablePath(updater: AppUpdater): string | null {
  const candidate = updater as AppUpdater & {
    readonly installerPath?: unknown;
    readonly downloadedUpdateHelper?: { readonly file?: unknown } | null;
  };
  const installerPath =
    typeof candidate.installerPath === 'string' && candidate.installerPath.length > 0
      ? candidate.installerPath
      : null;
  const helperFile = candidate.downloadedUpdateHelper?.file;
  if (typeof helperFile === 'string' && helperFile.length > 0) {
    if (
      installerPath === null ||
      installerPath === helperFile ||
      installerPath === linuxShellEscapedInstallerPath(helperFile)
    ) {
      return helperFile;
    }
    // A different installerPath means electron-updater would run an unverified file.
    return installerPath;
  }
  return installerPath;
}

function requireUpdaterRuntime(): UpdaterRuntimeDeps {
  if (!runtimeDeps) {
    throw new Error('Updater runtime dependencies are not configured');
  }
  return runtimeDeps;
}

/**
 * Whether packaged builds may auto-download update artifacts after a check. Persisted by the
 * renderer so package-manager deployments can keep the app quiet; manual "Download" still works.
 */
function readAutoUpdateDownloadEnabled(): boolean {
  try {
    const row = requireUpdaterRuntime()
      .getDatabase()
      .prepareOnce('SELECT value FROM app_settings WHERE key = ?')
      .get<{ value: string }>(AUTO_UPDATE_DOWNLOAD_SETTING_KEY);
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

function readUpdateManifestWatermarkRaw(): string | null {
  let row: { value?: unknown } | undefined;
  try {
    row = requireUpdaterRuntime()
      .getDatabase()
      .prepareOnce('SELECT value FROM app_settings WHERE key = ?')
      .get<{ value?: unknown }>(UPDATE_MANIFEST_STATE_SETTING_KEY);
  } catch (error: unknown) {
    throw new UpdateManifestError(
      'MANIFEST_STATE_UNREADABLE',
      'Stored update verification state could not be read',
      error,
    );
  }
  if (!row) return null;
  if (typeof row.value !== 'string') {
    throw new UpdateManifestError(
      'MANIFEST_STATE_UNREADABLE',
      'Stored update verification state is invalid',
    );
  }
  return row.value;
}

function writeUpdateManifestWatermarkRaw(serialized: string): void {
  let result: { changes?: number } | undefined;
  try {
    result = requireUpdaterRuntime()
      .getDatabase()
      .prepareOnce('INSERT OR REPLACE INTO app_settings(key, value) VALUES (?, ?)')
      .run(UPDATE_MANIFEST_STATE_SETTING_KEY, serialized) as { changes?: number } | undefined;
  } catch (error: unknown) {
    throw new UpdateManifestError(
      'MANIFEST_STATE_PERSIST_FAILED',
      'Update verification state could not be persisted',
      error,
    );
  }
  if (result?.changes !== 1) {
    throw new UpdateManifestError(
      'MANIFEST_STATE_PERSIST_FAILED',
      'Update verification state was not persisted',
    );
  }
}

/**
 * Accept a verified manifest only when its revision is monotonic. A same-revision
 * manifest must be byte-identical; a newer revision is persisted before use.
 */
function acceptVerifiedUpdateManifest(verified: VerifiedUpdateManifest): void {
  const next = advanceUpdateManifestWatermarkViaSibling(verified, readUpdateManifestWatermarkRaw());
  if (next !== null) {
    writeUpdateManifestWatermarkRaw(next);
  }
}

function manifestErrorCode(
  error: unknown,
  fallback: UpdateManifestErrorCode,
): UpdateManifestErrorCode {
  return isUpdateManifestError(error) ? error.code : fallback;
}

function reportManifestFailure(
  send: SendFn,
  error: unknown,
  fallbackCode: UpdateManifestErrorCode,
  logId: LogMessageId,
  warnPrefix: string,
): void {
  const code = manifestErrorCode(error, fallbackCode);
  const safe = sanitizeLogMessage(error instanceof Error ? error.message : String(error));
  if (isNetworkClassFailure(error)) {
    emitOffline(send, safe);
    return;
  }
  console.warn(formatLogId(logId, `${warnPrefix} ${safe}`));
  const payload: UpdateErrorPayload = { message: safe, code };
  send('update:error', payload);
}

function reportManifestCheckFailure(send: SendFn, error: UpdateManifestError): void {
  reportManifestFailure(
    send,
    error,
    error.code,
    'mcL1643',
    '[updater] update verification failed:',
  );
}

function announceAvailableUpdate(send: SendFn, version: string, epoch: number): void {
  if (epoch !== updateCheckEpoch) return;
  const releaseUrl = releaseUrlForVersion(version);
  lastAppReleaseUrl = releaseUrl;
  send('update:available', {
    version,
    releaseUrl,
    isPackaged: true,
    isMac: process.platform === 'darwin',
  });
  void (async () => {
    try {
      const releases = await fetchGithubReleases();
      if (epoch !== updateCheckEpoch) return;
      const match = pickLatestPublishedRelease(releases);
      if (match?.version === version) {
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
 * True for a packaged Windows copy extracted from the no-install zip. electron-updater
 * would run the NSIS installer there and create a second, installed copy.
 * Only a missing uninstaller counts; any other error keeps auto-update on.
 */
function isWindowsZipCopy(): boolean {
  // OS-specific: only the Windows NSIS installer leaves an uninstaller beside the app.
  if (process.platform !== 'win32') return false;
  try {
    statSync(join(dirname(process.execPath), WIN_NSIS_UNINSTALLER));
    return false;
  } catch (e: unknown) {
    if ((e as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
      console.debug('[updater] Windows zip copy detected; updates open the release page');
      return true;
    }
    console.debug(
      '[updater] uninstaller check failed; keeping auto-update:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
    return false;
  }
}

/**
 * Release offered by the manual update path. Windows zip copies trust only the signed
 * manifest (and its own tag's asset URL), never unsigned release metadata.
 */
async function findManualUpdateRelease(requireSignedManifest: boolean): Promise<{
  version: string;
  releaseUrl: string;
  verified: VerifiedUpdateManifest | null;
} | null> {
  if (!requireSignedManifest) {
    const latest = pickLatestPublishedRelease(await fetchGithubReleases());
    return latest ? { ...latest, verified: null } : null;
  }
  const verified = await loadVerifiedUpdateManifestViaSibling();
  acceptVerifiedUpdateManifest(verified);
  const version = verified.manifest.releaseVersion;
  return { version, releaseUrl: releaseUrlForVersion(version), verified };
}

/** Portable zip name this Windows build must download and verify for a manual update. */
export function expectedWindowsPortableZipName(
  version: string,
  arch: string = process.arch,
): string {
  const normalizedArch = arch === 'arm64' ? 'arm64' : 'x64';
  return `Mesh-client-${version}-win-${normalizedArch}.zip`;
}

/**
 * Download the signed portable zip into a unique temp directory, streaming through
 * size/SHA-256 verification before handing the file to the user.
 */
async function downloadVerifiedPortableZip(
  verified: VerifiedUpdateManifest,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const { manifest } = verified;
  const artifactName = expectedWindowsPortableZipName(manifest.releaseVersion);
  const artifact = manifest.artifacts.find((entry) => entry.name === artifactName);
  if (!artifact) {
    throw new UpdateManifestError(
      'DOWNLOADED_FILE_UNVERIFIED',
      'Signed update manifest has no portable zip for this architecture',
    );
  }
  const url = `${UPDATE_MANIFEST_DOWNLOAD_BASE_URL}/${encodeURIComponent(manifest.releaseTag)}/${encodeURIComponent(artifact.name)}`;
  const dir = await mkdtemp(join(tmpdir(), 'mesh-portable-update-'));
  const filePath = join(dir, artifact.name);
  const controller = new AbortController();
  let response: Response | null = null;
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let maxTimer: ReturnType<typeof setTimeout> | null = null;
  let timeoutReason: 'idle' | 'total' | null = null;
  let bodyClosed = false;

  const clearTimers = () => {
    if (idleTimer) clearTimeout(idleTimer);
    if (maxTimer) clearTimeout(maxTimer);
    idleTimer = null;
    maxTimer = null;
  };
  const armIdleTimer = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      timeoutReason = 'idle';
      controller.abort();
    }, UPDATE_PORTABLE_DOWNLOAD_IDLE_TIMEOUT_MS);
    idleTimer.unref?.();
  };
  maxTimer = setTimeout(() => {
    timeoutReason = 'total';
    controller.abort();
  }, UPDATE_PORTABLE_DOWNLOAD_MAX_DURATION_MS);
  maxTimer.unref?.();

  const cancelBody = async (reason: string) => {
    if (!response?.body || bodyClosed) return;
    try {
      await response.body.cancel();
      bodyClosed = true;
    } catch (error: unknown) {
      console.debug(
        `[updater] portable zip ${reason} cancel failed:`,
        sanitizeLogMessage(error instanceof Error ? error.name : String(error)),
      );
    }
  };

  try {
    armIdleTimer();
    try {
      response = await fetchImpl(url, {
        headers: { 'Accept-Encoding': 'identity' },
        signal: controller.signal,
      });
    } catch (error: unknown) {
      throw new UpdateManifestError(
        'MANIFEST_FETCH_FAILED',
        timeoutReason ? 'Update zip download timed out' : 'Could not download update zip',
        error,
      );
    }
    if (!response.ok || !response.body) {
      throw new UpdateManifestError(
        'MANIFEST_FETCH_FAILED',
        `Update zip request failed (HTTP ${String(response.status)})`,
      );
    }
    const declared = response.headers.get('content-length');
    if (declared != null) {
      const parsed = Number(declared);
      if (Number.isFinite(parsed) && parsed !== artifact.size) {
        await cancelBody('size mismatch');
        throw new UpdateManifestError(
          'DOWNLOADED_FILE_UNVERIFIED',
          'Update zip size does not match the signed release manifest',
        );
      }
    }
    handle = await open(filePath, 'wx', 0o600);
    const hash = createHash('sha256');
    const reader = response.body.getReader();
    let total = 0;
    try {
      for (;;) {
        armIdleTimer();
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        armIdleTimer();
        total += value.byteLength;
        if (total > artifact.size) {
          await reader.cancel().catch((error: unknown) => {
            console.debug(
              '[updater] portable zip oversize cancel failed:',
              sanitizeLogMessage(error instanceof Error ? error.name : String(error)),
            );
          });
          bodyClosed = true;
          throw new UpdateManifestError(
            'DOWNLOADED_FILE_UNVERIFIED',
            'Update zip exceeds the signed release manifest size',
          );
        }
        hash.update(value);
        await handle.write(value);
      }
      bodyClosed = true;
    } catch (error: unknown) {
      await reader.cancel().catch((cancelError: unknown) => {
        console.debug(
          '[updater] portable zip stream cancel failed:',
          sanitizeLogMessage(cancelError instanceof Error ? cancelError.name : String(cancelError)),
        );
      });
      bodyClosed = true;
      throw error;
    } finally {
      reader.releaseLock();
    }
    if (total !== artifact.size || hash.digest('hex') !== artifact.sha256) {
      throw new UpdateManifestError(
        'DOWNLOADED_FILE_UNVERIFIED',
        'Update zip digest does not match the signed release manifest',
      );
    }
    await handle.close();
    handle = null;
    await verifyDownloadedUpdateForVersionViaSibling(
      verified,
      manifest.releaseVersion,
      manifest.releaseVersion,
      filePath,
      Date.now(),
    );
    return filePath;
  } catch (error: unknown) {
    controller.abort();
    await cancelBody('cleanup');
    if (handle) {
      await handle.close().catch((closeError: unknown) => {
        console.debug(
          '[updater] portable zip close failed:',
          sanitizeLogMessage(closeError instanceof Error ? closeError.name : String(closeError)),
        );
      });
    }
    await rm(dir, { recursive: true, force: true }).catch((rmError: unknown) => {
      console.debug(
        '[updater] portable zip cleanup failed:',
        sanitizeLogMessage(rmError instanceof Error ? rmError.message : String(rmError)),
      );
    });
    if (timeoutReason && !isUpdateManifestError(error)) {
      throw new UpdateManifestError(
        'MANIFEST_FETCH_FAILED',
        timeoutReason === 'total'
          ? 'Update zip download exceeded the overall time limit'
          : 'Update zip download timed out',
        error,
      );
    }
    throw error;
  } finally {
    clearTimers();
  }
}

/**
 * Manual update check — used in dev, for Windows zip copies (signed manifest required), and
 * as a fallback when packaged but electron-updater is missing or failed to load (so IPC
 * handlers still register).
 */
function registerGithubReleaseApiHandlers(
  send: SendFn,
  uiReportsPackaged: boolean,
  requireSignedManifest = false,
): void {
  const doCheck = async () => {
    if (!net.isOnline()) {
      emitOffline(send, 'net.isOnline()===false');
      return;
    }
    const epoch = ++updateCheckEpoch;
    lastAppReleaseUrl = null;
    manualVerifiedManifest = null;
    manualOfferedVersion = null;
    try {
      const latest = await findManualUpdateRelease(requireSignedManifest);
      if (epoch !== updateCheckEpoch) return;
      const localVersion = app.getVersion();
      if (latest && semverGt(latest.version, localVersion)) {
        lastAppReleaseUrl = latest.releaseUrl;
        if (requireSignedManifest) {
          manualVerifiedManifest = latest.verified;
          manualOfferedVersion = latest.version;
        }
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
      // catch-no-log-ok superseded checks are discarded; current failures are logged below
      if (epoch !== updateCheckEpoch) return;
      if (requireSignedManifest && isUpdateManifestError(e)) {
        reportManifestCheckFailure(send, e);
        return;
      }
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
    requireUpdaterRuntime().assertIpcSender(event, 'update:check');
    if (!beginCheckOrOffline(send, false)) return;
    await doCheck();
  });

  ipcMain.handle('update:download', async (event: IpcMainInvokeEvent) => {
    requireUpdaterRuntime().assertIpcSender(event, 'update:download');
    if (!uiReportsPackaged) return;
    if (!requireSignedManifest || process.platform !== 'win32') {
      await openAppReleasePage(send);
      return;
    }
    if (portableDownloadInProgress) return;
    portableDownloadInProgress = true;
    try {
      const verified = requireManifestForDownloadViaSibling(
        manualVerifiedManifest,
        manualOfferedVersion,
        Date.now(),
      );
      const filePath = await downloadVerifiedPortableZip(verified);
      shell.showItemInFolder(filePath);
      send('update:portable-downloaded');
    } catch (e: unknown) {
      if (isUpdateManifestError(e)) {
        reportManifestFailure(send, e, e.code, 'mcL1645', '[updater] update download blocked:');
        return;
      }
      console.debug(
        '[main/updater] catch:',
        sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );
      reportCheckFailure(send, e, '[updater] update:download failed:');
    } finally {
      portableDownloadInProgress = false;
    }
  });

  ipcMain.handle('update:install', (event: IpcMainInvokeEvent) => {
    requireUpdaterRuntime().assertIpcSender(event, 'update:install');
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

  // Never let electron-updater start a download before our signed-manifest and
  // release-version checks pass. Auto-download is triggered explicitly in doCheck.
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = false;

  const verifyDownloadedEvent = async (info: {
    version?: unknown;
    downloadedFile?: unknown;
  }): Promise<void> => {
    const session = activeDownload;
    const version = typeof info?.version === 'string' ? info.version : null;
    const filePath = typeof info?.downloadedFile === 'string' ? info.downloadedFile : '';
    try {
      const verified = await verifyDownloadedUpdateForVersionViaSibling(
        session?.manifest ?? null,
        session?.version ?? null,
        version,
        filePath,
        Date.now(),
      );
      if (activeDownload !== session) return;
      activeDownload = null;
      verifiedDownload = {
        filePath,
        version: verified.manifest.releaseVersion,
        expiresAt: verified.manifest.expiresAt,
        manifest: verified,
      };
      send('update:downloaded');
    } catch (e: unknown) {
      // catch-no-log-ok superseded verification is discarded; other failures go through reportManifestFailure
      if (activeDownload !== session) return;
      activeDownload = null;
      verifiedDownload = null;
      const error = isUpdateManifestError(e)
        ? e
        : new UpdateManifestError(
            'DOWNLOADED_FILE_UNVERIFIED',
            'Downloaded update file could not be verified',
            e,
          );
      reportManifestFailure(
        send,
        error,
        error.code,
        'mcL1644',
        '[updater] downloaded update verification failed:',
      );
    }
  };

  updater.on('update-available', (info: { version?: unknown }) => {
    offeredVersionFromEvent = typeof info?.version === 'string' ? info.version : null;
  });

  updater.on('download-progress', (progress: { percent: number }) => {
    send('update:progress', { percent: Math.round(progress.percent) });
  });

  updater.on('update-downloaded', (info: { version?: unknown; downloadedFile?: unknown }) => {
    void verifyDownloadedEvent(info);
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
    const epoch = ++updateCheckEpoch;
    currentVerifiedManifest = null;
    offeredVersion = null;
    offeredVersionFromEvent = null;
    lastAppReleaseUrl = null;
    try {
      const verified = await loadVerifiedUpdateManifestViaSibling();
      acceptVerifiedUpdateManifest(verified);
      if (epoch !== updateCheckEpoch) return;
      currentVerifiedManifest = verified;

      const result: unknown = await updater.checkForUpdates();
      if (epoch !== updateCheckEpoch) return;
      const resultObj =
        result && typeof result === 'object'
          ? (result as { isUpdateAvailable?: unknown; updateInfo?: { version?: unknown } })
          : null;
      const offeredFromResult =
        typeof resultObj?.updateInfo?.version === 'string' ? resultObj.updateInfo.version : null;
      const version = offeredFromResult ?? offeredVersionFromEvent;
      const available =
        resultObj?.isUpdateAvailable === true ||
        (resultObj?.isUpdateAvailable !== false && version != null);
      if (!available) {
        send('update:not-available');
        return;
      }
      if (!version || version !== verified.manifest.releaseVersion) {
        throw new UpdateManifestError(
          'UPDATE_VERSION_MISMATCH',
          'Offered update version does not match the signed release manifest',
        );
      }
      offeredVersion = version;
      announceAvailableUpdate(send, version, epoch);

      if (!downloadInProgress && activeDownload === null && readAutoUpdateDownloadEnabled()) {
        const session: ActiveDownload = { manifest: verified, version };
        try {
          requireManifestForDownloadViaSibling(verified, version, Date.now());
          verifiedDownload = null;
          activeDownload = session;
          downloadInProgress = true;
          try {
            await updater.downloadUpdate();
          } catch (e: unknown) {
            if (activeDownload === session) activeDownload = null;
            throw e;
          } finally {
            downloadInProgress = false;
          }
        } catch (e: unknown) {
          if (activeDownload === session) activeDownload = null;
          if (isUpdateManifestError(e)) {
            reportManifestFailure(send, e, e.code, 'mcL1645', '[updater] update download blocked:');
            return;
          }
          console.debug(
            '[main/updater] catch:',
            sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
          );
          reportCheckFailure(send, e, '[updater] auto-download failed:');
        }
      }
    } catch (e: unknown) {
      if (epoch !== updateCheckEpoch) return;
      if (isUpdateManifestError(e)) {
        reportManifestCheckFailure(send, e);
        return;
      }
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
    requireUpdaterRuntime().assertIpcSender(event, 'update:check');
    if (!beginCheckOrOffline(send, false)) return;
    await doCheck();
  });

  ipcMain.handle('update:download', async (event: IpcMainInvokeEvent) => {
    requireUpdaterRuntime().assertIpcSender(event, 'update:download');
    if (downloadInProgress || activeDownload !== null) return;
    try {
      const verified = requireManifestForDownloadViaSibling(
        currentVerifiedManifest,
        offeredVersion,
        Date.now(),
      );
      const session: ActiveDownload = {
        manifest: verified,
        version: verified.manifest.releaseVersion,
      };
      verifiedDownload = null;
      activeDownload = session;
      downloadInProgress = true;
      try {
        await updater.downloadUpdate();
      } catch (e: unknown) {
        if (activeDownload === session) activeDownload = null;
        throw e;
      } finally {
        downloadInProgress = false;
      }
    } catch (e: unknown) {
      if (isUpdateManifestError(e)) {
        reportManifestFailure(send, e, e.code, 'mcL1645', '[updater] update download blocked:');
        return;
      }
      console.debug(
        '[main/updater] catch:',
        sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );
      reportCheckFailure(send, e, '[updater] update:download failed:');
    }
  });

  ipcMain.handle('update:install', async (event: IpcMainInvokeEvent) => {
    requireUpdaterRuntime().assertIpcSender(event, 'update:install');
    const ready = verifiedDownload;
    if (!ready) {
      reportManifestFailure(
        send,
        new UpdateManifestError(
          'UPDATE_NOT_VERIFIED',
          'No verified update download is ready to install',
        ),
        'UPDATE_NOT_VERIFIED',
        'mcL1646',
        '[updater] update install blocked:',
      );
      return;
    }
    const expiresMs = Date.parse(ready.expiresAt);
    if (!Number.isFinite(expiresMs) || Date.now() >= expiresMs) {
      verifiedDownload = null;
      reportManifestFailure(
        send,
        new UpdateManifestError('MANIFEST_EXPIRED', 'Update manifest has expired'),
        'MANIFEST_EXPIRED',
        'mcL1646',
        '[updater] update install blocked:',
      );
      return;
    }
    const installerPath = updaterExecutablePath(updater);
    if (verifiedDownload !== ready) return;
    if (installerPath == null || installerPath !== ready.filePath) {
      verifiedDownload = null;
      reportManifestFailure(
        send,
        new UpdateManifestError(
          'UPDATE_NOT_VERIFIED',
          'Update installer does not match the verified download',
        ),
        'UPDATE_NOT_VERIFIED',
        'mcL1646',
        '[updater] update install blocked:',
      );
      return;
    }
    try {
      await verifyDownloadedUpdateForVersionViaSibling(
        ready.manifest,
        ready.version,
        ready.version,
        installerPath,
        Date.now(),
      );
    } catch (e: unknown) {
      // catch-no-log-ok reportManifestFailure logs and sends update:error
      if (verifiedDownload !== ready) return;
      verifiedDownload = null;
      const error = isUpdateManifestError(e)
        ? e
        : new UpdateManifestError(
            'DOWNLOADED_FILE_UNVERIFIED',
            'Downloaded update file could not be verified',
            e,
          );
      reportManifestFailure(
        send,
        error,
        error.code,
        'mcL1646',
        '[updater] update install blocked:',
      );
      return;
    }
    if (verifiedDownload !== ready) return;
    try {
      verifiedDownload = null;
      updater.quitAndInstall(false, true);
    } catch (e: unknown) {
      // catch-no-log-ok reportCheckFailure logs and sends update:error
      reportCheckFailure(send, e, '[updater] quitAndInstall failed:');
    }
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

  if (app.isPackaged && isWindowsZipCopy()) {
    registerGithubReleaseApiHandlers(send, true, true);
  } else if (app.isPackaged) {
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
    // Do not reset manifest/download ownership while an update is offered, downloading,
    // or verified ready to install; explicit user checks still start a fresh check.
    if (!net.isOnline() || downloadInProgress || verifiedDownload != null) return;
    checkNow?.();
  }, CHECK_INTERVAL_MS);
  checkIntervalHandle.unref();

  ipcMain.handle('update:open-releases', async (event: IpcMainInvokeEvent, url?: string) => {
    requireUpdaterRuntime().assertIpcSender(event, 'update:open-releases');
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
