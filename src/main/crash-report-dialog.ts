/**
 * crash-report-dialog.ts
 *
 * On an unhandled exception/rejection or renderer crash, offers to save a
 * public-safe redacted crash bundle zip (logs + structured diagnostics) and
 * open a pre-filled GitHub issue without any backend, telemetry, or tokens.
 *
 * Consent model (opt-in, nothing is sent automatically):
 *   1. Crash notice  — "An unexpected error occurred." with Report on GitHub /
 *      Save Crash Logs… / Dismiss.
 *   2. Consent step  — before anything leaves the app (or before a GitHub-bound
 *      bundle is generated), an explicit dialog lists exactly what the pre-filled
 *      issue and local crash zip will contain (crash source, OS + arch + build,
 *      runtime/memory summary, redacted error/stack/recent log excerpt, and
 *      redacted application logs). The user chooses Always allow (persisted),
 *      Allow once, or Cancel.
 *   3. Local bundle + browser — after consent, saves a public-safe zip under
 *      `<userData>/crash-reports/`, reveals it in the OS file manager for
 *      one-step drag-and-drop, and opens the pre-filled GitHub "new issue" page.
 *      The user still reviews, attaches the zip, and submits themselves.
 *
 * Sync API note: the process-level `uncaughtException` / `unhandledRejection`
 * handlers are synchronous and may exit right after, so this uses
 * `dialog.showMessageBoxSync`. That call returns only a button index — the
 * checkbox state from `checkboxLabel` is not available synchronously — so the
 * "remember my choice" preference is captured as an explicit button instead of a
 * checkbox.
 */
import os from 'node:os';

import { app, dialog, shell } from 'electron';

import { getBuildInfo } from '../shared/buildInfo';
import { redactSensitiveForReport } from './crash-report-redaction';
import type {
  CrashContext,
  CrashDiagnosticsProvider,
  CrashReportBundleResult,
  CrashRuntimeSnapshot,
} from './crash-report-types';
import { getDatabase } from './database';
import { loadCrashReportBundle } from './loadCrashReportBundle';
import {
  getConnectionDebugCaptureStatus,
  getLogPath,
  getRecentLines,
  getUnflushedLogLines,
  isVerboseLoggingEnabled,
  sanitizeLogMessage,
} from './log-service';
import { resolveOsReleaseObservation } from './osReleaseTag';

export type {
  CrashContext,
  CrashDiagnosticsProvider,
  CrashMainLivenessSnapshot,
  CrashReportBundleResult,
} from './crash-report-types';
export { redactSensitiveForReport };

/** Max error message chars shown in the crash notice dialog detail. */
const MAX_DETAIL_MESSAGE_LENGTH = 500;

/**
 * `app_settings` key persisting a granted "always report" consent.
 * Stored only when the user explicitly chooses "Always allow".
 *
 * Versioned (`granted-v2`) so users who previously consented under the old
 * "No logs are included" notice are transparently prompted once before redacted
 * logs are included in crash reports.
 */
export const CRASH_REPORT_CONSENT_SETTING_KEY = 'crashReportConsent';
export const CRASH_REPORT_CONSENT_GRANTED_VALUE = 'granted-v2';

/** Outcome of the consent step. */
type ConsentDecision = 'once' | 'always' | 'cancel';

let diagnosticsProvider: CrashDiagnosticsProvider | null = null;

/** Register optional main-process diagnostic callbacks (liveness, durable memory samples). */
export function setCrashReportDiagnosticsProvider(provider: CrashDiagnosticsProvider | null): void {
  diagnosticsProvider = provider;
}

