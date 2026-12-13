import {
  type BrowserWindow,
  ipcMain,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type WebContents,
} from 'electron';

import {
  isSatelliteJsonWithinLimit,
  parseSatellitePanelCommand,
  parseSatellitePanelCommandAck,
  parseSatellitePanelSlot,
  satelliteCommandRequestId,
  type SatellitePanelCommandAck,
  type SatellitePanelCommandEvent,
  type SatellitePanelInit,
  type SatellitePanelSlot,
  type SatellitePanelState,
} from '../../shared/satellitePanel';
import { MS_PER_SECOND } from '../../shared/timeConstants';
import { sanitizeLogMessage } from '../sanitize-log-message';
import {
  attachSatelliteNavigationGuards,
  createSatelliteBrowserWindow,
  isSatelliteOnScreen,
  readSatelliteWindowState,
  resolveSatellitePageUrl,
  watchMainWindowForSatellites,
  writeSatelliteWindowState,
} from './satelliteWindowHost';

export interface SatellitePanelWindowDeps {
  getMainWindow: () => BrowserWindow | null;
  preloadPath: string;
  iconPath?: string;
  /** JSON file holding each slot's pop-out bounds and keep-on-top choice. */
  statePath: string;
  /** Development builds load the renderer from the Vite server on localhost. */
  allowDevServer: boolean;
  /** Route external http(s) links to the system browser; returns true when it did. */
  openExternal: (currentUrl: string, targetUrl: string) => boolean;
  /**
   * Main-owned sender guard (includes session:clearData fence). Do not import
   * `validate-ipc-sender` in this sibling bundle — it would get a separate suspended set.
   */
  validateIpcSender: (event: IpcMainEvent | IpcMainInvokeEvent) => boolean;
}

interface PopOut {
  window: BrowserWindow;
  ready: boolean;
  alwaysOnTop: boolean;
}

const FOCUS_COMMANDS = new Set(['selectNode', 'selectPeer']);
const COMMAND_ACK_TIMEOUT_MS = 15 * MS_PER_SECOND;

