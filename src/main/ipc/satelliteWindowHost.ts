import fs from 'node:fs';

import {
  BrowserWindow,
  type Event,
  screen,
  type WebContentsDidStartNavigationEventParams,
} from 'electron';

import { RENDERER_HOST, RENDERER_SCHEME } from '../../shared/rendererOrigin';
import { sanitizeLogMessage } from '../sanitize-log-message';
import { attachWindowContextMenu } from '../windowContextMenu';

const DEFAULT_WIDTH = 1100;
const DEFAULT_HEIGHT = 760;
const DEV_SERVER_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const HTML_FILE = /^[a-z0-9-]+\.html$/;
const MAX_STATE_KEY_LENGTH = 80;
const MAX_SEARCH_VALUE_LENGTH = 128;

export interface StoredSatelliteWindow {
  x: number;
  y: number;
  width: number;
  height: number;
  alwaysOnTop: boolean;
}

export interface SatelliteBrowserWindowOptions {
  preloadPath: string;
  iconPath?: string;
  bounds: Pick<StoredSatelliteWindow, 'x' | 'y' | 'width' | 'height'> | null;
  alwaysOnTop: boolean;
  title: string;
}

/**
 * The pop-out page sits beside the page the main window loaded: the custom renderer origin,
 * the packaged file fallback, or the Vite server in development. Anything else is refused.
 */
export function resolveSatellitePageUrl(
  rendererUrl: string,
  htmlFileName: string,
  searchParams: Readonly<Record<string, string>>,
  allowDevServer: boolean,
): string | null {
  if (!HTML_FILE.test(htmlFileName)) return null;
  for (const value of Object.values(searchParams)) {
    if (typeof value !== 'string' || value.length === 0 || value.length > MAX_SEARCH_VALUE_LENGTH) {
      return null;
    }
  }
  let base: URL;
  try {
    base = new URL(rendererUrl);
  } catch (e: unknown) {
    console.debug(
      '[main/ipc/satelliteWindowHost] catch:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
    return null;
  }
  if (base.username || base.password) return null;
  const customOrigin =
    base.protocol === `${RENDERER_SCHEME}:` && base.hostname === RENDERER_HOST && !base.port;
  const devServer =
    allowDevServer &&
    (base.protocol === 'http:' || base.protocol === 'https:') &&
    DEV_SERVER_HOSTS.has(base.hostname);
  if (!customOrigin && base.protocol !== 'file:' && !devServer) return null;
  const url = new URL(htmlFileName, base);
  url.search = new URLSearchParams(searchParams).toString();
  url.hash = '';
  return url.toString();
}

export function isStoredSatelliteWindow(value: unknown): value is StoredSatelliteWindow {
  if (!value || typeof value !== 'object') return false;
  const raw = value as Record<string, unknown>;
  return (
    ['x', 'y', 'width', 'height'].every(
      (key) => typeof raw[key] === 'number' && Number.isFinite(raw[key]),
    ) && typeof raw.alwaysOnTop === 'boolean'
  );
}

function isSatelliteStateKey(key: string): boolean {
  return (
    key.length > 0 &&
    key.length <= MAX_STATE_KEY_LENGTH &&
    key !== '__proto__' &&
    key !== 'constructor' &&
    key !== 'prototype'
  );
}

export function readSatelliteWindowState(statePath: string): Record<string, StoredSatelliteWindow> {
  try {
    const raw = JSON.parse(fs.readFileSync(statePath, 'utf-8')) as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const state: Record<string, StoredSatelliteWindow> = {};
    for (const [key, entry] of Object.entries(raw as Record<string, unknown>)) {
      if (!isSatelliteStateKey(key) || !isStoredSatelliteWindow(entry)) continue;
      state[key] = entry;
    }
    return state;
  } catch (e: unknown) {
    console.debug(
      '[main/ipc/satelliteWindowHost] catch:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
    return {};
  }
}

export function writeSatelliteWindowState(
  statePath: string,
  state: Record<string, StoredSatelliteWindow>,
): void {
  try {
    fs.writeFileSync(statePath, JSON.stringify(state), 'utf-8');
  } catch (e: unknown) {
    console.warn(
      'mcL0164 [satellite-window] window state save failed:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
  }
}

export function isSatelliteOnScreen(bounds: StoredSatelliteWindow): boolean {
  return screen.getAllDisplays().some(({ workArea }) => {
    return (
      bounds.x < workArea.x + workArea.width &&
      bounds.x + bounds.width > workArea.x &&
      bounds.y < workArea.y + workArea.height &&
      bounds.y + bounds.height > workArea.y
    );
  });
}

export function createSatelliteBrowserWindow(
  options: SatelliteBrowserWindowOptions,
): BrowserWindow {
  const { bounds } = options;
  const window = new BrowserWindow({
    width: bounds?.width ?? DEFAULT_WIDTH,
    height: bounds?.height ?? DEFAULT_HEIGHT,
    x: bounds?.x,
    y: bounds?.y,
    minWidth: 480,
    minHeight: 360,
    title: options.title,
    icon: options.iconPath,
    show: false,
    autoHideMenuBar: true,
    alwaysOnTop: options.alwaysOnTop,
    webPreferences: {
      preload: options.preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
      spellcheck: false,
    },
  });
  attachWindowContextMenu(window);
  window.once('ready-to-show', () => {
    if (!window.isDestroyed()) window.show();
  });
  return window;
}

/** The page never navigates. Links go to the system browser. */
export function attachSatelliteNavigationGuards(
  window: BrowserWindow,
  pageUrl: string,
  openExternal: (currentUrl: string, targetUrl: string) => boolean,
): void {
  window.webContents.setWindowOpenHandler(({ url: target }) => {
    openExternal(pageUrl, target);
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', (event, target) => {
    event.preventDefault();
    openExternal(pageUrl, target);
  });
  window.webContents.on('will-frame-navigate', (event) => {
    if (!event.isMainFrame) event.preventDefault();
  });
  window.webContents.on('will-redirect', (event) => {
    event.preventDefault();
  });
}

/**
 * Close satellite windows when the main window closes or its renderer reloads.
 * In-page navigations are ignored so a hash change does not tear the pop-outs down.
 */
export function watchMainWindowForSatellites(
  main: BrowserWindow,
  closeAll: () => void,
  watched: WeakSet<BrowserWindow>,
): void {
  if (watched.has(main)) return;
  watched.add(main);
  main.once('closed', closeAll);
  main.webContents.on(
    'did-start-navigation',
    (details: Event<WebContentsDidStartNavigationEventParams>) => {
      if (details.isMainFrame && !details.isSameDocument) closeAll();
    },
  );
}
