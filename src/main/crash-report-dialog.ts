/**
 * crash-report-dialog.ts
 *
 * On an unhandled exception/rejection or renderer crash, offers to save a
 * public-safe redacted crash bundle zip (logs + structured diagnostics) and
 * open a pre-filled GitHub issue without any backend, telemetry, or tokens.
 *
 * Consent model (opt-in, nothing leaves the app before the user agrees):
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
 *      Loading that page sends its pre-filled text to GitHub. The zip stays local
 *      until the user attaches it, and only the user can submit the issue.
 *
 * Sync API note: the process-level `uncaughtException` / `unhandledRejection`
 * handlers are synchronous and may exit right after, so this uses
 * `dialog.showMessageBoxSync`. That call returns only a button index — the
 * checkbox state from `checkboxLabel` is not available synchronously — so the
 * "remember my choice" preference is captured as an explicit button instead of a
 * checkbox.
 */
import { app, dialog, shell } from 'electron';

import { getBuildInfo } from '../shared/buildInfo';
import { logCaughtDebug } from './caughtDebugLog';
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
  getFailedLogLines,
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

/** Read one value for the report. A failure is logged and never stops the crash flow. */
function attempt<T>(step: string, read: () => T, fallback: T): T {
  try {
    return read();
  } catch (e: unknown) {
    logCaughtDebug(`crash-report-dialog ${step}`, e);
    return fallback;
  }
}

function collectRuntimeSnapshot(): CrashRuntimeSnapshot {
  return loadCrashReportBundle().collectRuntimeSnapshot({
    appVersion: attempt('getVersion', () => app.getVersion(), 'unknown'),
    buildInfo: getBuildInfo(),
    packaged: attempt('isPackaged', () => app.isPackaged, false),
    osObservation: resolveOsReleaseObservation(),
    mainLiveness: attempt(
      'getMainLiveness',
      () => diagnosticsProvider?.getMainLiveness?.() ?? null,
      null,
    ),
    rendererMemoryDurable: attempt(
      'getRendererMemoryDurable',
      () => diagnosticsProvider?.getRendererMemoryDurable?.() ?? null,
      null,
    ),
  });
}

/**
 * Read a previously granted "always report" consent from `app_settings`.
 * Returns false (and never throws) if the DB is unavailable, or if only a
 * prior consent version without log inclusion (`granted`) is stored.
 */
export function hasStoredCrashReportConsent(): boolean {
  return attempt(
    'hasStoredCrashReportConsent',
    () =>
      getDatabase()
        .prepareOnce('SELECT value FROM app_settings WHERE key = ?')
        .get<{ value: string }>(CRASH_REPORT_CONSENT_SETTING_KEY)?.value ===
      CRASH_REPORT_CONSENT_GRANTED_VALUE,
    false,
  );
}

/** Persist a granted "always report" consent. Best-effort; never throws. */
function storeCrashReportConsent(): void {
  attempt(
    'storeCrashReportConsent',
    () => {
      getDatabase()
        .prepareOnce('INSERT OR REPLACE INTO app_settings(key, value) VALUES (?, ?)')
        .run(CRASH_REPORT_CONSENT_SETTING_KEY, CRASH_REPORT_CONSENT_GRANTED_VALUE);
    },
    undefined,
  );
}

/** Human-readable list of exactly what the report and zip will include (for the consent dialog). */
export function describeReportContents(ctx: CrashContext): string {
  return loadCrashReportBundle().describeReportContents(ctx, collectRuntimeSnapshot());
}

