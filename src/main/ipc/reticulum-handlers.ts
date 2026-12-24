import type { BrowserWindow } from 'electron';
import { ipcMain, shell } from 'electron';

import { parseGamesActionRequest } from '../../shared/games-types';
import { isNomadContentSourceErrorCode } from '../../shared/nomad-types';
import type {
  ReticulumSidecarStartOptions,
  ReticulumSidecarStatus,
} from '../../shared/reticulum-types';
import {
  parseVoiceMemoAudioRequest,
  parseVoiceMemoSessionRequest,
  VOICE_MEMO_AUDIO_API_PATH,
  VOICE_MEMO_CANCEL_API_PATH,
  VOICE_MEMO_DATA_BASE64_MAX,
  VOICE_MEMO_START_API_PATH,
  VOICE_MEMO_STOP_API_PATH,
} from '../../shared/reticulum-voice-memo-types';
import { canonicalizeReticulumDestinationHash } from '../../shared/reticulumDestinationHash';
import {
  isExpectedReticulumProxyError,
  type ReticulumProxyIpcErrorEnvelope,
  reticulumProxyIpcErrorEnvelope,
} from '../../shared/reticulumProxyIpcError';
import {
  isReticulumStartAbortError,
  reticulumStartAbortReason,
} from '../../shared/reticulumStartAbort';
import { MS_PER_MINUTE } from '../../shared/timeConstants';
import { parseVoiceAudioRequest, VOICE_AUDIO_API_PATH } from '../../shared/voice-types';
import { createIpcRateLimiter } from '../ipcRateLimit';
import { sanitizeLogMessage } from '../log-service';
import type { BlocklistExportResult, BlocklistImportFileResult } from '../reticulum-blocklist-file';
import { readBlocklistFromFile, saveBlocklistToFile } from '../reticulum-blocklist-file';
import {
  isAllowedNomadContentSourcePath,
  NOMAD_CONTENT_SOURCE_API_PATH,
  readFirstExistingConfig,
  showNomadContentSourceDialog,
  showReticulumConfigImportDialog,
} from '../reticulum-config-paths';
import { validateReticulumUserConfig } from '../reticulum-config-validate';
import {
  saveReticulumIdentityExportDialog,
  showReticulumIdentityBackupImportDialog,
  showReticulumIdentityImportDialog,
} from '../reticulum-identity-import';
import { assertReticulumProxyPath } from '../reticulum-proxy-path';
import {
  isAllowedRncpRevealPath,
  isAllowedRncpSaveDirectoryPath,
  isAllowedRncpSendFilePath,
  showRncpOpenFileDialog,
  showRncpSaveDirectoryDialog,
} from '../reticulum-remote-paths';
import {
  resolveAllowedRngitCloneParent,
  resolveAllowedRngitDownloadDir,
  resolveAllowedRngitHostContentSource,
  resolveAllowedRngitRevealPath,
  showRngitCloneParentDialog,
  showRngitHostContentSourceDialog,
  showRngitSaveDirectoryDialog,
} from '../reticulum-rngit-paths';
import type { ReticulumSidecarManager } from '../reticulum-sidecar-manager';
import { detectSystemReticulum } from '../reticulum-system-instance';
import { parseEnabledInterfaceNames, parseObservedAtMs } from '../reticulumInterfaceIssueScope';
import { assertIpcSender } from '../validate-ipc-sender';
import { isLxmfRecentApiPath } from './reticulumLxmfRecentPath';

/** Shared rolling window for all reticulum proxy verbs (Get/Post/Put/Delete). */
const reticulumProxyIpcRateLimit = createIpcRateLimiter({
  max: 900,
  windowMs: MS_PER_MINUTE,
  label: 'reticulum:proxy',
});

/**
 * Inbound LXMF catch-up (`GET /api/v1/lxmf/recent`). Own bucket so WS-lag recovery
 * cannot be starved by peer/interface polls — and cannot monopolize the shared ceiling.
 */
const reticulumLxmfRecentIpcRateLimit = createIpcRateLimiter({
  max: 120,
  windowMs: MS_PER_MINUTE,
  label: 'reticulum:lxmfRecent',
});

/**
 * Realtime LXST PCM ingest: QualityHigh is ~16.7 frames/s (~1000/min).
 * Separate from the shared 900/min proxy bucket so calls do not starve mesh control IPC.
 */
const reticulumVoiceAudioIpcRateLimit = createIpcRateLimiter({
  max: 2000,
  windowMs: MS_PER_MINUTE,
  label: 'reticulum:voiceSendAudio',
});

/**
 * LRGP games control/poll traffic. Own bucket so session polls + moves do not
 * starve the shared 900/min reticulum proxy ceiling.
 */
const reticulumGamesIpcRateLimit = createIpcRateLimiter({
  max: 600,
  windowMs: MS_PER_MINUTE,
  label: 'reticulum:games',
});

/** Blocklist import/export file dialogs — same ceiling as other export dialogs. */
const reticulumBlocklistFileIpcRateLimit = createIpcRateLimiter({
  max: 5,
  windowMs: MS_PER_MINUTE,
  label: 'reticulum:blocklistFile',
});

const DEDICATED_PROXY = { allowDedicatedRoutes: true } as const;

function assertGamesSessionId(sessionId: unknown): string | { error: string } {
  if (typeof sessionId !== 'string' || sessionId.length === 0 || sessionId.length > 128) {
    return { error: 'invalid_session_id' };
  }
  return sessionId;
}

export interface ReticulumIpcDeps {
  idleStatus: ReticulumSidecarStatus;
  ensureManager: () => ReticulumSidecarManager;
  getManager: () => ReticulumSidecarManager | null;
  getMainWindow: () => BrowserWindow | null;
}

