// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({
  resolveSatellitePageUrl: vi.fn(),
  readSatelliteWindowState: vi.fn(),
  writeSatelliteWindowState: vi.fn(),
  isSatelliteOnScreen: vi.fn(() => true),
  createSatelliteBrowserWindow: vi.fn(),
  attachSatelliteNavigationGuards: vi.fn(),
  watchMainWindowForSatellites: vi.fn(),
}));
vi.mock('./satelliteWindowHost', () => host);
const electronMock = vi.hoisted(() => ({
  ipcMain: {} as {
    handle: (channel: string, fn: (...args: unknown[]) => unknown) => unknown;
    on: (channel: string, fn: (...args: unknown[]) => void) => unknown;
  },
}));
vi.mock('electron', () => ({ ipcMain: electronMock.ipcMain }));
vi.mock('../sanitize-log-message', () => ({ sanitizeLogMessage: (v: unknown) => String(v) }));

import { registerSatellitePanelHandlers } from './satellite-panel-handlers';

interface FakeWindow {
  id: number;
  isDestroyed: ReturnType<typeof vi.fn>;
  isMinimized: ReturnType<typeof vi.fn>;
  restore: ReturnType<typeof vi.fn>;
  show: ReturnType<typeof vi.fn>;
  focus: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  destroy: ReturnType<typeof vi.fn>;
  setAlwaysOnTop: ReturnType<typeof vi.fn>;
  getNormalBounds: ReturnType<typeof vi.fn>;
  loadURL: ReturnType<typeof vi.fn>;
  on: ReturnType<typeof vi.fn>;
  listeners: Map<string, () => void>;
  webContents: {
    id: number;
    isDestroyed: ReturnType<typeof vi.fn>;
    getURL: ReturnType<typeof vi.fn>;
    send: ReturnType<typeof vi.fn>;
  };
}

function makeWindow(id: number, url = 'http://localhost:5173/app.html'): FakeWindow {
  const listeners = new Map<string, () => void>();
  const win: FakeWindow = {
    id,
    isDestroyed: vi.fn(() => false),
    isMinimized: vi.fn(() => false),
    restore: vi.fn(),
    show: vi.fn(),
    focus: vi.fn(),
    close: vi.fn(),
    destroy: vi.fn(),
    setAlwaysOnTop: vi.fn(),
    getNormalBounds: vi.fn(() => ({ x: 1, y: 2, width: 800, height: 600 })),
    loadURL: vi.fn(() => Promise.resolve()),
    on: vi.fn((event: string, cb: () => void) => {
      listeners.set(event, cb);
    }),
    listeners,
    webContents: {
      id,
      isDestroyed: vi.fn(() => false),
      getURL: vi.fn(() => url),
      send: vi.fn(),
    },
  };
  return win;
}

function harness() {
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const listeners = new Map<string, (...args: unknown[]) => void>();
  const ipcMain = {
    handle: vi.fn((channel: string, fn: (...args: unknown[]) => unknown) => {
      handlers.set(channel, fn);
    }),
    on: vi.fn((channel: string, fn: (...args: unknown[]) => void) => {
      listeners.set(channel, fn);
    }),
  };
  electronMock.ipcMain.handle = ipcMain.handle;
  electronMock.ipcMain.on = ipcMain.on;
  const mainWindow = makeWindow(1);
  const validateIpcSender = vi.fn(() => true);
  const deps = {
    getMainWindow: () => mainWindow as never,
    preloadPath: '/preload.js',
    iconPath: '/icon.png',
    statePath: '/state.json',
    allowDevServer: true,
    openExternal: vi.fn(() => true),
    validateIpcSender,
  };
  registerSatellitePanelHandlers(deps);
  const mainEvent = { sender: mainWindow.webContents };
  const invoke = (channel: string, event: unknown, ...args: unknown[]) =>
    handlers.get(channel)!(event, ...args);
  const invokeAsync = (channel: string, event: unknown, ...args: unknown[]) =>
    Promise.resolve().then(() => handlers.get(channel)!(event, ...args));
  const emit = (channel: string, event: unknown, ...args: unknown[]) => {
    listeners.get(channel)!(event, ...args);
  };
  return {
    ipcMain,
    handlers,
    listeners,
    mainWindow,
    validateIpcSender,
    deps,
    invoke,
    invokeAsync,
    emit,
    mainEvent,
  };
}

let createdWindows: FakeWindow[];

