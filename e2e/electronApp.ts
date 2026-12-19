import type { ChildProcess } from 'node:child_process';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  _electron as electron,
  type ElectronApplication,
  expect,
  type Locator,
  type Page,
} from '@playwright/test';

/** Playwright is always invoked from the repository root (`pnpm run test:e2e`). */
export const repoRoot = process.cwd();

const MAIN_ENTRY = path.join(repoRoot, 'dist-electron', 'main', 'index.js');

const DISPOSE_USER_DATA_MAX_ATTEMPTS = 5;
const DISPOSE_USER_DATA_RETRY_BASE_MS = 50;
/** Graceful `app.close()` budget before escalating to a force-kill. */
const CLOSE_APP_TIMEOUT_MS = 10_000;
/** Short wait after SIGKILL / taskkill for Playwright's close promise to settle. */
const FORCE_KILL_WAIT_MS = 2_000;

export interface LaunchAppOptions {
  /** Reuse an existing user-data dir (for relaunch tests). */
  userDataDir?: string;
  /** When true, closeApp/teardown will not delete userDataDir. */
  retainUserData?: boolean;
  /**
   * When true, the app sees its real fresh-database answer and shows the first-run protocol
   * picker. Otherwise the fixture reports an existing install so specs start on the app.
   */
  firstRun?: boolean;
}

export interface LaunchedApp {
  app: ElectronApplication;
  page: Page;
  userDataDir: string;
  retainUserData: boolean;
  rendererConsoleErrors: string[];
  crashed: boolean;
  didFailLoad: boolean;
}

export type ResolveLocalElectronBin = (
  platform?: NodeJS.Platform,
  fileExists?: (p: string) => boolean,
) => string;

/** Load `resolveLocalElectronBin` from `scripts/start-electron.mjs`. */
export async function loadResolveLocalElectronBin(): Promise<ResolveLocalElectronBin> {
  const modUrl = pathToFileURL(path.join(repoRoot, 'scripts', 'start-electron.mjs')).href;
  const mod = (await import(modUrl)) as {
    resolveLocalElectronBin: ResolveLocalElectronBin;
  };
  return mod.resolveLocalElectronBin;
}

/** Throw if the production main bundle under `dist-electron/` is missing. */
function assertProductionBuildPresent(): void {
  if (!existsSync(MAIN_ENTRY)) {
    throw new Error(
      `Missing ${MAIN_ENTRY}. Run \`pnpm run test:e2e:build\` (or \`pnpm run build\` first).`,
    );
  }
}

/** Create a unique `mesh-e2e-*` temp directory for an Electron user-data profile. */
function createUserDataDir(): string {
  return mkdtempSync(path.join(tmpdir(), 'mesh-e2e-'));
}

/** Only test-owned direct children of the OS temp directory may be launched. */
export function authorizeE2eProfile(userDataDir: string): string {
  if (
    !path.isAbsolute(userDataDir) ||
    !/^mesh-(?:origin-)?e2e-[a-zA-Z0-9]+$/.test(path.basename(userDataDir)) ||
    lstatSync(userDataDir).isSymbolicLink() ||
    path.dirname(realpathSync(userDataDir)) !== realpathSync(tmpdir())
  ) {
    throw new Error('E2E requires a test-owned temporary profile');
  }
  const token = randomUUID();
  writeFileSync(path.join(userDataDir, '.mesh-e2e-profile'), token, { mode: 0o600 });
  return token;
}

/** Resolve after `ms` milliseconds (used by dispose retries and close timeouts). */
function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * Remove a temp user-data directory. Retries transient rm failures (e.g. Electron
 * still releasing file locks), then surfaces the final error.
 */