function parseReticulumStartOptions(opts: unknown): ReticulumSidecarStartOptions {
  if (opts == null) return {};
  if (typeof opts !== 'object' || Array.isArray(opts)) {
    throw new Error('reticulum:start options must be an object');
  }
  const reuseIfRunning = (opts as Record<string, unknown>).reuseIfRunning;
  if (reuseIfRunning != null && typeof reuseIfRunning !== 'boolean') {
    throw new Error('reticulum:start reuseIfRunning must be boolean');
  }
  return reuseIfRunning == null ? {} : { reuseIfRunning };
}

function logReticulumProxyFailure(method: string, err: unknown, apiPath?: string): void {
  const message = err instanceof Error ? err.message : String(err);
  const log = isExpectedReticulumProxyError(err) ? console.debug : console.error;
  const pathSuffix = apiPath ? ` path=${sanitizeLogMessage(apiPath)}` : '';
  log(`[ReticulumIPC] ${method} failed${pathSuffix}:`, sanitizeLogMessage(message));
}

/**
 * Expected restart/transient failures: return an envelope (preload rethrows) so
 * Electron does not emit `[error] Error occurred in handler for 'reticulum:proxy*'`.
 * Unexpected failures still throw.
 */
function settleReticulumProxyFailure(
  method: string,
  err: unknown,
  apiPath?: string,
): ReticulumProxyIpcErrorEnvelope {
  logReticulumProxyFailure(method, err, apiPath);
  const message = err instanceof Error ? err.message : String(err);
  if (isExpectedReticulumProxyError(err)) {
    return reticulumProxyIpcErrorEnvelope(sanitizeLogMessage(message));
  }
  throw err;
}

function assertProxyApiPath(apiPath: unknown): string {
  if (typeof apiPath !== 'string') {
    throw new Error('Reticulum proxy path must be a string');
  }
  return apiPath;
}

/**
 * Requirement + picker-allowlist checks for `reticulum:setRncpListener` dirs.
 * Returns the rejection error code, or null when the config is acceptable.
 */
function validateRncpListenerDirs(opts: {
  enabled: boolean;
  allowFetch: boolean;
  saveDir?: string;
  fetchJail?: string;
}): string | null {
  const { enabled, allowFetch, saveDir, fetchJail } = opts;
  if (enabled && saveDir == null) {
    console.warn('mcL0171 [ReticulumIPC] setRncpListener rejected: save_dir required when enabled');
    return 'save_dir_required';
  }
  if (allowFetch && fetchJail == null) {
    console.warn(
      'mcL0172 [ReticulumIPC] setRncpListener rejected: fetch_jail required when allow_fetch is true',
    );
    return 'fetch_jail_required';
  }
  if (saveDir != null && !isAllowedRncpSaveDirectoryPath(saveDir)) {
    console.warn(
      'mcL0173 [ReticulumIPC] setRncpListener rejected save_dir not from picker:',
      sanitizeLogMessage(saveDir),
    );
    return 'save_dir_not_from_picker';
  }
  if (fetchJail != null && !isAllowedRncpSaveDirectoryPath(fetchJail)) {
    console.warn(
      'mcL0174 [ReticulumIPC] setRncpListener rejected fetch_jail not from picker:',
      sanitizeLogMessage(fetchJail),
    );
    return 'fetch_jail_not_from_picker';
  }
  return null;
}

