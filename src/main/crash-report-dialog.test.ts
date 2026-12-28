/**
 * crash-report-dialog.test.ts
 *
 * Unit tests for the crash report URL builder, public-safe crash bundle creation,
 * versioned consent flow, local-only log save, and self-throttling dialog.
 */
// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { strFromU8, unzipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// In-memory app_settings store backing the mocked database.
const store = new Map<string, string>();
let mockUserDataDir = '';
let mockLogPath = '';
let mockUnflushedLines: string[] = [];

vi.mock('electron', () => ({
  app: {
    getVersion: () => '6.15.0',
    isPackaged: true,
    getPath: vi.fn((name: string) => {
      if (name === 'userData') return mockUserDataDir;
      if (name === 'crashDumps') return path.join(mockUserDataDir, 'crashDumps');
      return mockUserDataDir;
    }),
  },
  dialog: {
    showMessageBoxSync: vi.fn(() => 2),
    showErrorBox: vi.fn(),
  },
  shell: {
    openExternal: vi.fn(() => Promise.resolve()),
    showItemInFolder: vi.fn(),
  },
}));

vi.mock('./database', () => ({
  getDatabase: () => ({
    prepareOnce: (sql: string) => ({
      get: (key: string) => {
        if (sql.includes('SELECT value')) {
          const value = store.get(key);
          return value != null ? { value } : undefined;
        }
        return undefined;
      },
      run: (key: string, value: string) => {
        if (sql.includes('INSERT OR REPLACE')) {
          store.set(key, value);
        }
        return { changes: 1 };
      },
    }),
  }),
}));

vi.mock('./log-service', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    getLogPath: vi.fn(() => mockLogPath),
    getUnflushedLogLines: vi.fn(() => mockUnflushedLines),
    getRecentLines: vi.fn(() => []),
    isVerboseLoggingEnabled: vi.fn(() => false),
    getConnectionDebugCaptureStatus: vi.fn(() => ({
      active: false,
      startedAtMs: null,
      untilMs: null,
      linesCaptured: 0,
    })),
  };
});

import { app, dialog, shell } from 'electron';

import {
  buildCrashReportUrl,
  CRASH_REPORT_CONSENT_GRANTED_VALUE,
  CRASH_REPORT_CONSENT_SETTING_KEY,
  describeReportContents,
  hasStoredCrashReportConsent,
  resetCrashReportCooldownForTests,
  setCrashReportDiagnosticsProvider,
  showCrashReportDialog,
} from './crash-report-dialog';
import { redactSensitiveForReport } from './crash-report-redaction';
import * as bundleLoader from './loadCrashReportBundle';

const mockedShowMessageBoxSync = vi.mocked(dialog.showMessageBoxSync);
const mockedOpenExternal = vi.mocked(shell.openExternal);
const mockedShowItemInFolder = vi.mocked(shell.showItemInFolder);

/**
 * The crash flow shows up to two sequential dialogs (crash notice, then
 * consent). `queueDialogResponses` returns each queued button index in order.
 */
function queueDialogResponses(...responses: number[]): void {
  let i = 0;
  mockedShowMessageBoxSync.mockImplementation(() => responses[i++] ?? 2);
}

beforeEach(() => {
  mockUserDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-crash-dialog-test-'));
  mockLogPath = path.join(mockUserDataDir, 'mesh-client.log');
  mockUnflushedLines = [];
  fs.writeFileSync(
    mockLogPath,
    '2026-12-08T22:00:00.000Z [error] [main] mcL0044 sample log line at /Users/alex/file\n',
    'utf8',
  );
  setCrashReportDiagnosticsProvider({
    getMainLiveness: () => ({
      mainUptimeSec: 42,
      lastRendererHeartbeatAgeMs: 500,
      rendererUnresponsiveSeen: false,
    }),
  });
});

afterEach(() => {
  setCrashReportDiagnosticsProvider(null);
  if (mockUserDataDir) {
    fs.rmSync(mockUserDataDir, { recursive: true, force: true });
    mockUserDataDir = '';
  }
});