/** Last resort when the full URL cannot be built: no error text, because it may be unredacted. */
function buildFallbackCrashReportUrl(ctx: CrashContext): string {
  const source = sanitizeLogMessage(ctx.source).slice(0, 80);
  const params = new URLSearchParams({
    template: 'crash_report.md',
    title: `[Crash] ${source}`,
    body: `**Crash source:** \`${source}\``,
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
  return attempt(
    'saveCrashReportBundle',
    () =>
      loadCrashReportBundle().createCrashReportBundleSync({
        ctx,
        runtime: runtimeSnapshot ?? collectRuntimeSnapshot(),
        userDataDir: app.getPath('userData'),
        logPath: attempt('getLogPath', getLogPath, ''),
        crashDumpsDir: attempt('getPath crashDumps', () => app.getPath('crashDumps'), null),
        unflushedLogLines: getUnflushedLogLines(),
        failedLogLines: getFailedLogLines(),
        recentLogEntries: getRecentLines(),
        verboseLogging: isVerboseLoggingEnabled(),
        connectionDebugCapture: getConnectionDebugCaptureStatus(),
      }),
    null,
  );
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
  return attempt(
    'buildCrashReportUrl',
    () => {
      const bundleApi = loadCrashReportBundle();
      return bundleApi.buildCrashReportUrlFromPrepared({
        ctx,
        runtime: options?.runtimeSnapshot ?? collectRuntimeSnapshot(),
        recentLogLines:
          options?.recentLogLines ??
          bundleApi.extractRecentLogLinesFromMemory(
            getUnflushedLogLines(),
            getRecentLines(),
            attempt('getLogPath', getLogPath, ''),
            getFailedLogLines(),
          ),
        bundleFileName: options?.bundleFileName ?? null,
      });
    },
    buildFallbackCrashReportUrl(ctx),
  );
}

function revealCrashBundle(zipPath: string): void {
  attempt(
    'showItemInFolder',
    () => {
      shell.showItemInFolder(zipPath);
    },
    undefined,
  );
}

/** The user asked for a file, so say when there is none. */
function notifyCrashBundleNotSaved(): void {
  attempt(
    'showErrorBox',
    () => {
      dialog.showErrorBox(
        'Mesh-Client — Crash Logs Not Saved',
        'The crash log bundle could not be saved. The disk may be full, or the installation damaged. Use App → Support / Bug reports → Export for GitHub if the app still responds.',
      );
    },
    undefined,
  );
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
  const response = attempt(
    'requestReportConsent',
    () =>
      dialog.showMessageBoxSync({
        type: 'question',
        title: 'Mesh-Client — Send a crash report?',
        message: 'Report this crash on GitHub?',
        detail: describeReportContents(ctx),
        buttons: ['Always allow', 'Allow once', 'Cancel'],
        defaultId: 1,
        cancelId: 2,
        noLink: true,
      }),
    2,
  );
  if (response === 0) return 'always';
  if (response === 1) return 'once';
  return 'cancel';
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

  // Without the bundle module nothing can be redacted, so leave the error text out and offer no report.
  const redactedDetail = attempt(
    'describeCrashNotice',
    () =>
      loadCrashReportBundle().describeCrashNotice(
        ctx,
        attempt('getPath userData', () => app.getPath('userData'), null),
      ),
    null,
  );
  const choice = attempt(
    'showMessageBoxSync',
    () =>
      dialog.showMessageBoxSync({
        type: 'error',
        title: 'Mesh-Client — Unexpected Error',
        message: 'An unexpected error occurred.',
        detail: redactedDetail ?? `Source: ${sanitizeLogMessage(ctx.source)}`,
        buttons: ['Report on GitHub', 'Save Crash Logs…', 'Dismiss'],
        defaultId: 0,
        cancelId: 2,
        noLink: true,
      }),
    2,
  );

  // Dismiss (or unexpected button index).
  if (choice !== 0 && choice !== 1) {
    return false;
  }
  if (redactedDetail === null) {
    notifyCrashBundleNotSaved();
    return false;
  }

  // Local-only save ("Save Crash Logs…") — no browser / GitHub action.
  if (choice === 1) {
    const bundle = saveCrashReportBundle(ctx);
    if (bundle) {
      revealCrashBundle(bundle.zipPath);
    } else {
      notifyCrashBundleNotSaved();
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

  const runtimeSnapshot = attempt('collectRuntimeSnapshot', collectRuntimeSnapshot, undefined);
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
    logCaughtDebug('crash-report-dialog openExternal', e);
  });
  return true;
}
