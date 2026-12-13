import {
  type BrowserWindow,
  ipcMain,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type WebContents,
} from 'electron';

import {
  isLiveMapProtocol,
  type LiveMapProtocol,
  type LiveMapView,
  type LiveMapWindowInit,
  type LiveMapWindowState,
  parseLiveMapView,
} from '../../shared/liveMapWindow';
import { sanitizeLogMessage } from '../sanitize-log-message';
import { validateIpcSender } from '../validate-ipc-sender';
import {
  attachSatelliteNavigationGuards,
  createSatelliteBrowserWindow,
  isSatelliteOnScreen,
  readSatelliteWindowState,
  resolveSatellitePageUrl,
  type StoredSatelliteWindow,
  watchMainWindowForSatellites,
  writeSatelliteWindowState,
} from './satelliteWindowHost';

export interface LiveMapWindowDeps {
  getMainWindow: () => BrowserWindow | null;
  preloadPath: string;
  iconPath?: string;
  /** JSON file holding each protocol's pop-out bounds and keep-on-top choice. */
  statePath: string;
  /** Development builds load the renderer from the Vite server on localhost. */
  allowDevServer: boolean;
  /** Route external http(s) links to the system browser; returns true when it did. */
  openExternal: (currentUrl: string, targetUrl: string) => boolean;
}

export type StoredWindow = StoredSatelliteWindow;

export type StoredState = Partial<Record<LiveMapProtocol, StoredWindow>>;

interface PopOut {
  window: BrowserWindow;
  ready: boolean;
  view: LiveMapView | null;
  alwaysOnTop: boolean;
}

const LIVE_MAP_PROTOCOLS = ['meshtastic', 'meshcore', 'meshcom'] as const;
const MAX_NODE_ID = 0xffff_ffff;

/**
 * The pop-out page sits beside the page the main window loaded: the custom renderer origin,
 * the packaged file fallback, or the Vite server in development. Anything else is refused.
 */
export function liveMapWindowUrl(
  rendererUrl: string,
  protocol: LiveMapProtocol,
  allowDevServer: boolean,
): string | null {
  return resolveSatellitePageUrl(rendererUrl, 'live-map.html', { protocol }, allowDevServer);
}

export function readLiveMapWindowState(statePath: string): StoredState {
  const stored = readSatelliteWindowState(statePath);
  const state: StoredState = {};
  for (const protocol of LIVE_MAP_PROTOCOLS) {
    const entry = stored[protocol];
    if (entry) state[protocol] = entry;
  }
  return state;
}

function isNodeId(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= MAX_NODE_ID;
}

/**
 * One pop-out window per protocol. The main window owns radio state and publishes packet
 * snapshots; main only relays them. IPC goes through main rather than BroadcastChannel because
 * the packaged file:// fallback gives each page its own opaque origin, so a channel between
 * index.html and live-map.html would be silent there.
 */