export async function disposeUserData(userDataDir: string): Promise<void> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= DISPOSE_USER_DATA_MAX_ATTEMPTS; attempt++) {
    try {
      rmSync(userDataDir, { recursive: true, force: true });
      return;
    } catch (err) {
      lastError = err;
      if (attempt < DISPOSE_USER_DATA_MAX_ATTEMPTS) {
        await sleepMs(DISPOSE_USER_DATA_RETRY_BASE_MS * attempt);
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

/**
 * Launch the unpackaged Electron app for E2E.
 *
 * Failure path: if setup after `electron.launch` fails (`firstWindow` or readiness
 * waits), close the Electron process, remove a user-data dir owned by this call
 * (created here, not a retained caller-owned dir), and rethrow the original error.
 * CDP session setup is optional and swallowed by a local catch — those errors do not
 * reach this outer cleanup path. Specs assign `launched` only after this resolves,
 * so afterEach teardown is not required for that failure path.
 */
export async function launchApp(options: LaunchAppOptions = {}): Promise<LaunchedApp> {
  assertProductionBuildPresent();

  const resolveLocalElectronBin = await loadResolveLocalElectronBin();
  const executablePath = resolveLocalElectronBin();
  if (!existsSync(executablePath)) {
    throw new Error(`Electron binary not found at ${executablePath}. Run pnpm install.`);
  }

  const ownsUserDataDir = options.userDataDir == null;
  const userDataDir = options.userDataDir ?? createUserDataDir();
  const retainUserData = options.retainUserData ?? false;

  const profileToken = authorizeE2eProfile(userDataDir);
  const args = [
    path.join(repoRoot, 'e2e/fixtures/origin-migration.cjs'),
    `--user-data-dir=${userDataDir}`,
  ];
  // OS-specific: disposable macOS E2E profiles must not wait for or access the user's Keychain.
  if (process.platform === 'darwin') args.push('--use-mock-keychain');
  // OS-specific: Chromium setuid sandbox is unreliable in headless/CI Linux; match start-electron.mjs.
  if (process.platform === 'linux') {
    args.push('--disable-setuid-sandbox');
  }

  const env: Record<string, string | undefined> = { ...process.env };
  env.MESH_E2E_USER_DATA = userDataDir;
  env.MESH_E2E_PROFILE_TOKEN = profileToken;
  env.MESH_E2E_PACKAGED = '0';
  delete env.MESH_E2E_SEED_LEGACY;
  if (options.firstRun) env.MESH_E2E_FIRST_RUN = '1';
  else delete env.MESH_E2E_FIRST_RUN;
  // Test the production build even when another project is serving on port 5173.
  env.VITE_DEV_SERVER_URL = pathToFileURL(
    path.join(repoRoot, 'dist', 'renderer', 'index.html'),
  ).href;
  // OS-specific: disable GPU on Linux headless/Xvfb (MESH_CLIENT_DISABLE_GPU honored in main).
  if (process.platform === 'linux') {
    env.MESH_CLIENT_DISABLE_GPU = '1';
  }

  const app = await electron.launch({
    executablePath,
    args,
    cwd: repoRoot,
    env: env as Record<string, string>,
  });

  try {
    const page = await app.firstWindow();
    const launched: LaunchedApp = {
      app,
      page,
      userDataDir,
      retainUserData,
      rendererConsoleErrors: [],
      crashed: false,
      didFailLoad: false,
    };

    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        launched.rendererConsoleErrors.push(msg.text());
      }
    });
    page.on('crash', () => {
      launched.crashed = true;
    });
    page.on('pageerror', (err) => {
      launched.rendererConsoleErrors.push(String(err));
    });

    try {
      const session = await page.context().newCDPSession(page);
      await session.send('Network.enable');
      session.on('Network.loadingFailed', (event: { type?: string; canceled?: boolean }) => {
        if (event.canceled) return;
        if (event.type === 'Document') {
          launched.didFailLoad = true;
        }
      });
    } catch {
      // catch-no-log-ok CDP optional on some Electron builds
    }

    await page.waitForSelector('#root', { state: 'visible', timeout: 45_000 });
    // The app shell, not the protocol switcher: the switcher is hidden when only one protocol
    // is enabled (a profile the first-run picker can produce).
    await page.locator('[data-app-shell]').waitFor({ state: 'visible', timeout: 45_000 });

    return launched;
  } catch (err) {
    let shutdownFailed = false;
    try {
      await closeElectronApplication(app);
    } catch (shutdownErr) {
      shutdownFailed = true;
      console.warn(
        '[e2e] Electron shutdown failed after launch error:',
        shutdownErr instanceof Error ? shutdownErr.message : shutdownErr,
      );
    }
    // Only remove the profile once shutdown confirmed the process is gone.
    if (ownsUserDataDir && !shutdownFailed) {
      try {
        await disposeUserData(userDataDir);
      } catch {
        // catch-no-log-ok best-effort; original launch error is rethrown
      }
    }
    throw err;
  }
}