interface PendingCommandAck {
  resolve: (value: SatellitePanelCommandAck) => void;
  reject: (reason: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * One pop-out window per panel slot. The main window owns radio and sidecar state and
 * publishes snapshots; main only relays them and the commands the pop-out sends back.
 * Ships as sibling `satellite-panel-handlers.js` (outside the measured main bundle).
 */
export function registerSatellitePanelHandlers(deps: SatellitePanelWindowDeps): void {
  const popOuts = new Map<SatellitePanelSlot, PopOut>();
  const pendingAcks = new Map<string, PendingCommandAck>();
  const watchedMainWindows = new WeakSet<BrowserWindow>();

  const mainContents = (): WebContents | null => {
    const main = deps.getMainWindow();
    return main && !main.isDestroyed() ? main.webContents : null;
  };
  const isFromMainWindow = (event: IpcMainEvent | IpcMainInvokeEvent): boolean =>
    deps.validateIpcSender(event) && event.sender.id === mainContents()?.id;
  const popOutOf = (
    event: IpcMainEvent | IpcMainInvokeEvent,
  ): [SatellitePanelSlot, PopOut] | null => {
    if (!deps.validateIpcSender(event)) return null;
    for (const [slot, entry] of popOuts) {
      if (!entry.window.isDestroyed() && entry.window.webContents.id === event.sender.id) {
        return [slot, entry];
      }
    }
    return null;
  };
  const notifyMain = (state: SatellitePanelState): void => {
    const main = deps.getMainWindow();
    if (main && !main.isDestroyed() && !main.webContents.isDestroyed()) {
      main.webContents.send('satellitePanel:state', state);
    }
  };
  const closeAll = (): void => {
    for (const { window } of popOuts.values()) if (!window.isDestroyed()) window.close();
  };
  const saveWindow = (slot: SatellitePanelSlot, entry: PopOut): void => {
    const state = readSatelliteWindowState(deps.statePath);
    state[slot] = { ...entry.window.getNormalBounds(), alwaysOnTop: entry.alwaysOnTop };
    writeSatelliteWindowState(deps.statePath, state);
  };
  const focusMain = (): void => {
    const main = deps.getMainWindow();
    if (!main || main.isDestroyed()) return;
    if (main.isMinimized()) main.restore();
    main.show();
    main.focus();
  };

  const create = (main: BrowserWindow, slot: SatellitePanelSlot) => {
    const url = resolveSatellitePageUrl(
      main.webContents.getURL(),
      'satellite-panel.html',
      { slot },
      deps.allowDevServer,
    );
    if (!url) {
      console.warn('mcL1617 [satellite-panel] pop-out is unavailable for this renderer origin');
      return;
    }
    const stored = readSatelliteWindowState(deps.statePath)[slot];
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
      alwaysOnTop: stored?.alwaysOnTop ?? false,
    };
    popOuts.set(slot, entry);
    attachSatelliteNavigationGuards(window, url, deps.openExternal);
    window.on('close', () => {
      saveWindow(slot, entry);
    });
    window.on('closed', () => {
      if (popOuts.get(slot)?.window !== window) return;
      popOuts.delete(slot);
      notifyMain({ slot, open: false, ready: false });
    });

    notifyMain({ slot, open: true, ready: false });
    window.loadURL(url).catch((e: unknown) => {
      console.error(
        'mcL1618 [satellite-panel] pop-out load failed:',
        sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );
      if (!window.isDestroyed()) window.destroy();
    });
  };

  ipcMain.handle('satellitePanel:open', (event, slot: unknown) => {
    if (!isFromMainWindow(event)) throw new Error('satellitePanel:open: unauthorized sender');
    const parsed = parseSatellitePanelSlot(slot);
    if (!parsed) throw new Error('satellitePanel:open: invalid slot');
    const main = deps.getMainWindow();
    if (!main || main.isDestroyed()) return;
    const existing = popOuts.get(parsed);
    if (existing && !existing.window.isDestroyed()) {
      if (existing.window.isMinimized()) existing.window.restore();
      existing.window.show();
      existing.window.focus();
      return;
    }
    watchMainWindowForSatellites(main, closeAll, watchedMainWindows);
    create(main, parsed);
  });

  ipcMain.handle('satellitePanel:close', (event, slot: unknown) => {
    if (!isFromMainWindow(event)) throw new Error('satellitePanel:close: unauthorized sender');
    const parsed = parseSatellitePanelSlot(slot);
    if (!parsed) throw new Error('satellitePanel:close: invalid slot');
    const entry = popOuts.get(parsed);
    if (entry && !entry.window.isDestroyed()) entry.window.close();
  });

  ipcMain.handle('satellitePanel:getOpen', (event) => {
    if (!isFromMainWindow(event)) throw new Error('satellitePanel:getOpen: unauthorized sender');
    return [...popOuts].filter(([, entry]) => !entry.window.isDestroyed()).map(([slot]) => slot);
  });

  ipcMain.on('satellitePanel:publish', (event, slot: unknown, snapshot: unknown) => {
    if (!isFromMainWindow(event)) {
      console.warn('mcL1619 [IPC] satellitePanel:publish: unauthorized sender');
      return;
    }
    const parsed = parseSatellitePanelSlot(slot);
    if (!parsed || !snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return;
    if (!isSatelliteJsonWithinLimit(snapshot)) {
      console.warn('mcL1620 [IPC] satellitePanel:publish: snapshot exceeds 2MB');
      return;
    }
    const entry = popOuts.get(parsed);
    if (entry?.ready && !entry.window.isDestroyed()) {
      entry.window.webContents.send('satellitePanel:snapshot', snapshot);
    }
  });

  ipcMain.handle('satellitePanel:init', (event): SatellitePanelInit | null => {
    const found = popOutOf(event);
    if (!found) return null;
    const [slot, entry] = found;
    entry.ready = true;
    notifyMain({ slot, open: true, ready: true });
    return { slot, alwaysOnTop: entry.alwaysOnTop };
  });

  const relaySatelliteCommand = (
    slot: SatellitePanelSlot,
    command: unknown,
    requestId: string | null,
  ): boolean => {
    const main = deps.getMainWindow();
    if (!main || main.isDestroyed()) return false;
    const parsed = parseSatellitePanelCommand(command);
    if (!parsed) {
      console.warn('mcL1622 [IPC] satellitePanel:command: rejected');
      return false;
    }
    if (FOCUS_COMMANDS.has(parsed.type)) focusMain();
    const relay: SatellitePanelCommandEvent = { slot, command: parsed };
    if (main.webContents.isDestroyed()) return false;
    main.webContents.send('satellitePanel:command', relay);
    if (requestId) return true;
    return true;
  };

  ipcMain.on('satellitePanel:command', (event, command: unknown) => {
    const found = popOutOf(event);
    if (!found) {
      console.warn('mcL1621 [IPC] satellitePanel:command: unauthorized sender');
      return;
    }
    void relaySatelliteCommand(found[0], command, null);
  });

  ipcMain.handle('satellitePanel:commandWithAck', (event, command: unknown) => {
    const found = popOutOf(event);
    if (!found) throw new Error('satellitePanel:commandWithAck: unauthorized sender');
    const parsed = parseSatellitePanelCommand(command);
    if (!parsed) throw new Error('satellitePanel:commandWithAck: rejected');
    const payload = parsed.payload;
    const requestId = satelliteCommandRequestId(
      payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : null,
    );
    if (!requestId) throw new Error('satellitePanel:commandWithAck: missing requestId');
    if (pendingAcks.has(requestId)) throw new Error('satellitePanel:commandWithAck: duplicate');
    return new Promise<SatellitePanelCommandAck>((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingAcks.delete(requestId);
        reject(new Error('satellitePanel:commandWithAck: timeout'));
      }, COMMAND_ACK_TIMEOUT_MS);
      pendingAcks.set(requestId, {
        resolve: (ack) => {
          resolve({ ok: ack.ok, error: ack.error });
        },
        reject,
        timer,
      });
      const ok = relaySatelliteCommand(found[0], command, requestId);
      if (!ok) {
        clearTimeout(timer);
        pendingAcks.delete(requestId);
        reject(new Error('satellitePanel:commandWithAck: main unavailable'));
      }
    });
  });