export function registerLiveMapWindows(deps: LiveMapWindowDeps): void {
  const popOuts = new Map<LiveMapProtocol, PopOut>();
  const watchedMainWindows = new WeakSet<BrowserWindow>();

  const mainContents = (): WebContents | null => {
    const main = deps.getMainWindow();
    return main && !main.isDestroyed() ? main.webContents : null;
  };
  const isFromMainWindow = (event: IpcMainEvent | IpcMainInvokeEvent): boolean =>
    validateIpcSender(event) && event.sender.id === mainContents()?.id;
  const popOutOf = (event: IpcMainEvent | IpcMainInvokeEvent): [LiveMapProtocol, PopOut] | null => {
    if (!validateIpcSender(event)) return null;
    for (const [protocol, entry] of popOuts) {
      if (!entry.window.isDestroyed() && entry.window.webContents.id === event.sender.id)
        return [protocol, entry];
    }
    return null;
  };
  const notifyMain = (state: LiveMapWindowState): void => {
    const main = deps.getMainWindow();
    if (main && !main.isDestroyed() && !main.webContents.isDestroyed())
      main.webContents.send('liveMap:state', state);
  };
  const closeAll = (): void => {
    for (const { window } of popOuts.values()) if (!window.isDestroyed()) window.close();
  };
  const saveWindow = (protocol: LiveMapProtocol, entry: PopOut): void => {
    const state = readLiveMapWindowState(deps.statePath);
    // Normal bounds survive a maximized, minimized or full-screen close.
    state[protocol] = { ...entry.window.getNormalBounds(), alwaysOnTop: entry.alwaysOnTop };
    writeSatelliteWindowState(deps.statePath, state);
  };

  const create = (main: BrowserWindow, protocol: LiveMapProtocol, view: LiveMapView | null) => {
    const url = liveMapWindowUrl(main.webContents.getURL(), protocol, deps.allowDevServer);
    if (!url) {
      console.warn('mcL0165 [live-map] pop-out is unavailable for this renderer origin');
      return;
    }
    const stored = readLiveMapWindowState(deps.statePath)[protocol];
    const bounds = stored && isSatelliteOnScreen(stored) ? stored : null;
    const window = createSatelliteBrowserWindow({
      preloadPath: deps.preloadPath,
      iconPath: deps.iconPath,
      bounds,
      alwaysOnTop: stored?.alwaysOnTop ?? false,
      title: 'Mesh Client',
    });
    const entry: PopOut = {
      window,
      ready: false,
      view,
      alwaysOnTop: stored?.alwaysOnTop ?? false,
    };
    popOuts.set(protocol, entry);
    attachSatelliteNavigationGuards(window, url, deps.openExternal);
    window.on('close', () => {
      saveWindow(protocol, entry);
    });
    window.on('closed', () => {
      if (popOuts.get(protocol)?.window !== window) return;
      popOuts.delete(protocol);
      notifyMain({ protocol, open: false, ready: false, view: entry.view });
    });

    notifyMain({ protocol, open: true, ready: false, view: null });
    window.loadURL(url).catch((e: unknown) => {
      console.error(
        'mcL0166 [live-map] pop-out load failed:',
        sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );
      if (!window.isDestroyed()) window.destroy();
    });
  };

  ipcMain.handle('liveMap:open', (event, protocol: unknown, view: unknown) => {
    if (!isFromMainWindow(event)) throw new Error('liveMap:open: unauthorized sender');
    if (!isLiveMapProtocol(protocol)) throw new Error('liveMap:open: invalid protocol');
    const main = deps.getMainWindow();
    if (!main || main.isDestroyed()) return;
    const existing = popOuts.get(protocol);
    if (existing && !existing.window.isDestroyed()) {
      if (existing.window.isMinimized()) existing.window.restore();
      existing.window.show();
      existing.window.focus();
      // A null view only focuses the window. Replacing entry.view would push the last
      // docked position over a map the user has since moved, and would clear the view
      // returned when the pop-out closes.
      const parsed = parseLiveMapView(view);
      if (parsed) {
        existing.view = parsed;
        if (existing.ready) {
          existing.window.webContents.send('liveMap:applyView', parsed);
        }
      }
      return;
    }
    watchMainWindowForSatellites(main, closeAll, watchedMainWindows);
    create(main, protocol, parseLiveMapView(view));
  });

  ipcMain.handle('liveMap:close', (event, protocol: unknown) => {
    if (!isFromMainWindow(event)) throw new Error('liveMap:close: unauthorized sender');
    if (!isLiveMapProtocol(protocol)) throw new Error('liveMap:close: invalid protocol');
    const entry = popOuts.get(protocol);
    if (entry && !entry.window.isDestroyed()) entry.window.close();
  });

  ipcMain.handle('liveMap:getOpen', (event) => {
    if (!isFromMainWindow(event)) throw new Error('liveMap:getOpen: unauthorized sender');
    return [...popOuts]
      .filter(([, entry]) => !entry.window.isDestroyed())
      .map(([protocol]) => protocol);
  });

  ipcMain.on('liveMap:publish', (event, protocol: unknown, snapshot: unknown) => {
    if (!isFromMainWindow(event)) {
      console.warn('mcL0167 [IPC] liveMap:publish: unauthorized sender');
      return;
    }
    if (!isLiveMapProtocol(protocol) || !snapshot || typeof snapshot !== 'object') return;
    const entry = popOuts.get(protocol);
    if (entry?.ready && !entry.window.isDestroyed())
      entry.window.webContents.send('liveMap:snapshot', snapshot);
  });

  ipcMain.handle('liveMap:init', (event): LiveMapWindowInit | null => {
    const found = popOutOf(event);
    if (!found) return null;
    const [protocol, entry] = found;
    entry.ready = true;
    notifyMain({ protocol, open: true, ready: true, view: null });
    return { protocol, view: entry.view, alwaysOnTop: entry.alwaysOnTop };
  });

  ipcMain.on('liveMap:reportView', (event, view: unknown) => {
    const found = popOutOf(event);
    if (!found) return;
    const parsed = parseLiveMapView(view);
    if (parsed) found[1].view = parsed;
  });

  ipcMain.on('liveMap:selectNode', (event, nodeId: unknown) => {
    const found = popOutOf(event);
    const main = deps.getMainWindow();
    if (!found || !isNodeId(nodeId) || !main || main.isDestroyed()) return;
    if (main.isMinimized()) main.restore();
    main.show();
    main.focus();
    main.webContents.send('liveMap:nodeSelected', { protocol: found[0], nodeId });
  });

  ipcMain.handle('liveMap:setAlwaysOnTop', (event, value: unknown) => {
    const found = popOutOf(event);
    if (!found) throw new Error('liveMap:setAlwaysOnTop: unauthorized sender');
    if (typeof value !== 'boolean') throw new Error('liveMap:setAlwaysOnTop: invalid value');
    const [protocol, entry] = found;
    entry.window.setAlwaysOnTop(value);
    entry.alwaysOnTop = value;
    saveWindow(protocol, entry);
    return value;
  });

  ipcMain.handle('liveMap:dock', (event) => {
    const found = popOutOf(event);
    if (!found) throw new Error('liveMap:dock: unauthorized sender');
    found[1].window.close();
  });
}