/** True when `proc` is missing or has already exited (exit or signal code set). */
function hasProcessExited(proc: ChildProcess | undefined): boolean {
  return proc?.exitCode !== null || proc?.signalCode !== null;
}

/**
 * Force-kill a stuck Electron process. Windows uses taskkill /T for the tree;
 * POSIX SIGKILLs the main pid only (not the process group — Electron may share
 * Playwright's group, and a group kill would take down the test worker).
 */
export function forceKillElectronProcess(proc: ChildProcess | undefined): void {
  if (proc == null || hasProcessExited(proc)) return;
  const pid = proc.pid;
  if (pid == null) return;

  try {
    if (process.platform === 'win32') {
      // OS-specific: taskkill /T ends the Electron process tree on Windows.
      execFileSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
      return;
    }
    process.kill(pid, 'SIGKILL');
  } catch {
    // catch-no-log-ok process already exited or is inaccessible
  }
}

/** Outcome of {@link closeElectronApplication}. */
export interface CloseElectronApplicationResult {
  /** True when graceful close did not exit the process and a force-kill was used. */
  forceKilled: boolean;
}

/**
 * Close an ElectronApplication with a hard timeout. A hung or rejected `app.close()`
 * (before-quit handlers, CDP sessions, stray children) previously burned the full
 * Playwright test timeout in afterEach and then the worker teardown budget, failing
 * CI even when the flaky test itself passed on retry.
 *
 * Resolves only after the Electron process has exited. Force-kills when close times
 * out or settles while the process is still live; throws if it remains alive after
 * the force-kill wait so callers do not delete a still-locked profile.
 */
export async function closeElectronApplication(
  app: ElectronApplication,
): Promise<CloseElectronApplicationResult> {
  let proc: ChildProcess | undefined;
  try {
    proc = app.process();
  } catch {
    // catch-no-log-ok process() can throw if the app already exited
  }

  // Settle rejections so the race can finish; process liveness is the success signal.
  const closePromise = app.close().catch(() => {
    // catch-no-log-ok close may reject while exiting or after a prior kill
  });

  const timedOut = await Promise.race([
    closePromise.then(() => false as const),
    sleepMs(CLOSE_APP_TIMEOUT_MS).then(() => true as const),
  ]);

  let forceKilled = false;
  if (!hasProcessExited(proc)) {
    forceKilled = true;
    forceKillElectronProcess(proc);
    // Always wait the budget — a settled closePromise must not skip the kill settle time.
    if (!hasProcessExited(proc)) {
      await sleepMs(FORCE_KILL_WAIT_MS);
    }
  }

  if (!hasProcessExited(proc)) {
    throw new Error(
      timedOut
        ? 'Timed out closing Electron app; process still running after force-kill'
        : 'Electron process still running after close/force-kill',
    );
  }

  if (forceKilled) {
    console.warn(
      '[e2e] closeElectronApplication: Electron did not exit cleanly; used force-kill fallback',
    );
  }

  return { forceKilled };
}

/** Close a launched E2E app with the bounded force-kill close path. */
export async function closeApp(launched: LaunchedApp): Promise<void> {
  await closeElectronApplication(launched.app);
}

