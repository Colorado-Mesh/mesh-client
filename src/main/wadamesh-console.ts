import { BrowserWindow, type IpcMain, type IpcMainInvokeEvent, session, shell } from 'electron';

import { normalizeConsoleHttpUrl } from '../shared/wsEndpoint';
import { sanitizeLogMessage } from './log-service';

export type WadameshConsoleTab = 'dashboard' | 'mesh' | 'screen' | 'files' | 'settings';

export interface WadameshConsoleProbeResult {
  ok: boolean;
  url?: string;
  tabs?: {
    dashboard: boolean;
    mesh: boolean;
    screen: boolean;
    files: boolean;
    settings: boolean;
  };
  error?: string;
}

const CONSOLE_TABS = ['dashboard', 'mesh', 'screen', 'files', 'settings'] as const;
const CONSOLE_PROBE_TIMEOUT_MS = 2500;
const CONSOLE_BODY_LIMIT = 4096;
let consoleWindow: BrowserWindow | null = null;
let consoleOrigin: string | null = null;
export const WADAMESH_CONSOLE_PARTITION = 'persist:wadamesh-console';

/** Normalize an http(s) WADAMESH console base URL; never accept credentials or other schemes. */
export function normalizeWadameshConsoleUrl(input: unknown): string | null {
  return normalizeConsoleHttpUrl(input, '8765');
}

function consoleBaseForWindow(url: string): string {
  return url.endsWith('/') ? url.slice(0, -1) : url;
}

function installConsoleSessionPolicy(): void {
  const consoleSession = session.fromPartition(WADAMESH_CONSOLE_PARTITION);
  // Device-supplied console pages are untrusted: deny every permission request/check
  // (media, geolocation, notifications, serial, HID, USB) instead of Electron's default allow.
  consoleSession.setPermissionCheckHandler(() => false);
  consoleSession.setPermissionRequestHandler((_webContents, _permission, callback) => {
    callback(false);
  });
  consoleSession.setDevicePermissionHandler(() => false);
}

async function cancelReaderQuietly(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<void> {
  try {
    await reader.cancel();
  } catch (error: unknown) {
    console.debug(
      '[wadamesh-console] body cancel failed: ' +
        sanitizeLogMessage(error instanceof Error ? error.message : String(error)),
    );
  }
}

async function readLimitedResponseText(
  response: Response,
  limitBytes: number,
): Promise<string | null> {
  const contentLength = response.headers.get('content-length');
  if (contentLength != null) {
    const declaredBytes = Number(contentLength);
    if (Number.isFinite(declaredBytes) && declaredBytes > limitBytes) return null;
  }
  const body = response.body;
  if (!body) {
    const text = await response.text();
    return new TextEncoder().encode(text).byteLength > limitBytes ? null : text;
  }
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let totalBytes = 0;
  let text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      totalBytes += value.byteLength;
      if (totalBytes > limitBytes) {
        await cancelReaderQuietly(reader);
        return null;
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    return text;
  } catch (error: unknown) {
    await cancelReaderQuietly(reader);
    throw error;
  }
}

function openConsoleWindow(url: string, tab: WadameshConsoleTab): boolean {
  installConsoleSessionPolicy();
  const base = consoleBaseForWindow(url);
  const origin = new URL(base).origin;
  if (consoleWindow && !consoleWindow.isDestroyed()) {
    consoleOrigin = origin;
    void consoleWindow.loadURL(`${base}/#${tab}`);
    if (consoleWindow.isMinimized()) consoleWindow.restore();
    consoleWindow.show();
    consoleWindow.focus();
    return true;
  }
  consoleOrigin = origin;
  const win = new BrowserWindow({
    width: 1120,
    height: 820,
    minWidth: 380,
    minHeight: 520,
    show: false,
    title: 'WADAMESH device console',
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webviewTag: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      spellcheck: false,
      partition: WADAMESH_CONSOLE_PARTITION,
    },
  });
  consoleWindow = win;
  const openExternal = (target: string): void => {
    try {
      const parsed = new URL(target);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        void shell.openExternal(target);
      }
    } catch {
      // catch-no-log-ok malformed external URL is not opened
    }
  };
  win.webContents.setWindowOpenHandler(({ url: target }) => {
    openExternal(target);
    return { action: 'deny' };
  });
  const isSameConsoleOrigin = (target: string): boolean => {
    try {
      return Boolean(consoleOrigin && new URL(target).origin === consoleOrigin);
    } catch {
      // catch-no-log-ok malformed navigation target is blocked
      return false;
    }
  };
  win.webContents.on('will-navigate', (event, target) => {
    if (isSameConsoleOrigin(target)) return;
    event.preventDefault();
    openExternal(target);
  });
  win.webContents.on('will-frame-navigate', (event) => {
    if (!event.isMainFrame && !isSameConsoleOrigin(event.url)) {
      event.preventDefault();
    }
  });
  win.webContents.on('will-redirect', (event, target) => {
    // Untrusted device redirects must never auto-launch the system browser without a user gesture.
    if (!isSameConsoleOrigin(target)) {
      event.preventDefault();
    }
  });
  win.webContents.on('will-attach-webview', (event) => {
    event.preventDefault();
  });
  win.once('ready-to-show', () => {
    win.show();
  });
  win.on('closed', () => {
    if (consoleWindow === win) {
      consoleWindow = null;
      consoleOrigin = null;
    }
  });
  void win.loadURL(`${base}/#${tab}`);
  return true;
}