describe('buildCrashReportUrl', () => {
  it('builds a valid GitHub issue URL with error context and recent redacted logs', () => {
    const url = buildCrashReportUrl({
      source: 'uncaughtException',
      error: new Error('Cannot read properties of null'),
    });
    const params = new URL(url).searchParams;
    const body = params.get('body') ?? '';

    expect(url).toContain('https://github.com/Colorado-Mesh/mesh-client/issues/new');
    expect(params.get('template')).toBe('crash_report.md');
    expect(params.get('title')).toContain('[Crash]');
    expect(params.get('title')).toContain('Cannot read properties of null');
    expect(body).toContain('uncaughtException');
    expect(body).toContain('**Recent logs:**');
    expect(body).toContain('mcL0044 sample log line at /Users/<user>/file');
    expect(body).not.toContain('/Users/alex');
  });

  it('includes platform, version, and process runtime info in the body', () => {
    const url = buildCrashReportUrl({
      source: 'unhandledRejection',
      error: new Error('Network timeout'),
    });
    const body = new URL(url).searchParams.get('body') ?? '';

    expect(body).toContain('6.15.0');
    expect(body).toContain(process.arch);
    expect(body).toContain('hb 500ms');
  });

  it('handles string errors (not Error objects)', () => {
    const url = buildCrashReportUrl({
      source: 'uncaughtException',
      error: 'something broke',
    });
    const body = new URL(url).searchParams.get('body') ?? '';

    expect(body).toContain('something broke');
    expect(body).toContain('(no stack trace)');
  });

  it('truncates the URL to stay within the Windows-safe limit while keeping body content', () => {
    const longMessage = 'x'.repeat(10000);
    const url = buildCrashReportUrl({
      source: 'uncaughtException',
      error: new Error(longMessage),
    });
    const body = new URL(url).searchParams.get('body') ?? '';

    // Under Electron's 2081-char Windows cap for shell.openExternal.
    expect(url.length).toBeLessThanOrEqual(2000);
    expect(body).toContain('truncated');
    expect(body).toContain('Crash source');
    expect(body.length).toBeGreaterThan(100);
  });

  it('keeps a normal-sized report URL under the Windows-safe limit', () => {
    const url = buildCrashReportUrl({
      source: 'unhandledRejection',
      error: new Error('a typical error message'),
    });
    expect(url.length).toBeLessThanOrEqual(2000);
  });

  it('truncates the title to 80 chars (plus the [Crash] prefix)', () => {
    const longMessage = 'A'.repeat(200);
    const url = buildCrashReportUrl({
      source: 'uncaughtException',
      error: new Error(longMessage),
    });

    const title = new URL(url).searchParams.get('title') ?? '';
    expect(title.length).toBeLessThanOrEqual(88);
  });
});

describe('describeReportContents', () => {
  it('lists all included details, local crash bundle zip, and explicit privacy exclusions', () => {
    const detail = describeReportContents({
      source: 'uncaughtException',
      error: new Error('boom'),
    });

    expect(detail).toContain('Crash source: uncaughtException');
    expect(detail).toContain('Operating system');
    expect(detail).toContain('App version');
    expect(detail).toContain('Runtime & memory summary');
    expect(detail).toContain('recent log excerpt');
    expect(detail).toContain('mesh-client.log');
    expect(detail).toContain('No database (mesh-client.db)');
    expect(detail).toContain('raw memory minidumps');
    // Loading the pre-filled page already sends its text, so the notice must not promise otherwise.
    expect(detail).not.toContain('Nothing is sent');
    expect(detail).toContain('Opening the page sends the pre-filled text to GitHub');
    expect(detail).toContain('The zip stays on this computer until you attach it');
  });
});