function openPopout(h: ReturnType<typeof harness>, slot = 'chat:meshtastic'): FakeWindow {
  h.invoke('satellitePanel:open', h.mainEvent, slot);
  return createdWindows.at(-1)!;
}

beforeEach(() => {
  vi.clearAllMocks();
  createdWindows = [];
  host.resolveSatellitePageUrl.mockReturnValue(
    'app://mesh/satellite-panel.html?slot=chat:meshtastic',
  );
  host.readSatelliteWindowState.mockReturnValue({});
  host.isSatelliteOnScreen.mockReturnValue(true);
  host.createSatelliteBrowserWindow.mockImplementation(() => {
    const win = makeWindow(2 + createdWindows.length);
    createdWindows.push(win);
    return win;
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('satellite panel window roles', () => {
  it('rejects unauthorized main-window calls and creates pop-outs with state, guards, and load handling', () => {
    const h = harness();
    const event = h.mainEvent;
    expect(() =>
      h.invoke('satellitePanel:open', { sender: { id: 99 } }, 'chat:meshtastic'),
    ).toThrow('unauthorized sender');
    expect(() => h.invoke('satellitePanel:open', event, 'bad-slot')).toThrow('invalid slot');

    host.readSatelliteWindowState.mockReturnValueOnce({
      'chat:meshtastic': { x: 1, y: 2, width: 800, height: 600, alwaysOnTop: true },
    });
    const win = openPopout(h);
    expect(host.createSatelliteBrowserWindow).toHaveBeenCalledWith(
      expect.objectContaining({ bounds: expect.any(Object), alwaysOnTop: true }),
    );
    expect(host.attachSatelliteNavigationGuards).toHaveBeenCalledWith(
      win,
      expect.any(String),
      h.deps.openExternal,
    );
    expect(host.watchMainWindowForSatellites).toHaveBeenCalledWith(
      h.mainWindow,
      expect.any(Function),
      expect.anything(),
    );
    expect(h.mainWindow.webContents.send).toHaveBeenCalledWith('satellitePanel:state', {
      slot: 'chat:meshtastic',
      open: true,
      ready: false,
    });

    // Re-opening focuses the existing window instead of creating another.
    win.isMinimized.mockReturnValueOnce(true);
    h.invoke('satellitePanel:open', event, 'chat:meshtastic');
    expect(win.restore).toHaveBeenCalled();
    expect(win.show).toHaveBeenCalled();
    expect(win.focus).toHaveBeenCalled();
    expect(createdWindows).toHaveLength(1);

    // A destroyed existing window is replaced.
    win.isDestroyed.mockReturnValueOnce(true);
    h.invoke('satellitePanel:open', event, 'chat:meshtastic');
    expect(createdWindows).toHaveLength(2);

    // close and getOpen only act on live pop-outs.
    h.invoke('satellitePanel:close', event, 'chat:meshtastic');
    expect(createdWindows[1].close).toHaveBeenCalled();
    expect(h.invoke('satellitePanel:getOpen', event)).toEqual(['chat:meshtastic']);
    createdWindows[1].isDestroyed.mockReturnValue(true);
    expect(h.invoke('satellitePanel:getOpen', event)).toEqual([]);
    expect(() => h.invoke('satellitePanel:close', event, 'bad')).toThrow('invalid slot');
    expect(() =>
      h.invoke('satellitePanel:close', { sender: { id: 9 } }, 'chat:meshtastic'),
    ).toThrow('unauthorized sender');
  });

  it('handles unavailable URL, missing main window, load failure, window lifecycle, and always-on-top', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const h = harness();
    host.resolveSatellitePageUrl.mockReturnValueOnce(null);
    h.invoke('satellitePanel:open', h.mainEvent, 'chat:meshtastic');
    expect(host.createSatelliteBrowserWindow).not.toHaveBeenCalled();

    host.createSatelliteBrowserWindow.mockImplementationOnce(() => {
      const win = makeWindow(50);
      win.loadURL.mockRejectedValueOnce(new Error('load boom'));
      createdWindows.push(win);
      return win;
    });
    const failing = openPopout(h);
    await vi.waitFor(() => {
      expect(failing.destroy).toHaveBeenCalled();
    });
    expect(errorSpy).toHaveBeenCalledWith(
      'mcL1618 [satellite-panel] pop-out load failed:',
      'load boom',
    );

    const win = openPopout(h);
    win.isMinimized.mockReturnValue(true);
    win.listeners.get('close')!();
    expect(host.writeSatelliteWindowState).toHaveBeenCalledWith('/state.json', {
      'chat:meshtastic': { x: 1, y: 2, width: 800, height: 600, alwaysOnTop: false },
    });
    win.listeners.get('closed')!();
    expect(h.mainWindow.webContents.send).toHaveBeenLastCalledWith('satellitePanel:state', {
      slot: 'chat:meshtastic',
      open: false,
      ready: false,
    });

    const fresh = openPopout(h);
    fresh.isDestroyed.mockReturnValue(false);
    const popEvent = { sender: fresh.webContents };
    expect(() => h.invoke('satellitePanel:setAlwaysOnTop', popEvent, 'yes')).toThrow(
      'invalid value',
    );
    expect(h.invoke('satellitePanel:setAlwaysOnTop', popEvent, true)).toBe(true);
    expect(fresh.setAlwaysOnTop).toHaveBeenCalledWith(true);
    expect(() =>
      h.invoke('satellitePanel:setAlwaysOnTop', { sender: win.webContents }, true),
    ).toThrow('unauthorized sender');
    expect(() =>
      h.invoke('satellitePanel:setAlwaysOnTop', { sender: h.mainWindow.webContents }, true),
    ).toThrow('unauthorized sender');
    h.invoke('satellitePanel:dock', popEvent);
    expect(fresh.close).toHaveBeenCalled();
    expect(() => h.invoke('satellitePanel:dock', h.mainEvent)).toThrow('unauthorized sender');
    errorSpy.mockRestore();
  });
});

describe('satellite panel relay and command acknowledgements', () => {
  it('relays ready snapshots and validates publish/init senders', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const h = harness();
    const win = openPopout(h);
    const popEvent = { sender: win.webContents };

    h.emit('satellitePanel:publish', { sender: { id: 9 } }, 'chat:meshtastic', {});
    expect(warn).toHaveBeenCalledWith('mcL1619 [IPC] satellitePanel:publish: unauthorized sender');
    h.emit('satellitePanel:publish', h.mainEvent, 'bad', {});
    h.emit('satellitePanel:publish', h.mainEvent, 'chat:meshtastic', null);
    h.emit('satellitePanel:publish', h.mainEvent, 'chat:meshtastic', []);
    h.emit('satellitePanel:publish', h.mainEvent, 'chat:meshtastic', {
      blob: 'x'.repeat(2 * 1024 * 1024),
    });
    expect(warn).toHaveBeenCalledWith('mcL1620 [IPC] satellitePanel:publish: snapshot exceeds 2MB');
    expect(win.webContents.send).not.toHaveBeenCalled();

    h.emit('satellitePanel:publish', h.mainEvent, 'chat:meshtastic', { hello: 1 });
    expect(win.webContents.send).not.toHaveBeenCalled();

    expect(h.invoke('satellitePanel:init', popEvent)).toEqual({
      slot: 'chat:meshtastic',
      alwaysOnTop: false,
    });
    expect(h.mainWindow.webContents.send).toHaveBeenCalledWith('satellitePanel:state', {
      slot: 'chat:meshtastic',
      open: true,
      ready: true,
    });
    h.emit('satellitePanel:publish', h.mainEvent, 'chat:meshtastic', { hello: 1 });
    expect(win.webContents.send).toHaveBeenCalledWith('satellitePanel:snapshot', { hello: 1 });
    expect(h.invoke('satellitePanel:init', { sender: win.webContents, ignored: true })).toEqual({
      slot: 'chat:meshtastic',
      alwaysOnTop: false,
    });
    expect(h.invoke('satellitePanel:init', { sender: { id: 77 } })).toBeNull();
    expect(h.invoke('satellitePanel:init', h.mainEvent)).toBeNull();
    warn.mockRestore();
  });

  it('relays commands, focuses the main window for focus commands, and blocks invalid or unauthorized events', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const h = harness();
    const win = openPopout(h);
    const popEvent = { sender: win.webContents };
    win.webContents.send.mockClear();
    h.mainWindow.webContents.send.mockClear();

    h.emit('satellitePanel:command', { sender: { id: 99 } }, { type: 'selectNode' });
    expect(warn).toHaveBeenCalledWith('mcL1621 [IPC] satellitePanel:command: unauthorized sender');
    h.emit('satellitePanel:command', popEvent, { type: 'bad type' });
    expect(warn).toHaveBeenCalledWith('mcL1622 [IPC] satellitePanel:command: rejected');
    expect(h.mainWindow.webContents.send).not.toHaveBeenCalled();

    h.emit('satellitePanel:command', popEvent, { type: 'selectNode', payload: { nodeId: 1 } });
    expect(h.mainWindow.webContents.send).toHaveBeenCalledWith('satellitePanel:command', {
      slot: 'chat:meshtastic',
      command: { type: 'selectNode', payload: { nodeId: 1 } },
    });
    h.mainWindow.isMinimized.mockReturnValueOnce(true);
    h.emit('satellitePanel:command', popEvent, { type: 'selectNode' });
    expect(h.mainWindow.restore).toHaveBeenCalled();
    expect(h.mainWindow.show).toHaveBeenCalled();
    expect(h.mainWindow.focus).toHaveBeenCalled();

    h.mainWindow.isDestroyed.mockReturnValueOnce(true);
    h.emit('satellitePanel:command', popEvent, { type: 'selectNode' });
    h.mainWindow.isDestroyed.mockReturnValue(false);
    h.mainWindow.webContents.isDestroyed.mockReturnValueOnce(true);
    h.emit('satellitePanel:command', popEvent, { type: 'selectNode' });
    h.mainWindow.webContents.isDestroyed.mockReturnValue(false);

    // Main window gets destroyed: relay returns false.
    h.deps.getMainWindow = () => null as never;
    h.emit('satellitePanel:command', popEvent, { type: 'selectNode' });
    expect(h.mainWindow.webContents.send).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });

  it('correlates commandWithAck requests with commandAck replies and rejects bad requests', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const h = harness();
    const win = openPopout(h);
    const popEvent = { sender: win.webContents };
    await expect(
      h.invokeAsync('satellitePanel:commandWithAck', { sender: { id: 9 } }, { type: 'selectNode' }),
    ).rejects.toThrow('unauthorized sender');
    await expect(
      h.invokeAsync('satellitePanel:commandWithAck', popEvent, { type: 'bad type' }),
    ).rejects.toThrow('rejected');
    await expect(
      h.invokeAsync('satellitePanel:commandWithAck', popEvent, {
        type: 'selectNode',
        payload: {},
      }),
    ).rejects.toThrow('missing requestId');

    const pending = h.invoke('satellitePanel:commandWithAck', popEvent, {
      type: 'selectNode',
      payload: { requestId: 'request-good-1' },
    }) as Promise<{ ok: boolean }>;
    expect(h.mainWindow.webContents.send).toHaveBeenCalledWith('satellitePanel:command', {
      slot: 'chat:meshtastic',
      command: { type: 'selectNode', payload: { requestId: 'request-good-1' } },
    });
    await expect(
      h.invokeAsync('satellitePanel:commandWithAck', popEvent, {
        type: 'selectNode',
        payload: { requestId: 'request-good-1' },
      }),
    ).rejects.toThrow('duplicate');

    h.emit(
      'satellitePanel:commandAck',
      { sender: { id: 9 } },
      { requestId: 'request-good-1', ok: true },
    );
    expect(warn).toHaveBeenCalledWith(
      'mcL1635 [IPC] satellitePanel:commandAck: unauthorized sender',
    );
    h.emit('satellitePanel:commandAck', h.mainEvent, null);
    expect(warn).toHaveBeenCalledWith('mcL1636 [IPC] satellitePanel:commandAck: rejected');
    h.emit('satellitePanel:commandAck', h.mainEvent, { requestId: 'unknown-req', ok: true });
    h.emit('satellitePanel:commandAck', h.mainEvent, {
      requestId: 'request-good-1',
      ok: false,
      error: 'nope',
    });
    await expect(pending).resolves.toEqual({ ok: false, error: 'nope' });

    h.deps.getMainWindow = () => null as never;
    await expect(
      h.invokeAsync('satellitePanel:commandWithAck', popEvent, {
        type: 'selectNode',
        payload: { requestId: 'request-offline-1' },
      }),
    ).rejects.toThrow('main unavailable');
    warn.mockRestore();
  });

  it('times out a pending commandWithAck when the main window never replies', async () => {
    vi.useFakeTimers();
    const h = harness();
    const win = openPopout(h);
    const pending = h.invoke(
      'satellitePanel:commandWithAck',
      { sender: win.webContents },
      {
        type: 'selectNode',
        payload: { requestId: 'request-timeout-1' },
      },
    ) as Promise<{ ok: boolean }>;
    const rejection = expect(pending).rejects.toThrow('timeout');
    await vi.advanceTimersByTimeAsync(15_000);
    await rejection;
  });
});