/** Clear the persistent console partition during an explicit data reset. */
export async function clearWadameshConsoleSession(): Promise<void> {
  const consoleSession = session.fromPartition(WADAMESH_CONSOLE_PARTITION);
  if (consoleWindow && !consoleWindow.isDestroyed()) {
    consoleWindow.destroy();
  }
  const allWindows =
    typeof BrowserWindow.getAllWindows === 'function' ? BrowserWindow.getAllWindows() : [];
  for (const win of allWindows) {
    if (!win.isDestroyed() && win.webContents.session === consoleSession) {
      win.destroy();
    }
  }
  consoleWindow = null;
  consoleOrigin = null;
  await consoleSession.clearStorageData();
  await consoleSession.clearCache();
  consoleSession.flushStorageData();
}

export function registerWadameshConsoleIpcHandlers(
  ipcMain: Pick<IpcMain, 'handle'>,
  assertIpcSender: (event: IpcMainInvokeEvent, channel: string) => void,
): void {
  ipcMain.handle('wadamesh:probeConsole', async (event, rawUrl: unknown) => {
    assertIpcSender(event, 'wadamesh:probeConsole');
    const url = normalizeWadameshConsoleUrl(rawUrl);
    if (!url) return { ok: false, error: 'Enter an http:// or https:// console address.' };
    try {
      const response = await fetch(`${consoleBaseForWindow(url)}/api/info`, {
        method: 'GET',
        redirect: 'error',
        signal: AbortSignal.timeout(CONSOLE_PROBE_TIMEOUT_MS),
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) {
        return { ok: false, error: `Console answered HTTP ${response.status}.` };
      }
      const text = await readLimitedResponseText(response, CONSOLE_BODY_LIMIT);
      if (text === null) {
        return { ok: false, error: 'Console response was too large.' };
      }
      const parsed: unknown = JSON.parse(text);
      if (typeof parsed !== 'object' || parsed == null) {
        return { ok: false, error: 'Console did not return WADAMESH capabilities.' };
      }
      const raw = parsed as Record<string, unknown>;
      const tabs = {
        dashboard: raw.dashboard === true,
        mesh: raw.mesh === true,
        screen: raw.screen === true,
        files: raw.files === true,
        settings: raw.settings === true,
      };
      if (!CONSOLE_TABS.some((tab) => tabs[tab])) {
        return {
          ok: true,
          url,
          tabs,
          error: 'The web console is off on the device.',
        };
      }
      return { ok: true, url, tabs };
    } catch (e: unknown) {
      console.debug(
        '[wadamesh-console] probe failed: ' +
          sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );
      return {
        ok: false,
        error: 'Could not reach the device console on that address.',
      };
    }
  });

  ipcMain.handle('wadamesh:openConsole', (event, rawUrl: unknown, rawTab: unknown) => {
    assertIpcSender(event, 'wadamesh:openConsole');
    const url = normalizeWadameshConsoleUrl(rawUrl);
    const tab = CONSOLE_TABS.find((value) => value === rawTab) ?? 'dashboard';
    if (!url) return { ok: false, error: 'Invalid console address.' };
    try {
      return { ok: openConsoleWindow(url, tab) };
    } catch (e: unknown) {
      console.debug(
        '[wadamesh-console] open failed: ' +
          sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );
      return { ok: false, error: 'Could not open the device console window.' };
    }
  });
}