  ipcMain.on('satellitePanel:commandAck', (event, ack: unknown) => {
    if (!isFromMainWindow(event)) {
      console.warn('mcL1635 [IPC] satellitePanel:commandAck: unauthorized sender');
      return;
    }
    const parsed = parseSatellitePanelCommandAck(ack);
    if (!parsed) {
      console.warn('mcL1636 [IPC] satellitePanel:commandAck: rejected');
      return;
    }
    const pending = pendingAcks.get(parsed.requestId);
    if (!pending) return;
    clearTimeout(pending.timer);
    pendingAcks.delete(parsed.requestId);
    pending.resolve({ ok: parsed.ok, error: parsed.error });
  });

  ipcMain.handle('satellitePanel:setAlwaysOnTop', (event, value: unknown) => {
    const found = popOutOf(event);
    if (!found) throw new Error('satellitePanel:setAlwaysOnTop: unauthorized sender');
    if (typeof value !== 'boolean') throw new Error('satellitePanel:setAlwaysOnTop: invalid value');
    const [slot, entry] = found;
    entry.window.setAlwaysOnTop(value);
    entry.alwaysOnTop = value;
    saveWindow(slot, entry);
    return value;
  });

  ipcMain.handle('satellitePanel:dock', (event) => {
    const found = popOutOf(event);
    if (!found) throw new Error('satellitePanel:dock: unauthorized sender');
    found[1].window.close();
  });
}