function getAppVersion(): string {
  try {
    return app.getVersion();
  } catch (e: unknown) {
    console.debug(
      '[main/crash-report-dialog] getAppVersion:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
    return 'unknown';
  }
}

function isAppPackaged(): boolean {
  try {
    return app.isPackaged;
  } catch (e: unknown) {
    console.debug(
      '[main/crash-report-dialog] isAppPackaged:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
    return false;
  }
}

function safeGetAppPath(name: 'userData' | 'crashDumps'): string | null {
  try {
    const p = app.getPath(name);
    return typeof p === 'string' && p.length > 0 ? p : null;
  } catch (e: unknown) {
    console.debug(
      '[main/crash-report-dialog] getPath:',
      sanitizeLogMessage(name),
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
    return null;
  }
}

function safeGetLogPath(): string {
  try {
    return getLogPath();
  } catch (e: unknown) {
    console.debug(
      '[main/crash-report-dialog] getLogPath:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
    return '';
  }
}

function getPlatformLabel(): string {
  const labels: Record<string, string> = {
    darwin: 'macOS',
    linux: 'Linux',
    win32: 'Windows',
  };
  return labels[process.platform] ?? process.platform;
}

function errorMessageOf(ctx: CrashContext): string {
  return ctx.error instanceof Error ? ctx.error.message : ctx.error;
}

function collectRuntimeSnapshot(): CrashRuntimeSnapshot {
  let mainLiveness = null;
  try {
    mainLiveness = diagnosticsProvider?.getMainLiveness?.() ?? null;
  } catch (e: unknown) {
    console.debug(
      '[main/crash-report-dialog] getMainLiveness:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
  }

  let rendererMemoryDurable = null;
  try {
    rendererMemoryDurable = diagnosticsProvider?.getRendererMemoryDurable?.() ?? null;
  } catch (e: unknown) {
    console.debug(
      '[main/crash-report-dialog] getRendererMemoryDurable:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
  }

  const mem = process.memoryUsage();
  const flatpakId =
    typeof process.env.FLATPAK_ID === 'string' && process.env.FLATPAK_ID.length > 0
      ? process.env.FLATPAK_ID
      : null;

  let cpuCount = 0;
  try {
    cpuCount = os.cpus().length;
  } catch (e: unknown) {
    console.debug(
      '[main/crash-report-dialog] os.cpus:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
  }

  return {
    appVersion: getAppVersion(),
    buildInfo: getBuildInfo(),
    packaged: isAppPackaged(),
    platform: process.platform,
    arch: process.arch,
    osObservation: resolveOsReleaseObservation(),
    flatpakId,
    versions: {
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
      v8: process.versions.v8,
    },
    uptimeSec: Math.floor(process.uptime()),
    processMemory: {
      rss: mem.rss,
      heapTotal: mem.heapTotal,
      heapUsed: mem.heapUsed,
      external: mem.external,
      arrayBuffers: mem.arrayBuffers,
    },
    systemMemory: {
      totalBytes: os.totalmem(),
      freeBytes: os.freemem(),
    },
    cpuCount,
    mainLiveness,
    rendererMemoryDurable,
  };
}

/**
 * Read a previously granted "always report" consent from `app_settings`.
 * Returns false (and never throws) if the DB is unavailable, or if only a
 * prior consent version without log inclusion (`granted`) is stored.
 */
export function hasStoredCrashReportConsent(): boolean {
  try {
    const row = getDatabase()
      .prepareOnce('SELECT value FROM app_settings WHERE key = ?')
      .get(CRASH_REPORT_CONSENT_SETTING_KEY) as { value: string } | undefined;
    return row?.value === CRASH_REPORT_CONSENT_GRANTED_VALUE;
  } catch (e: unknown) {
    console.debug(
      '[main/crash-report-dialog] hasStoredCrashReportConsent:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
    return false;
  }
}

/** Persist a granted "always report" consent. Best-effort; never throws. */
function storeCrashReportConsent(): void {
  try {
    getDatabase()
      .prepareOnce('INSERT OR REPLACE INTO app_settings(key, value) VALUES (?, ?)')
      .run(CRASH_REPORT_CONSENT_SETTING_KEY, CRASH_REPORT_CONSENT_GRANTED_VALUE);
  } catch (e: unknown) {
    console.debug(
      '[main/crash-report-dialog] storeCrashReportConsent:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
  }
}

/** Human-readable list of exactly what the report and zip will include (for the consent dialog). */
export function describeReportContents(ctx: CrashContext): string {
  const platform = getPlatformLabel();
  const packaged = isAppPackaged() ? 'yes' : 'no (dev)';
  const osTag = resolveOsReleaseObservation().tag;
  const buildChannel = getBuildInfo().buildChannel;
  return [
    'Reporting opens your web browser on a new GitHub issue and saves a local',
    'public-safe crash bundle zip (opened in your file manager for drag-and-drop):',
    '',
    `• Crash source: ${sanitizeLogMessage(ctx.source)}`,
    `• Operating system: ${platform} ${osTag} (${process.arch})`,
    `• App version: ${getAppVersion()} (${buildChannel}, packaged: ${packaged})`,
    '• Runtime & memory summary (Electron/Node versions, uptime, memory, liveness)',
    '• Redacted error message, stack trace, and recent log excerpt',
    '• Local crash bundle zip with redacted logs (mesh-client.log, mesh-client.log.1)',
    '  and structured crash diagnostics',
    '',
    'No database (mesh-client.db), saved passwords, mnemonics, MECP audit logs,',
    'or raw memory minidumps are included. Home-directory paths, embedded URL',
    'credentials, long identity/key hashes, MeshCore/MeshCom CLI secrets, and',
    'obvious secrets are redacted. Nothing is sent automatically — you review,',
    'attach the zip, and submit the issue yourself.',
  ].join('\n');
}

function buildFallbackCrashReportUrl(ctx: CrashContext): string {
  const cleaned = redactSensitiveForReport(sanitizeLogMessage(errorMessageOf(ctx)))
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  const params = new URLSearchParams({
    template: 'crash_report.md',
    title: `[Crash] ${cleaned || sanitizeLogMessage(ctx.source).slice(0, 80)}`,
    body: `**Crash source:** \`${sanitizeLogMessage(ctx.source)}\`\n\n**Error message:**\n\`\`\`\n${cleaned}\n\`\`\``,
  });
  return `https://github.com/Colorado-Mesh/mesh-client/issues/new?${params.toString()}`;
}

/**
 * Save a public-safe redacted crash bundle zip under `<userData>/crash-reports/`.
 * Best-effort; returns null on failure and never throws.
 */
export function saveCrashReportBundle(
  ctx: CrashContext,
  runtimeSnapshot?: CrashRuntimeSnapshot,
): CrashReportBundleResult | null {
  const userDataDir = safeGetAppPath('userData');
  if (!userDataDir) {
    return null;
  }
  try {
    const bundleApi = loadCrashReportBundle();
    return bundleApi.createCrashReportBundleSync({
      ctx,
      runtime: runtimeSnapshot ?? collectRuntimeSnapshot(),
      userDataDir,
      logPath: safeGetLogPath(),
      crashDumpsDir: safeGetAppPath('crashDumps'),
      unflushedLogLines: getUnflushedLogLines(),
      recentLogEntries: getRecentLines(),
      verboseLogging: isVerboseLoggingEnabled(),
      connectionDebugCapture: getConnectionDebugCaptureStatus(),
    });
  } catch (e: unknown) {
    console.debug(
      '[main/crash-report-dialog] saveCrashReportBundle:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
    return null;
  }
}

/**
 * Build a GitHub new-issue URL pre-filled with crash context and recent redacted logs.
 * Falls back gracefully to stay under the Windows-safe 2000-char URL cap.
 */
export function buildCrashReportUrl(
  ctx: CrashContext,
  options?: {
    bundleFileName?: string | null;
    recentLogLines?: readonly string[];
    runtimeSnapshot?: CrashRuntimeSnapshot;
  },
): string {
  try {
    const bundleApi = loadCrashReportBundle();
    const runtime = options?.runtimeSnapshot ?? collectRuntimeSnapshot();
    const recentLogLines =
      options?.recentLogLines ??
      bundleApi.extractRecentLogLinesFromMemory(
        getUnflushedLogLines(),
        getRecentLines(),
        safeGetLogPath(),
      );
    return bundleApi.buildCrashReportUrlFromPrepared({
      ctx,
      runtime,
      recentLogLines,
      bundleFileName: options?.bundleFileName ?? null,
    });
  } catch (e: unknown) {
    console.debug(
      '[main/crash-report-dialog] buildCrashReportUrl:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
    return buildFallbackCrashReportUrl(ctx);
  }
}

function revealCrashBundle(zipPath: string): void {
  try {
    shell.showItemInFolder(zipPath);
  } catch (e: unknown) {
    console.debug(
      '[main/crash-report-dialog] showItemInFolder:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
  }
}

/**
 * Cooldown tracking — don't show the crash report dialog more than once per 60s.
 * Mirrors the previous inline `lastUnhandledRejectionDialogAt` throttle.
 */
let lastCrashDialogAt = 0;
const CRASH_DIALOG_COOLDOWN_MS = 60_000;

/** Reset the cooldown. Test-only helper. */
export function resetCrashReportCooldownForTests(): void {
  lastCrashDialogAt = 0;
}

/**
 * Consent step: shows exactly what will be included and asks for permission.
 * Returns the user's decision. Any dialog failure is treated as 'cancel'.
 */
function requestReportConsent(ctx: CrashContext): ConsentDecision {
  try {
    const response = dialog.showMessageBoxSync({
      type: 'question',
      title: 'Mesh-Client — Send a crash report?',
      message: 'Report this crash on GitHub?',
      detail: describeReportContents(ctx),
      buttons: ['Always allow', 'Allow once', 'Cancel'],
      defaultId: 1,
      cancelId: 2,
      noLink: true,
    });
    if (response === 0) return 'always';
    if (response === 1) return 'once';
    return 'cancel';
  } catch (e: unknown) {
    console.debug(
      '[main/crash-report-dialog] requestReportConsent:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
    return 'cancel';
  }
}

/**
 * Show the crash dialog and, with consent, save a public-safe redacted crash
 * bundle zip, reveal it in the file manager, and open a pre-filled GitHub issue.
 *
 * Flow:
 *  - 60s cooldown suppresses repeats from tight error loops.
 *  - Crash notice offers Report on GitHub / Save Crash Logs… / Dismiss.
 *  - "Save Crash Logs…" writes and reveals the local redacted crash bundle zip
 *    without opening GitHub.
 *  - "Report on GitHub" gates on explicit consent (unless `granted-v2` was stored),
 *    then saves + reveals the crash bundle zip and opens the pre-filled GitHub issue.
 *
 * Returns true if a GitHub report URL was opened.
 */
export function showCrashReportDialog(ctx: CrashContext): boolean {
  const now = Date.now();
  if (now - lastCrashDialogAt < CRASH_DIALOG_COOLDOWN_MS) {
    return false;
  }
  lastCrashDialogAt = now;

  const detail = [
    `Source: ${sanitizeLogMessage(ctx.source)}`,
    '',
    redactSensitiveForReport(sanitizeLogMessage(errorMessageOf(ctx))).slice(
      0,
      MAX_DETAIL_MESSAGE_LENGTH,
    ),
    '',
    'Report on GitHub opens a pre-filled issue and saves a redacted crash log bundle',
    '(opened in your file manager) so you can drag and drop it onto the issue.',
    'Save Crash Logs… saves the redacted bundle locally without opening GitHub.',
  ].join('\n');

  let choice: number;
  try {
    choice = dialog.showMessageBoxSync({
      type: 'error',
      title: 'Mesh-Client — Unexpected Error',
      message: 'An unexpected error occurred.',
      detail,
      buttons: ['Report on GitHub', 'Save Crash Logs…', 'Dismiss'],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
    });
  } catch (e: unknown) {
    console.debug(
      '[main/crash-report-dialog] showMessageBoxSync:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
    return false;
  }

  // Dismiss (or unexpected button index).
  if (choice !== 0 && choice !== 1) {
    return false;
  }

  // Local-only save ("Save Crash Logs…") — no browser / GitHub action.
  if (choice === 1) {
    const bundle = saveCrashReportBundle(ctx);
    if (bundle) {
      revealCrashBundle(bundle.zipPath);
    }
    return false;
  }

  // Consent gate: skip if the user previously chose "Always allow" for v2 (with logs).
  if (!hasStoredCrashReportConsent()) {
    const decision = requestReportConsent(ctx);
    if (decision === 'cancel') {
      return false;
    }
    if (decision === 'always') {
      storeCrashReportConsent();
    }
  }

  const runtimeSnapshot = collectRuntimeSnapshot();
  const bundle = saveCrashReportBundle(ctx, runtimeSnapshot);
  if (bundle) {
    revealCrashBundle(bundle.zipPath);
  }

  const url = buildCrashReportUrl(ctx, {
    bundleFileName: bundle?.fileName ?? null,
    recentLogLines: bundle?.recentLogLines,
    runtimeSnapshot,
  });
  void shell.openExternal(url).catch((e: unknown) => {
    console.debug(
      '[main/crash-report-dialog] openExternal:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
  });
  return true;
}