describe('redactSensitiveForReport', () => {
  it('redacts POSIX home-directory paths', () => {
    expect(redactSensitiveForReport('at /home/alex/app/index.js:10')).toBe(
      'at /home/<user>/app/index.js:10',
    );
    expect(redactSensitiveForReport('/Users/alex/Library/foo')).toBe('/Users/<user>/Library/foo');
  });

  it('redacts Windows user-profile paths', () => {
    expect(redactSensitiveForReport('C:\\Users\\Alex\\AppData\\x')).toBe(
      'C:\\Users\\<user>\\AppData\\x',
    );
  });

  it('redacts long hex identity/key hashes', () => {
    expect(redactSensitiveForReport('identity 862ccee13d81d8fdbcbc74ea44c26707 failed')).toBe(
      'identity <redacted-hex> failed',
    );
  });

  it('redacts key/value secrets', () => {
    expect(redactSensitiveForReport('password=hunter2')).toBe('password=<redacted>');
    expect(redactSensitiveForReport('token: abc123XYZ')).toBe('token: <redacted>');
  });

  it('redacts Authorization Bearer credentials', () => {
    expect(redactSensitiveForReport('Authorization: Bearer eyJhbGciOiJ.abc.def')).toBe(
      'Authorization: Bearer <redacted>',
    );
    expect(redactSensitiveForReport('failed with bearer sk-live-1234567890')).toBe(
      'failed with Bearer <redacted>',
    );
  });

  it('redacts embedded URL credentials, MeshCore CLI secrets, and MeshCom --passwd', () => {
    expect(redactSensitiveForReport('mqtt://alice:s3cr3t@broker.example:1883')).toBe(
      'mqtt://<redacted>@broker.example:1883',
    );
    expect(redactSensitiveForReport('[cli] set wifi.pwd hunter2')).toBe(
      '[cli] set wifi.pwd [redacted]',
    );
    expect(redactSensitiveForReport('meshcom --passwd topsecret')).toBe(
      'meshcom --passwd [redacted]',
    );
  });

  it('leaves ordinary error text unchanged', () => {
    const msg = 'Cannot read properties of null (reading foo)';
    expect(redactSensitiveForReport(msg)).toBe(msg);
  });
});

describe('buildCrashReportUrl redaction', () => {
  it('redacts sensitive values in both title and body', () => {
    const err = new Error('boom at /home/alex/secret with token=abcdef');
    err.stack = 'Error: boom\n    at /home/alex/app.js (862ccee13d81d8fdbcbc74ea44c26707)';
    const params = new URL(buildCrashReportUrl({ source: 'uncaughtException', error: err }))
      .searchParams;
    const title = params.get('title') ?? '';
    const body = params.get('body') ?? '';

    expect(title).toContain('/home/<user>');
    expect(title).toContain('token=<redacted>');
    expect(title).not.toContain('/home/alex');
    expect(title).not.toContain('abcdef');

    expect(body).toContain('/home/<user>');
    expect(body).toContain('<redacted-hex>');
    expect(body).toContain('token=<redacted>');
    expect(body).not.toContain('/home/alex');
    expect(body).not.toContain('862ccee13d81d8fdbcbc74ea44c26707');
  });
});