/** Register Reticulum sidecar IPC handlers (`reticulum:*`). */
export function registerReticulumIpcHandlers(deps: ReticulumIpcDeps): void {
  const { idleStatus, ensureManager, getManager } = deps;

  ipcMain.handle('reticulum:start', async (event, opts: unknown) => {
    assertIpcSender(event, 'reticulum:start');
    try {
      console.debug('[ReticulumIPC] start');
      const m = ensureManager();
      return await m.start(parseReticulumStartOptions(opts));
    } catch (err) {
      // A quit aborts an in-flight start by design. Resolve with the idle status so the
      // renderer does not report a connect failure and Electron does not log an unhandled
      // handler error while the app is shutting down.
      if (isReticulumStartAbortError(err) && reticulumStartAbortReason(err) === 'quit') {
        console.debug('[ReticulumIPC] start skipped (app quitting)');
        return idleStatus;
      }
      console.error(
        'mcL0175 [ReticulumIPC] start failed:',
        sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
      );
      throw err;
    }
  });

  ipcMain.handle('reticulum:stop', async (event) => {
    assertIpcSender(event, 'reticulum:stop');
    try {
      console.debug('[ReticulumIPC] stop');
      await getManager()?.stop();
    } catch (err) {
      console.error(
        'mcL0176 [ReticulumIPC] stop failed:',
        sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
      );
      throw err;
    }
  });

  ipcMain.handle('reticulum:getStatus', (event) => {
    assertIpcSender(event, 'reticulum:getStatus');
    return getManager()?.getStatus() ?? idleStatus;
  });

  ipcMain.handle('reticulum:syncInterfaceIssueScope', (event, enabledInterfaceNames: unknown) => {
    assertIpcSender(event, 'reticulum:syncInterfaceIssueScope');
    const names = parseEnabledInterfaceNames(enabledInterfaceNames);
    const m = getManager();
    if (!m) return idleStatus;
    return m.syncInterfaceIssueScope(names);
  });

  ipcMain.handle(
    'reticulum:clearInterfaceIssuesForOnlineInterfaces',
    (event, onlineInterfaceNames: unknown, observedAtMs: unknown) => {
      assertIpcSender(event, 'reticulum:clearInterfaceIssuesForOnlineInterfaces');
      const names = parseEnabledInterfaceNames(onlineInterfaceNames);
      const observedAt = parseObservedAtMs(observedAtMs);
      const m = getManager();
      if (!m) return idleStatus;
      return m.clearInterfaceIssuesForOnlineInterfaces(names, observedAt);
    },
  );

  ipcMain.handle('reticulum:proxyGet', async (event, apiPath: unknown) => {
    assertIpcSender(event, 'reticulum:proxyGet');
    const pathArg = assertReticulumProxyPath(assertProxyApiPath(apiPath), { method: 'GET' });
    try {
      // Rate-limit inside try so checkOrThrow settles as an expected soft envelope
      // (avoids Electron `[error] Error occurred in handler` spam).
      if (isLxmfRecentApiPath(pathArg)) {
        reticulumLxmfRecentIpcRateLimit.checkOrThrow();
      } else {
        reticulumProxyIpcRateLimit.checkOrThrow();
      }
      const m = ensureManager();
      const body = await m.proxyGet(pathArg);
      return body;
    } catch (err) {
      console.debug(
        '[main/ipc/reticulum-handlers] catch:',
        sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
      );

      return settleReticulumProxyFailure('proxyGet', err, pathArg);
    }
  });

  ipcMain.handle('reticulum:proxyPost', async (event, apiPath: unknown, body: unknown) => {
    assertIpcSender(event, 'reticulum:proxyPost');
    const pathArg = assertReticulumProxyPath(assertProxyApiPath(apiPath));
    try {
      reticulumProxyIpcRateLimit.checkOrThrow();
      const m = ensureManager();
      const result = await m.proxyPost(pathArg, body);
      return result;
    } catch (err) {
      console.debug(
        '[main/ipc/reticulum-handlers] catch:',
        sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
      );

      return settleReticulumProxyFailure('proxyPost', err, pathArg);
    }
  });

  /**
   * LXMF voice memo PCM ingest. Separate bucket from live LXST voice so memo
   * recording does not starve live-call TX or the shared proxy ceiling.
   * 2000/min matches the live-voice bucket (QualityHigh ~16.7 frames/s).
   */
  const reticulumVoiceMemoAudioIpcRateLimit = createIpcRateLimiter({
    max: 2000,
    windowMs: MS_PER_MINUTE,
    label: 'reticulum:voiceMemoSendAudio',
  });

  /**
   * Realtime LXST PCM frames. Uses a dedicated rate limit (not the shared 900/min
   * proxy ceiling) so voice TX does not starve control-plane proxy IPC.
   */
  ipcMain.handle('reticulum:voiceSendAudio', async (event, opts: unknown) => {
    assertIpcSender(event, 'reticulum:voiceSendAudio');
    reticulumVoiceAudioIpcRateLimit.checkOrThrow();
    const parsed = parseVoiceAudioRequest(opts);
    if ('error' in parsed) {
      return { ok: false, error: parsed.error };
    }
    try {
      const m = ensureManager();
      return await m.proxyPost(VOICE_AUDIO_API_PATH, parsed, DEDICATED_PROXY);
    } catch (err) {
      console.debug(
        '[main/ipc/reticulum-handlers] catch:',
        sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
      );

      return settleReticulumProxyFailure('voiceSendAudio', err, VOICE_AUDIO_API_PATH);
    }
  });

  ipcMain.handle('reticulum:voiceMemoStart', async (event, opts: unknown) => {
    assertIpcSender(event, 'reticulum:voiceMemoStart');
    const body = opts != null && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
    try {
      const m = ensureManager();
      return await m.proxyPost(VOICE_MEMO_START_API_PATH, body, DEDICATED_PROXY);
    } catch (err) {
      console.debug(
        '[main/ipc/reticulum-handlers] catch:',
        sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
      );

      return settleReticulumProxyFailure('voiceMemoStart', err, VOICE_MEMO_START_API_PATH);
    }
  });

  ipcMain.handle('reticulum:voiceMemoSendAudio', async (event, opts: unknown) => {
    assertIpcSender(event, 'reticulum:voiceMemoSendAudio');
    reticulumVoiceMemoAudioIpcRateLimit.checkOrThrow();
    const parsed = parseVoiceMemoAudioRequest(opts);
    if ('error' in parsed) {
      return { ok: false, error: parsed.error };
    }
    try {
      const m = ensureManager();
      return await m.proxyPost(VOICE_MEMO_AUDIO_API_PATH, parsed, DEDICATED_PROXY);
    } catch (err) {
      console.debug(
        '[main/ipc/reticulum-handlers] catch:',
        sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
      );

      return settleReticulumProxyFailure('voiceMemoSendAudio', err, VOICE_MEMO_AUDIO_API_PATH);
    }
  });

  ipcMain.handle('reticulum:voiceMemoStop', async (event, opts: unknown) => {
    assertIpcSender(event, 'reticulum:voiceMemoStop');
    const parsed = parseVoiceMemoSessionRequest(opts);
    if ('error' in parsed) {
      return { ok: false, error: parsed.error };
    }
    try {
      const m = ensureManager();
      const result = await m.proxyPost(VOICE_MEMO_STOP_API_PATH, parsed, DEDICATED_PROXY);
      if (
        result &&
        typeof result === 'object' &&
        !Array.isArray(result) &&
        typeof (result as Record<string, unknown>).ogg_base64 === 'string' &&
        ((result as Record<string, unknown>).ogg_base64 as string).length >
          VOICE_MEMO_DATA_BASE64_MAX
      ) {
        return { ok: false, error: 'ogg_base64_too_large' };
      }
      return result;
    } catch (err) {
      console.debug(
        '[main/ipc/reticulum-handlers] catch:',
        sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
      );

      return settleReticulumProxyFailure('voiceMemoStop', err, VOICE_MEMO_STOP_API_PATH);
    }
  });

  ipcMain.handle('reticulum:voiceMemoCancel', async (event, opts: unknown) => {
    assertIpcSender(event, 'reticulum:voiceMemoCancel');
    const parsed = parseVoiceMemoSessionRequest(opts);
    if ('error' in parsed) {
      return { ok: false, error: parsed.error };
    }
    try {
      const m = ensureManager();
      return await m.proxyPost(VOICE_MEMO_CANCEL_API_PATH, parsed, DEDICATED_PROXY);
    } catch (err) {
      console.debug(
        '[main/ipc/reticulum-handlers] catch:',
        sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
      );

      return settleReticulumProxyFailure('voiceMemoCancel', err, VOICE_MEMO_CANCEL_API_PATH);
    }
  });

  ipcMain.handle('reticulum:factoryReset', async (event) => {
    assertIpcSender(event, 'reticulum:factoryReset');
    try {
      const m = ensureManager();
      console.warn('mcL0177 [ReticulumIPC] factoryReset invoked');
      return await m.factoryReset();
    } catch (err) {
      logReticulumProxyFailure('factoryReset', err, '/api/v1/system/factory-reset');
      throw err;
    }
  });

  ipcMain.handle('reticulum:proxyPut', async (event, apiPath: unknown, body: unknown) => {
    assertIpcSender(event, 'reticulum:proxyPut');
    const pathArg = assertReticulumProxyPath(assertProxyApiPath(apiPath));
    try {
      reticulumProxyIpcRateLimit.checkOrThrow();
      const m = ensureManager();
      return await m.proxyPut(pathArg, body);
    } catch (err) {
      console.debug(
        '[main/ipc/reticulum-handlers] catch:',
        sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
      );

      return settleReticulumProxyFailure('proxyPut', err, pathArg);
    }
  });

  ipcMain.handle('reticulum:proxyDelete', async (event, apiPath: unknown) => {
    assertIpcSender(event, 'reticulum:proxyDelete');
    const pathArg = assertReticulumProxyPath(assertProxyApiPath(apiPath));
    try {
      reticulumProxyIpcRateLimit.checkOrThrow();
      const m = ensureManager();
      return await m.proxyDelete(pathArg);
    } catch (err) {
      console.debug(
        '[main/ipc/reticulum-handlers] catch:',
        sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
      );

      return settleReticulumProxyFailure('proxyDelete', err, pathArg);
    }
  });

  /** Dedicated LRGP games channels — blocked on generic proxyGet/Post/Delete. */
  ipcMain.handle('reticulum:gamesStatus', async (event) => {
    assertIpcSender(event, 'reticulum:gamesStatus');
    reticulumGamesIpcRateLimit.checkOrThrow();
    try {
      return await ensureManager().proxyGet('/api/v1/games/status', DEDICATED_PROXY);
    } catch (err) {
      console.debug(
        '[main/ipc/reticulum-handlers] catch:',
        sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
      );

      return settleReticulumProxyFailure('gamesStatus', err, '/api/v1/games/status');
    }
  });

  ipcMain.handle('reticulum:gamesApps', async (event) => {
    assertIpcSender(event, 'reticulum:gamesApps');
    reticulumGamesIpcRateLimit.checkOrThrow();
    try {
      return await ensureManager().proxyGet('/api/v1/games/apps', DEDICATED_PROXY);
    } catch (err) {
      console.debug(
        '[main/ipc/reticulum-handlers] catch:',
        sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
      );

      return settleReticulumProxyFailure('gamesApps', err, '/api/v1/games/apps');
    }
  });

  ipcMain.handle('reticulum:gamesSessions', async (event, peer: unknown) => {
    assertIpcSender(event, 'reticulum:gamesSessions');
    reticulumGamesIpcRateLimit.checkOrThrow();
    const q =
      typeof peer === 'string' && peer.length > 0
        ? `/api/v1/games/sessions?peer=${encodeURIComponent(peer)}`
        : '/api/v1/games/sessions';
    try {
      return await ensureManager().proxyGet(q, DEDICATED_PROXY);
    } catch (err) {
      console.debug(
        '[main/ipc/reticulum-handlers] catch:',
        sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
      );

      return settleReticulumProxyFailure('gamesSessions', err, q);
    }
  });

  ipcMain.handle('reticulum:gamesSessionDetail', async (event, sessionId: unknown) => {
    assertIpcSender(event, 'reticulum:gamesSessionDetail');
    reticulumGamesIpcRateLimit.checkOrThrow();
    const idOrErr = assertGamesSessionId(sessionId);
    if (typeof idOrErr !== 'string') {
      return { ok: false, error: idOrErr.error };
    }
    const path = `/api/v1/games/sessions/${encodeURIComponent(idOrErr)}`;
    try {
      return await ensureManager().proxyGet(path, DEDICATED_PROXY);
    } catch (err) {
      console.debug(
        '[main/ipc/reticulum-handlers] catch:',
        sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
      );

      return settleReticulumProxyFailure('gamesSessionDetail', err, path);
    }
  });

  ipcMain.handle('reticulum:gamesAction', async (event, opts: unknown) => {
    assertIpcSender(event, 'reticulum:gamesAction');
    reticulumGamesIpcRateLimit.checkOrThrow();
    const parsed = parseGamesActionRequest(opts);
    if ('error' in parsed) {
      return { ok: false, error: parsed.error };
    }
    try {
      return await ensureManager().proxyPost('/api/v1/games/action', parsed, DEDICATED_PROXY);
    } catch (err) {
      console.debug(
        '[main/ipc/reticulum-handlers] catch:',
        sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
      );

      return settleReticulumProxyFailure('gamesAction', err, '/api/v1/games/action');
    }
  });

  ipcMain.handle('reticulum:gamesResend', async (event, sessionId: unknown) => {
    assertIpcSender(event, 'reticulum:gamesResend');
    reticulumGamesIpcRateLimit.checkOrThrow();
    const idOrErr = assertGamesSessionId(sessionId);
    if (typeof idOrErr !== 'string') {
      return { ok: false, error: idOrErr.error };
    }
    const path = `/api/v1/games/sessions/${encodeURIComponent(idOrErr)}/resend`;
    try {
      return await ensureManager().proxyPost(path, {}, DEDICATED_PROXY);
    } catch (err) {
      console.debug(
        '[main/ipc/reticulum-handlers] catch:',
        sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
      );

      return settleReticulumProxyFailure('gamesResend', err, path);
    }
  });

  ipcMain.handle('reticulum:gamesMarkRead', async (event, sessionId: unknown) => {
    assertIpcSender(event, 'reticulum:gamesMarkRead');
    reticulumGamesIpcRateLimit.checkOrThrow();
    const idOrErr = assertGamesSessionId(sessionId);
    if (typeof idOrErr !== 'string') {
      return { ok: false, error: idOrErr.error };
    }
    const path = `/api/v1/games/sessions/${encodeURIComponent(idOrErr)}/read`;
    try {
      return await ensureManager().proxyPost(path, {}, DEDICATED_PROXY);
    } catch (err) {
      console.debug(
        '[main/ipc/reticulum-handlers] catch:',
        sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
      );

      return settleReticulumProxyFailure('gamesMarkRead', err, path);
    }
  });

  ipcMain.handle('reticulum:gamesDeleteSession', async (event, sessionId: unknown) => {
    assertIpcSender(event, 'reticulum:gamesDeleteSession');
    reticulumGamesIpcRateLimit.checkOrThrow();
    const idOrErr = assertGamesSessionId(sessionId);
    if (typeof idOrErr !== 'string') {
      return { ok: false, error: idOrErr.error };
    }
    const path = `/api/v1/games/sessions/${encodeURIComponent(idOrErr)}`;
    try {
      return await ensureManager().proxyDelete(path, DEDICATED_PROXY);
    } catch (err) {
      console.debug(
        '[main/ipc/reticulum-handlers] catch:',
        sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
      );

      return settleReticulumProxyFailure('gamesDeleteSession', err, path);
    }
  });

  ipcMain.handle('reticulum:readDefaultConfigFile', (event) => {
    assertIpcSender(event, 'reticulum:readDefaultConfigFile');
    return readFirstExistingConfig();
  });

  ipcMain.handle('reticulum:detectSystemInstance', async (event) => {
    assertIpcSender(event, 'reticulum:detectSystemInstance');
    return detectSystemReticulum();
  });

  ipcMain.handle('reticulum:showConfigImportDialog', async (event) => {
    assertIpcSender(event, 'reticulum:showConfigImportDialog');
    try {
      return await showReticulumConfigImportDialog();
    } catch (err) {
      console.error(
        'mcL0178 [ReticulumIPC] showConfigImportDialog failed:',
        sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
      );
      throw err;
    }
  });

  ipcMain.handle('reticulum:showIdentityImportDialog', async (event) => {
    assertIpcSender(event, 'reticulum:showIdentityImportDialog');
    try {
      return await showReticulumIdentityImportDialog();
    } catch (err) {
      console.error(
        'mcL0179 [ReticulumIPC] showIdentityImportDialog failed:',
        sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
      );
      throw err;
    }
  });

  ipcMain.handle('reticulum:showIdentityBackupImportDialog', async (event) => {
    assertIpcSender(event, 'reticulum:showIdentityBackupImportDialog');
    try {
      return await showReticulumIdentityBackupImportDialog();
    } catch (err) {
      console.error(
        'mcL0180 [ReticulumIPC] showIdentityBackupImportDialog failed:',
        sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
      );
      throw err;
    }
  });

  ipcMain.handle(
    'reticulum:saveIdentityExportDialog',
    async (event, opts: { defaultPath: string; contentBase64: string }) => {
      assertIpcSender(event, 'reticulum:saveIdentityExportDialog');
      try {
        return await saveReticulumIdentityExportDialog(opts);
      } catch (err) {
        console.error(
          'mcL0181 [ReticulumIPC] saveIdentityExportDialog failed:',
          sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
        );
        throw err;
      }
    },
  );

  ipcMain.handle(
    'reticulum:saveBlocklistDialog',
    async (event, hashes: unknown): Promise<BlocklistExportResult> => {
      assertIpcSender(event, 'reticulum:saveBlocklistDialog');
      reticulumBlocklistFileIpcRateLimit.checkOrThrow();
      if (!Array.isArray(hashes)) {
        return { path: null, error: 'invalid_opts' };
      }
      try {
        return await saveBlocklistToFile(hashes.filter((h): h is string => typeof h === 'string'));
      } catch (err) {
        console.error(
          'mcL0182 [ReticulumIPC] saveBlocklistDialog failed:',
          sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
        );
        throw err;
      }
    },
  );

  ipcMain.handle(
    'reticulum:openBlocklistDialog',
    async (event): Promise<BlocklistImportFileResult> => {
      assertIpcSender(event, 'reticulum:openBlocklistDialog');
      reticulumBlocklistFileIpcRateLimit.checkOrThrow();
      try {
        return await readBlocklistFromFile();
      } catch (err) {
        console.error(
          'mcL0183 [ReticulumIPC] openBlocklistDialog failed:',
          sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
        );
        throw err;
      }
    },
  );

  ipcMain.handle('reticulum:showNomadContentSourceDialog', async (event) => {
    assertIpcSender(event, 'reticulum:showNomadContentSourceDialog');
    try {
      return await showNomadContentSourceDialog();
    } catch (err) {
      console.error(
        'mcL0184 [ReticulumIPC] showNomadContentSourceDialog failed:',
        sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
      );
      throw err;
    }
  });

  /**
   * Apply Nomad content source. Path must be a non-empty string matching the last
   * native folder picker result so a compromised renderer cannot expose arbitrary
   * directories.
   */
  ipcMain.handle('reticulum:setNomadContentSource', async (event, pathArg: unknown) => {
    assertIpcSender(event, 'reticulum:setNomadContentSource');
    if (typeof pathArg !== 'string') {
      throw new TypeError('Nomad content source path must be a string');
    }
    const pathVal = pathArg.trim();
    if (!pathVal) {
      return { ok: false, error: 'content_source_required' };
    }
    if (!isAllowedNomadContentSourcePath(pathVal)) {
      console.warn(
        'mcL0185 [ReticulumIPC] setNomadContentSource rejected path not from folder picker:',
        sanitizeLogMessage(pathVal),
      );
      return { ok: false, error: 'content_source_not_from_picker' };
    }
    try {
      const m = ensureManager();
      return await m.proxyPutWithPathCapability(
        'nomad_content_source',
        NOMAD_CONTENT_SOURCE_API_PATH,
        { path: pathVal },
      );
    } catch (err) {
      // The sidecar rejects an unusable picker path while minting the path
      // capability, before the content-source handler runs. Return the stable
      // code so My Pages can explain the folder instead of surfacing raw IPC text.
      const message = err instanceof Error ? err.message : String(err);
      if (isNomadContentSourceErrorCode(message)) {
        console.warn(
          'mcL1555 [ReticulumIPC] setNomadContentSource rejected the picked folder:',
          sanitizeLogMessage(message),
        );
        return { ok: false, error: message };
      }
      logReticulumProxyFailure('setNomadContentSource', err, NOMAD_CONTENT_SOURCE_API_PATH);
      throw err;
    }
  });

  ipcMain.handle('reticulum:validateConfig', async (event) => {
    assertIpcSender(event, 'reticulum:validateConfig');
    try {
      return await validateReticulumUserConfig();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error('mcL0186 [ReticulumIPC] validateConfig failed:', sanitizeLogMessage(message));
      return { ok: false, issues: [], error: sanitizeLogMessage(message) };
    }
  });

  // ─── rncp file dialogs (Nomad-style picker allowlist) ───────────────────

  ipcMain.handle('reticulum:showRncpOpenFileDialog', async (event) => {
    assertIpcSender(event, 'reticulum:showRncpOpenFileDialog');
    try {
      return await showRncpOpenFileDialog();
    } catch (err) {
      console.error(
        'mcL0187 [ReticulumIPC] showRncpOpenFileDialog failed:',
        sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
      );
      throw err;
    }
  });

  ipcMain.handle('reticulum:showRncpSaveDirectoryDialog', async (event) => {
    assertIpcSender(event, 'reticulum:showRncpSaveDirectoryDialog');
    try {
      return await showRncpSaveDirectoryDialog();
    } catch (err) {
      console.error(
        'mcL0188 [ReticulumIPC] showRncpSaveDirectoryDialog failed:',
        sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
      );
      throw err;
    }
  });

  // ─── rngit (Git over Reticulum) pickers + path-gated IPC ───────────────

  const rngitApiError = (err: unknown, tag: string, route: string) => {
    logReticulumProxyFailure(tag, err, route);
    return settleReticulumProxyFailure(tag, err, route);
  };

  const findTrustedRngitSidecarPath = async (candidate: string): Promise<string | null> => {
    try {
      const manager = ensureManager();
      const [reposRaw, hostStatusRaw] = await Promise.all([
        manager.proxyGet('/api/v1/rngit/repos'),
        manager.proxyGet('/api/v1/rngit/host/status'),
      ]);
      const repos = reposRaw as { local?: { path?: unknown }[] } | null;
      if (
        Array.isArray(repos?.local) &&
        repos.local.some((repo) => typeof repo.path === 'string' && repo.path === candidate)
      ) {
        return candidate;
      }
      const hostStatus = hostStatusRaw as { serving?: { content_source?: unknown } } | null;
      if (hostStatus?.serving?.content_source === candidate) {
        return candidate;
      }
      return null;
    } catch (err) {
      console.debug(
        '[ReticulumIPC] rngit trusted path lookup failed:',
        sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
      );
      return null;
    }
  };

  ipcMain.handle('reticulum:rngitChooseCloneParent', async (event) => {
    assertIpcSender(event, 'reticulum:rngitChooseCloneParent');
    try {
      return await showRngitCloneParentDialog();
    } catch (err) {
      console.warn(
        'mcL1647 [ReticulumIPC] rngitChooseCloneParent failed:',
        sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
      );
      throw err;
    }
  });

  ipcMain.handle('reticulum:rngitClone', async (event, opts: unknown) => {
    assertIpcSender(event, 'reticulum:rngitClone');
    reticulumProxyIpcRateLimit.checkOrThrow();
    if (!opts || typeof opts !== 'object') {
      throw new TypeError('rngitClone: opts must be an object');
    }
    const o = opts as Record<string, unknown>;
    const url = typeof o.url === 'string' ? o.url.trim() : '';
    const parentDir = typeof o.parent_dir === 'string' ? o.parent_dir.trim() : '';
    const name = typeof o.name === 'string' ? o.name.trim() : '';
    if (!url) return { ok: false, error: 'invalid_url' };
    const allowedParent = resolveAllowedRngitCloneParent(parentDir);
    if (!allowedParent) {
      console.warn(
        'mcL1648 [ReticulumIPC] rngitClone rejected parent_dir not from picker:',
        sanitizeLogMessage(parentDir),
      );
      return { ok: false, error: 'parent_dir_not_from_picker' };
    }
    try {
      const m = ensureManager();
      return await m.proxyPostWithPathCapability('rngit_clone', '/api/v1/rngit/jobs', {
        kind: 'clone',
        url,
        parent_dir: allowedParent,
        name,
      });
    } catch (err) {
      // catch-no-log-ok rngitApiError logs via logReticulumProxyFailure
      return rngitApiError(err, 'rngitClone', '/api/v1/rngit/jobs');
    }
  });

  ipcMain.handle('reticulum:rngitJob', async (event, opts: unknown) => {
    assertIpcSender(event, 'reticulum:rngitJob');
    reticulumProxyIpcRateLimit.checkOrThrow();
    if (!opts || typeof opts !== 'object') {
      throw new TypeError('rngitJob: opts must be an object');
    }
    const o = opts as Record<string, unknown>;
    const kind = typeof o.kind === 'string' ? o.kind : '';
    if (!['update', 'push_all'].includes(kind)) {
      return { ok: false, error: 'invalid_job_kind' };
    }
    try {
      const m = ensureManager();
      return await m.proxyPost('/api/v1/rngit/jobs', o, DEDICATED_PROXY);
    } catch (err) {
      // catch-no-log-ok rngitApiError logs via logReticulumProxyFailure
      return rngitApiError(err, 'rngitJob', '/api/v1/rngit/jobs');
    }
  });

  ipcMain.handle('reticulum:rngitChooseDownloadDir', async (event) => {
    assertIpcSender(event, 'reticulum:rngitChooseDownloadDir');
    try {
      return await showRngitSaveDirectoryDialog();
    } catch (err) {
      console.warn(
        'mcL1649 [ReticulumIPC] rngitChooseDownloadDir failed:',
        sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
      );
      throw err;
    }
  });

  ipcMain.handle('reticulum:rngitDownloadRelease', async (event, opts: unknown) => {
    assertIpcSender(event, 'reticulum:rngitDownloadRelease');
    reticulumProxyIpcRateLimit.checkOrThrow();
    if (!opts || typeof opts !== 'object') {
      throw new TypeError('rngitDownloadRelease: opts must be an object');
    }
    const o = opts as Record<string, unknown>;
    const url = typeof o.url === 'string' ? o.url.trim() : '';
    const tag = typeof o.tag === 'string' ? o.tag.trim() : '';
    const artifact = typeof o.artifact === 'string' ? o.artifact.trim() : '';
    const destDir = typeof o.dest_dir === 'string' ? o.dest_dir.trim() : '';
    const expectedSigner =
      typeof o.expected_signer === 'string' ? o.expected_signer.trim() : undefined;
    if (!url || !tag || !artifact) return { ok: false, error: 'invalid_release_request' };
    const allowedDest = resolveAllowedRngitDownloadDir(destDir);
    if (!allowedDest) {
      console.warn(
        'mcL1650 [ReticulumIPC] rngitDownloadRelease rejected dest_dir not from picker:',
        sanitizeLogMessage(destDir),
      );
      return { ok: false, error: 'dest_dir_not_from_picker' };
    }
    try {
      const m = ensureManager();
      return await m.proxyPostWithPathCapability('rngit_release_download', '/api/v1/rngit/jobs', {
        kind: 'release_download',
        url,
        tag,
        artifact,
        dest_dir: allowedDest,
        expected_signer: expectedSigner,
      });
    } catch (err) {
      // catch-no-log-ok rngitApiError logs via logReticulumProxyFailure
      return rngitApiError(err, 'rngitDownloadRelease', '/api/v1/rngit/jobs');
    }
  });

  ipcMain.handle('reticulum:rngitChooseHostContentSource', async (event) => {
    assertIpcSender(event, 'reticulum:rngitChooseHostContentSource');
    try {
      return await showRngitHostContentSourceDialog();
    } catch (err) {
      console.warn(
        'mcL1651 [ReticulumIPC] rngitChooseHostContentSource failed:',
        sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
      );
      throw err;
    }
  });

  ipcMain.handle('reticulum:rngitSetHostContentSource', async (event, pathArg: unknown) => {
    assertIpcSender(event, 'reticulum:rngitSetHostContentSource');
    if (typeof pathArg !== 'string' || !pathArg.trim()) {
      return { ok: false, error: 'content_source_required' };
    }
    const allowedSource = resolveAllowedRngitHostContentSource(pathArg);
    if (!allowedSource) {
      console.warn(
        'mcL1652 [ReticulumIPC] rngitSetHostContentSource rejected path not from picker:',
        sanitizeLogMessage(pathArg),
      );
      return { ok: false, error: 'content_source_not_from_picker' };
    }
    try {
      const m = ensureManager();
      return await m.proxyPutWithPathCapability(
        'rngit_host_content_source',
        '/api/v1/rngit/host/content-source',
        { path: allowedSource },
      );
    } catch (err) {
      // catch-no-log-ok rngitApiError logs via logReticulumProxyFailure
      return rngitApiError(err, 'rngitSetHostContentSource', '/api/v1/rngit/host/content-source');
    }
  });

  ipcMain.handle('reticulum:rngitRevealPath', async (event, pathArg: unknown) => {
    assertIpcSender(event, 'reticulum:rngitRevealPath');
    if (typeof pathArg !== 'string' || !pathArg.trim()) {
      return { ok: false, error: 'path_required' };
    }
    let allowedPath = resolveAllowedRngitRevealPath(pathArg);
    if (!allowedPath) {
      allowedPath = await findTrustedRngitSidecarPath(pathArg);
    }
    if (!allowedPath) {
      console.warn(
        'mcL1653 [ReticulumIPC] rngitRevealPath rejected path not under a picked folder or sidecar state:',
        sanitizeLogMessage(pathArg),
      );
      return { ok: false, error: 'path_not_from_picker' };
    }
    shell.showItemInFolder(allowedPath);
    return { ok: true };
  });

  ipcMain.handle('reticulum:revealInFolder', (event, pathArg: unknown) => {
    assertIpcSender(event, 'reticulum:revealInFolder');
    if (typeof pathArg !== 'string' || !pathArg.trim()) {
      return { ok: false, error: 'path_required' };
    }
    if (!isAllowedRncpRevealPath(pathArg)) {
      console.warn(
        'mcL0189 [ReticulumIPC] revealInFolder rejected path not from picker:',
        sanitizeLogMessage(pathArg),
      );
      return { ok: false, error: 'path_not_from_picker' };
    }
    shell.showItemInFolder(pathArg);
    return { ok: true };
  });

  /**
   * Picker-gated rncp send: `path` must exactly match the last
   * {@link showRncpOpenFileDialog} result so a compromised renderer cannot
   * exfiltrate arbitrary local files via rncp.
   */
  ipcMain.handle('reticulum:rncpSend', async (event, opts: unknown) => {
    assertIpcSender(event, 'reticulum:rncpSend');
    reticulumProxyIpcRateLimit.checkOrThrow();
    if (!opts || typeof opts !== 'object') {
      throw new TypeError('rncpSend: opts must be an object');
    }
    const o = opts as Record<string, unknown>;
    const destinationHash = canonicalizeReticulumDestinationHash(
      typeof o.destination_hash === 'string' ? o.destination_hash : '',
    );
    const filePath = typeof o.path === 'string' ? o.path : '';
    if (!destinationHash) {
      return { ok: false, error: 'invalid_destination_hash' };
    }
    if (!isAllowedRncpSendFilePath(filePath)) {
      console.warn(
        'mcL0190 [ReticulumIPC] rncpSend rejected path not from picker:',
        sanitizeLogMessage(filePath),
      );
      return { ok: false, error: 'path_not_from_picker' };
    }
    try {
      const m = ensureManager();
      return await m.proxyPostWithPathCapability('rncp_send', '/api/v1/rncp/send', {
        destination_hash: destinationHash,
        path: filePath,
      });
    } catch (err) {
      logReticulumProxyFailure('rncpSend', err, '/api/v1/rncp/send');
      throw err;
    }
  });

  /**
   * Picker-gated rncp fetch: when `save_path` is provided, it must fall
   * under the last {@link showRncpSaveDirectoryDialog} result so a
   * compromised renderer cannot direct the sidecar to write an arbitrary
   * local path. Omitting `save_path` lets the sidecar pick its own default.
   */
  ipcMain.handle('reticulum:rncpFetch', async (event, opts: unknown) => {
    assertIpcSender(event, 'reticulum:rncpFetch');
    reticulumProxyIpcRateLimit.checkOrThrow();
    if (!opts || typeof opts !== 'object') {
      throw new TypeError('rncpFetch: opts must be an object');
    }
    const o = opts as Record<string, unknown>;
    const destinationHash = canonicalizeReticulumDestinationHash(
      typeof o.destination_hash === 'string' ? o.destination_hash : '',
    );
    const remotePath = typeof o.remote_path === 'string' ? o.remote_path : '';
    const savePath =
      typeof o.save_path === 'string' && o.save_path.trim() ? o.save_path : undefined;
    if (!destinationHash) {
      return { ok: false, error: 'invalid_destination_hash' };
    }
    if (remotePath.length === 0 || remotePath.length > 1024 || remotePath.includes('\0')) {
      return { ok: false, error: 'invalid_remote_path' };
    }
    if (savePath != null && !isAllowedRncpSaveDirectoryPath(savePath)) {
      console.warn(
        'mcL0191 [ReticulumIPC] rncpFetch rejected save_path not from picker:',
        sanitizeLogMessage(savePath),
      );
      return { ok: false, error: 'save_path_not_from_picker' };
    }
    try {
      const m = ensureManager();
      const body = {
        destination_hash: destinationHash,
        remote_path: remotePath,
        save_path: savePath,
      };
      return savePath == null
        ? await m.proxyPost('/api/v1/rncp/fetch', body, DEDICATED_PROXY)
        : await m.proxyPostWithPathCapability('rncp_fetch', '/api/v1/rncp/fetch', body);
    } catch (err) {
      logReticulumProxyFailure('rncpFetch', err, '/api/v1/rncp/fetch');
      throw err;
    }
  });

  /**
   * Picker-gated rncp listener config: when enabling, `save_dir` is required and
   * must fall under the last {@link showRncpSaveDirectoryDialog} result.
   * `fetch_jail` is required whenever `allow_fetch` is true (remote peers may
   * otherwise read arbitrary absolute paths) and is gated the same way.
   */
  ipcMain.handle('reticulum:setRncpListener', async (event, opts: unknown) => {
    assertIpcSender(event, 'reticulum:setRncpListener');
    reticulumProxyIpcRateLimit.checkOrThrow();
    if (!opts || typeof opts !== 'object') {
      throw new TypeError('setRncpListener: opts must be an object');
    }
    const o = opts as Record<string, unknown>;
    const enabled = o.enabled === true;
    const allowFetch = o.allow_fetch === true;
    const saveDir = typeof o.save_dir === 'string' && o.save_dir.trim() ? o.save_dir : undefined;
    const fetchJail =
      typeof o.fetch_jail === 'string' && o.fetch_jail.trim() ? o.fetch_jail : undefined;
    const dirError = validateRncpListenerDirs({ enabled, allowFetch, saveDir, fetchJail });
    if (dirError) return { ok: false, error: dirError };
    const allowed = Array.isArray(o.allowed)
      ? o.allowed.filter((v): v is string => typeof v === 'string')
      : [];
    const blocked = Array.isArray(o.blocked)
      ? o.blocked.filter((v): v is string => typeof v === 'string')
      : [];
    try {
      const m = ensureManager();
      const body = {
        enabled,
        save_dir: saveDir,
        allow_fetch: allowFetch,
        fetch_jail: fetchJail,
        overwrite: o.overwrite === true,
        allowed,
        blocked,
      };
      return enabled
        ? await m.proxyPostWithPathCapability('rncp_listener', '/api/v1/rncp/listener', body)
        : await m.proxyPost('/api/v1/rncp/listener', body, DEDICATED_PROXY);
    } catch (err) {
      logReticulumProxyFailure('setRncpListener', err, '/api/v1/rncp/listener');
      throw err;
    }
  });
}

export function wireReticulumSidecarBridge(
  manager: ReticulumSidecarManager,
  getMainWindow: () => BrowserWindow | null,
): void {
  manager.on('event', (evt) => {
    const win = getMainWindow();
    if (!win || win.isDestroyed()) return;
    win.webContents.send('reticulum:event', evt);
  });
  manager.on('voiceAudio', (evt) => {
    const win = getMainWindow();
    if (!win || win.isDestroyed()) return;
    win.webContents.send('reticulum:voiceAudio', evt);
  });
  manager.on('status', (status) => {
    const win = getMainWindow();
    if (!win || win.isDestroyed()) return;
    win.webContents.send('reticulum:status', status);
  });
}