/**
 * Close the app and delete its temp user-data dir unless `retainUserData` is set.
 * Profile removal runs only after `closeApp` confirms the Electron process has exited.
 */
export async function teardownApp(launched: LaunchedApp): Promise<void> {
  await closeApp(launched);
  if (!launched.retainUserData) {
    await disposeUserData(launched.userDataDir);
  }
}

/** Patch main-process dialog.showSaveDialog to always cancel; returns a restore function. */
export async function stubSaveDialogCanceled(
  app: ElectronApplication,
): Promise<() => Promise<void>> {
  await app.evaluate(({ dialog }) => {
    const g = globalThis as typeof globalThis & {
      __meshE2eOrigShowSaveDialog?: typeof dialog.showSaveDialog;
    };
    g.__meshE2eOrigShowSaveDialog ??= dialog.showSaveDialog.bind(dialog);
    dialog.showSaveDialog = () => Promise.resolve({ canceled: true, filePath: '' });
  });

  return async () => {
    await app.evaluate(({ dialog }) => {
      const g = globalThis as typeof globalThis & {
        __meshE2eOrigShowSaveDialog?: typeof dialog.showSaveDialog;
      };
      if (g.__meshE2eOrigShowSaveDialog) {
        dialog.showSaveDialog = g.__meshE2eOrigShowSaveDialog;
        delete g.__meshE2eOrigShowSaveDialog;
      }
    });
  };
}

/** Known-benign renderer console noise for window-lifecycle allow-list (expand after CI pilot). */
const RENDERER_CONSOLE_ERROR_ALLOWLIST: RegExp[] = [
  /Download the React DevTools/i,
  /Autofill\.(enable|disable)/i,
  // Chromium reports failed map-tile/CDN/subresource fetches as console errors; not app regressions.
  /Failed to load resource: the server responded with a status of 403/i,
];