describe('showCrashReportDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    store.clear();
    resetCrashReportCooldownForTests();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-08T22:00:00Z'));
    // Default: dismiss the crash notice.
    mockedShowMessageBoxSync.mockReturnValue(2);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows the crash notice with Report on GitHub, Save Crash Logs…, and Dismiss buttons', () => {
    showCrashReportDialog({ source: 'uncaughtException', error: new Error('test') });

    expect(mockedShowMessageBoxSync).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'error',
        buttons: ['Report on GitHub', 'Save Crash Logs…', 'Dismiss'],
        defaultId: 0,
        cancelId: 2,
      }),
    );
  });

  it('does not save a bundle or open the browser when the user dismisses the crash notice', () => {
    queueDialogResponses(2); // Dismiss

    const result = showCrashReportDialog({
      source: 'uncaughtException',
      error: new Error('test'),
    });

    expect(result).toBe(false);
    expect(mockedOpenExternal).not.toHaveBeenCalled();
    expect(mockedShowItemInFolder).not.toHaveBeenCalled();
  });

  it('saves and reveals a redacted crash bundle locally without opening GitHub when user chooses Save Crash Logs…', () => {
    queueDialogResponses(1); // Save Crash Logs…

    const result = showCrashReportDialog({
      source: 'uncaughtException',
      error: new Error('local save test'),
    });

    expect(result).toBe(false);
    expect(mockedShowMessageBoxSync).toHaveBeenCalledTimes(1);
    expect(mockedOpenExternal).not.toHaveBeenCalled();
    expect(mockedShowItemInFolder).toHaveBeenCalledTimes(1);
    const revealedPath = mockedShowItemInFolder.mock.calls[0]?.[0] ?? '';
    expect(revealedPath).toMatch(/mesh-client-crash-report-.*\.zip$/);
    expect(fs.existsSync(revealedPath)).toBe(true);

    const files = unzipSync(new Uint8Array(fs.readFileSync(revealedPath)));
    expect(Object.keys(files)).toContain('mesh-client.log');
    expect(strFromU8(files['mesh-client.log'] ?? new Uint8Array())).toContain('/Users/<user>/file');
  });

  it('names the folder bundles are saved in, without relying on the file manager', () => {
    queueDialogResponses(2);
    showCrashReportDialog({ source: 'uncaughtException', error: new Error('boom') });
    expect(mockedShowMessageBoxSync.mock.calls[0]?.[0]).toMatchObject({
      detail: expect.stringContaining(path.join(mockUserDataDir, 'crash-reports')),
    });

    const url = buildCrashReportUrl(
      { source: 'uncaughtException', error: new Error('boom') },
      { bundleFileName: 'mesh-client-crash-report-x.zip' },
    );
    const body = new URL(url).searchParams.get('body') ?? '';
    expect(body).toContain('`crash-reports` folder');
    expect(body).not.toContain(mockUserDataDir);
  });

  it('still asks for consent, saves, and opens GitHub when memory use cannot be read', () => {
    const memoryUsage = vi.spyOn(process, 'memoryUsage').mockImplementation(() => {
      throw new Error('uv_resident_set_memory: too many open files');
    });
    try {
      queueDialogResponses(0, 1);
      expect(showCrashReportDialog({ source: 'uncaughtException', error: new Error('boom') })).toBe(
        true,
      );
    } finally {
      memoryUsage.mockRestore();
    }
    expect(mockedShowMessageBoxSync).toHaveBeenCalledTimes(2);
    expect(mockedShowItemInFolder).toHaveBeenCalledTimes(1);
    const body =
      new URL(mockedOpenExternal.mock.calls[0]?.[0] ?? '').searchParams.get('body') ?? '';
    expect(body).toContain('boom');
    expect(body).toContain('process memory unavailable');
  });

  it('opens GitHub when no runtime details can be collected after consent was stored', () => {
    store.set(CRASH_REPORT_CONSENT_SETTING_KEY, CRASH_REPORT_CONSENT_GRANTED_VALUE);
    const api = bundleLoader.loadCrashReportBundle();
    const load = vi.spyOn(bundleLoader, 'loadCrashReportBundle').mockReturnValue({
      ...api,
      collectRuntimeSnapshot: () => {
        throw new Error('no runtime details');
      },
    });
    try {
      queueDialogResponses(0);
      expect(showCrashReportDialog({ source: 'uncaughtException', error: new Error('boom') })).toBe(
        true,
      );
    } finally {
      load.mockRestore();
    }
    expect(mockedOpenExternal).toHaveBeenCalledTimes(1);
  });

  it('tells the user when Save Crash Logs… could not write the bundle', () => {
    queueDialogResponses(1); // Save Crash Logs…
    // A file where the crash-reports directory belongs makes the save fail.
    fs.writeFileSync(path.join(mockUserDataDir, 'crash-reports'), 'not a directory');

    expect(showCrashReportDialog({ source: 'uncaughtException', error: new Error('x') })).toBe(
      false,
    );
    expect(mockedShowItemInFolder).not.toHaveBeenCalled();
    expect(dialog.showErrorBox).toHaveBeenCalledTimes(1);

    // A failing notice must not throw out of the crash handler.
    resetCrashReportCooldownForTests();
    queueDialogResponses(1);
    vi.mocked(dialog.showErrorBox).mockImplementationOnce(() => {
      throw new Error('no display');
    });
    expect(showCrashReportDialog({ source: 'uncaughtException', error: new Error('x') })).toBe(
      false,
    );
  });

  it.each([0, 1])(
    'shows no error text and sends nothing without the redactor (button %i)',
    (button) => {
      const load = vi.spyOn(bundleLoader, 'loadCrashReportBundle').mockImplementation(() => {
        throw new Error('module missing');
      });
      queueDialogResponses(button);
      const ctx = { source: 'uncaughtException', error: new Error('token=topsecret') };

      expect(showCrashReportDialog(ctx)).toBe(false);
      expect(JSON.stringify(mockedShowMessageBoxSync.mock.calls)).not.toContain('topsecret');
      expect(dialog.showErrorBox).toHaveBeenCalledTimes(1);
      expect(mockedOpenExternal).not.toHaveBeenCalled();
      expect(buildCrashReportUrl(ctx)).not.toContain('topsecret');
      load.mockRestore();
    },
  );

  it('shows a consent step, then saves + reveals the zip and opens GitHub referencing that zip', () => {
    queueDialogResponses(0, 1); // Report on GitHub, then Allow once

    const result = showCrashReportDialog({
      source: 'uncaughtException',
      error: new Error('test crash'),
    });

    expect(mockedShowMessageBoxSync).toHaveBeenCalledTimes(2);
    expect(mockedShowMessageBoxSync).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        buttons: ['Always allow', 'Allow once', 'Cancel'],
      }),
    );
    expect(result).toBe(true);
    expect(mockedShowItemInFolder).toHaveBeenCalledTimes(1);
    const revealedPath = mockedShowItemInFolder.mock.calls[0]?.[0] ?? '';
    const zipName = path.basename(revealedPath);
    expect(fs.existsSync(revealedPath)).toBe(true);

    expect(mockedOpenExternal).toHaveBeenCalledTimes(1);
    const openedUrl = mockedOpenExternal.mock.calls[0]?.[0] ?? '';
    expect(openedUrl).toContain('https://github.com/Colorado-Mesh/mesh-client/issues/new');
    const body = new URL(openedUrl).searchParams.get('body') ?? '';
    expect(body).toContain(zipName);
    expect(body).toContain('mcL0044 sample log line');
  });

  it('does not write a bundle or open the browser when the user cancels at the consent step', () => {
    queueDialogResponses(0, 2); // Report, then Cancel

    const result = showCrashReportDialog({
      source: 'uncaughtException',
      error: new Error('test'),
    });

    expect(mockedShowMessageBoxSync).toHaveBeenCalledTimes(2);
    expect(result).toBe(false);
    expect(mockedShowItemInFolder).not.toHaveBeenCalled();
    expect(mockedOpenExternal).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(mockUserDataDir, 'crash-reports'))).toBe(false);
  });

  it('does not persist consent when the user chooses "Allow once"', () => {
    queueDialogResponses(0, 1); // Report, Allow once

    showCrashReportDialog({ source: 'uncaughtException', error: new Error('test') });

    expect(store.get(CRASH_REPORT_CONSENT_SETTING_KEY)).toBeUndefined();
    expect(hasStoredCrashReportConsent()).toBe(false);
  });

  it('persists v2 consent when the user chooses "Always allow"', () => {
    queueDialogResponses(0, 0); // Report, Always allow

    showCrashReportDialog({ source: 'uncaughtException', error: new Error('test') });

    expect(store.get(CRASH_REPORT_CONSENT_SETTING_KEY)).toBe(CRASH_REPORT_CONSENT_GRANTED_VALUE);
    expect(hasStoredCrashReportConsent()).toBe(true);
  });

  it('re-prompts users who only granted legacy v1 consent (before logs were included)', () => {
    store.set(CRASH_REPORT_CONSENT_SETTING_KEY, 'granted');
    expect(hasStoredCrashReportConsent()).toBe(false);

    queueDialogResponses(0, 2); // Report → re-prompted consent → Cancel
    const result = showCrashReportDialog({ source: 'uncaughtException', error: new Error('test') });

    expect(mockedShowMessageBoxSync).toHaveBeenCalledTimes(2);
    expect(result).toBe(false);
    expect(mockedOpenExternal).not.toHaveBeenCalled();
  });

  it('skips the consent step once v2 "Always allow" has been stored', () => {
    store.set(CRASH_REPORT_CONSENT_SETTING_KEY, CRASH_REPORT_CONSENT_GRANTED_VALUE);
    queueDialogResponses(0); // Only the crash notice → Report

    const result = showCrashReportDialog({
      source: 'uncaughtException',
      error: new Error('test'),
    });

    expect(mockedShowMessageBoxSync).toHaveBeenCalledTimes(1);
    expect(result).toBe(true);
    expect(mockedShowItemInFolder).toHaveBeenCalledTimes(1);
    expect(mockedOpenExternal).toHaveBeenCalledTimes(1);
  });

  it('still opens the pre-filled GitHub issue if saving the local crash zip fails', () => {
    store.set(CRASH_REPORT_CONSENT_SETTING_KEY, CRASH_REPORT_CONSENT_GRANTED_VALUE);
    const getPath = vi.mocked(app.getPath).getMockImplementation();
    vi.mocked(app.getPath).mockImplementation(() => {
      throw new Error('userData unavailable');
    });
    queueDialogResponses(0); // Report

    let result: boolean;
    try {
      result = showCrashReportDialog({
        source: 'uncaughtException',
        error: new Error('early crash'),
      });
    } finally {
      if (getPath) vi.mocked(app.getPath).mockImplementation(getPath);
    }

    expect(result).toBe(true);
    // The notice still shows the error, just without a folder it cannot name.
    const notice = mockedShowMessageBoxSync.mock.calls[0]?.[0] as { detail?: string } | undefined;
    expect(notice?.detail).toContain('early crash');
    expect(notice?.detail).not.toContain('Bundles are saved in');
    expect(mockedShowItemInFolder).not.toHaveBeenCalled();
    expect(mockedOpenExternal).toHaveBeenCalledTimes(1);
    const openedUrl = mockedOpenExternal.mock.calls[0]?.[0] ?? '';
    const body = new URL(openedUrl).searchParams.get('body') ?? '';
    expect(body).toContain('Export for GitHub');
  });

  it('respects the 60s cooldown between dialogs', () => {
    mockedShowMessageBoxSync.mockReturnValue(2); // Dismiss each time

    showCrashReportDialog({ source: 'uncaughtException', error: new Error('first') });

    vi.advanceTimersByTime(30_000);
    showCrashReportDialog({ source: 'uncaughtException', error: new Error('second') });
    expect(mockedShowMessageBoxSync).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(31_000);
    showCrashReportDialog({ source: 'uncaughtException', error: new Error('third') });
    expect(mockedShowMessageBoxSync).toHaveBeenCalledTimes(2);
  });

  it('fails silently when the native dialog is unavailable', () => {
    mockedShowMessageBoxSync.mockImplementation(() => {
      throw new Error('dialog unavailable');
    });

    const result = showCrashReportDialog({
      source: 'uncaughtException',
      error: new Error('test'),
    });

    expect(result).toBe(false);
    expect(mockedOpenExternal).not.toHaveBeenCalled();
  });
});