/** Drop known-benign renderer console errors using `RENDERER_CONSOLE_ERROR_ALLOWLIST`. */
export function filterUnexpectedConsoleErrors(errors: string[]): string[] {
  return errors.filter((text) => !RENDERER_CONSOLE_ERROR_ALLOWLIST.some((re) => re.test(text)));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Matches a nav item whose accessible name may carry a badge suffix ("Chat, 2 unread"). */
export function navName(name: string): RegExp {
  const pattern = `^${escapeRegExp(name)}(,|$)`;
  // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp
  return new RegExp(pattern); // eslint-disable-line security/detect-non-literal-regexp -- test label escaped above
}

/** Open a rail section by its `data-nav-section` id (v6 shell). */
export async function openSectionById(page: Page, sectionId: string): Promise<void> {
  const rail = page.getByRole('navigation', { name: 'Application panels' });
  const button = rail.locator(`[data-nav-section="${sectionId}"]`);
  await button.click();
  await expect(button).toHaveAttribute('aria-current', 'page');
}

/** Wait until a panel's Suspense skeleton is gone. */
export async function expectPanelSettled(panel: Locator, timeout = 15_000): Promise<void> {
  await expect(panel.locator('[data-panel-loading="true"]')).toHaveCount(0, { timeout });
}

/** Renderer console errors recorded since `since` (already allowlist-filtered). */
export function newPanelErrors(launched: LaunchedApp, since: number): string[] {
  return filterUnexpectedConsoleErrors(launched.rendererConsoleErrors.slice(since));
}

/**
 * v6 shell (issue #1062): click a rail section, then optionally one of its sub-tabs in the
 * section header.
 */
export async function openPanel(page: Page, section: string, tab?: string): Promise<void> {
  const railButton = page
    .getByRole('navigation', { name: 'Application panels' })
    .getByRole('button', { name: navName(section) });
  await railButton.click();
  await expect(railButton).toHaveAttribute('aria-current', 'page');
  if (tab !== undefined) {
    await page
      .getByRole('banner')
      .getByRole('tab', { name: navName(tab) })
      .click();
    await expectPanelOpen(page, tab);
  }
}

/** Open the App rail section and wait until its panel is visible. */
export async function openAppTab(page: Page): Promise<void> {
  await openPanel(page, 'App');
  await expectPanelOpen(page, 'App');
}

/**
 * Open collapsed `<details>` around a settings-search anchor (and nested details under it), then
 * scroll the anchor into view. Mirrors renderer `revealSettingAnchor` for E2E after App sections
 * became collapsed-by-default (`SettingsCollapsible`).
 *
 * Waits for the anchor to attach first — App tab content sits behind Suspense (`PanelSkeleton`),
 * so a one-shot query can miss a still-loading panel.
 */
export async function revealSettingInPage(page: Page, anchorId: string): Promise<void> {
  const anchor = page.locator(`[data-setting-anchor="${anchorId}"]`);
  await anchor.waitFor({ state: 'attached' });
  const found = await page.evaluate((id) => {
    const el = document.querySelector<HTMLElement>(`[data-setting-anchor="${id}"]`);
    if (!el) return false;
    for (let node: HTMLElement | null = el; node; node = node.parentElement) {
      if (node instanceof HTMLDetailsElement && !node.open) node.open = true;
    }
    for (const nested of el.querySelectorAll('details')) {
      if (!nested.open) nested.open = true;
    }
    el.scrollIntoView({ block: 'center' });
    return true;
  }, anchorId);
  expect(found, `settings anchor "${anchorId}"`).toBe(true);
}

/** Visible tabpanel, named by its sub-tab (or by the section title for single-panel sections). */
export async function expectPanelOpen(page: Page, name: string): Promise<void> {
  await expect(page.getByRole('tabpanel', { name: navName(name) })).toBeVisible();
}

/** Dismiss control on the startup location strip (`locationPrompt.dismiss`). */
const LOCATION_PROMPT_DISMISS = 'Dismiss location prompt for this session';

/**
 * After RF reaches `configured`, every non-trusted strip waits this long so a live device fix
 * can arrive. Keep in sync with `LOCATION_PROMPT_DEVICE_GRACE_MS` in renderer time constants.
 */
const LOCATION_PROMPT_DEVICE_GRACE_MS = 30_000;
/** Grace plus Playwright's default expect budget, for specs that connect before the strip. */
const LOCATION_PROMPT_AFTER_CONNECT_TIMEOUT_MS = LOCATION_PROMPT_DEVICE_GRACE_MS + 15_000;

/**
 * Seed app static GPS, then reload so the first position resolve reads it.
 *
 * A static position with no saved location resolves to `needsConfirm`. That strip renders
 * immediately while disconnected. After a radio connect it waits out
 * `LOCATION_PROMPT_DEVICE_GRACE_MS`, so a spec that connects first must call
 * {@link waitForStartupLocationPrompt} before dismissing or asserting the strip.
 *
 * Safe for radio fixtures: `canTransmitLocation` requires share-my-location, which is off in every
 * E2E profile, so no position RPC reaches the fake radio.
 */
export async function seedStaticGps(page: Page): Promise<void> {
  await page.evaluate(() => {
    localStorage.setItem(
      'mesh-client:gpsSettings',
      JSON.stringify({ staticLat: 39.7392, staticLon: -104.9903, refreshInterval: 0 }),
    );
  });
  await page.reload();
  await expect(page.getByRole('radiogroup', { name: 'Protocol switcher' })).toBeVisible();
}

/**
 * Wait until the startup location strip is on screen. Use after a radio connect: `needsConfirm`
 * is hidden for the device-GPS grace, which outlasts Playwright's default 15 s expect timeout.
 */
export async function waitForStartupLocationPrompt(page: Page): Promise<void> {
  await expect(page.getByRole('button', { name: LOCATION_PROMPT_DISMISS })).toBeVisible({
    timeout: LOCATION_PROMPT_AFTER_CONNECT_TIMEOUT_MS,
  });
}
