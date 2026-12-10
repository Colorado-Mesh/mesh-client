// @vitest-environment node
import { EventEmitter } from 'node:events';
import { runInNewContext } from 'node:vm';

import { readFileSync } from 'fs';
import { join, resolve } from 'path';
import { transpileModule } from 'typescript';
import { pathToFileURL } from 'url';
import { describe, expect, it, vi } from 'vitest';

import { resolveWindowCloseAction } from '../shared/closeToTray';
import { RENDERER_INDEX_URL } from '../shared/rendererOrigin';
import { isAllowedRendererNavigation } from './rendererNavigationPolicy';

const INDEX_SOURCE = readFileSync(join(__dirname, 'index.ts'), 'utf-8');

// ─── BrowserWindow creation ───────────────────────────────────────────────────

describe('BrowserWindow creation', () => {
  it('creates a BrowserWindow with a preload script via path.join', () => {
    // The preload path must be constructed via path.join (not a string literal)
    // to ensure it resolves correctly in both dev and packaged builds.
    expect(INDEX_SOURCE).toContain("preload: path.join(__dirname, '../preload/index.js')");
  });

  it('sets minimum window dimensions', () => {
    expect(INDEX_SOURCE).toContain('minWidth: 900');
    expect(INDEX_SOURCE).toContain('minHeight: 600');
  });

  it('wires window-state persistence through attachWindowStatePersistence', () => {
    // Behavioral coverage lives in windowState.test.ts (listeners before restore, close save).
    expect(INDEX_SOURCE).toContain('attachWindowStatePersistence(win,');
  });
});

describe('renderer origin recovery loads', () => {
  function rendererLoadHarness(platform: string, healthyAfterRepair: boolean) {
    const loads: string[] = [];
    let repairs = 0;
    const webContents = {
      session: {},
      getURL: () => loads.at(-1) ?? '',
      openDevTools: vi.fn(),
      executeJavaScript: vi.fn(() => Promise.resolve(loads.at(-1)?.startsWith('mesh-client:'))),
    };
    const loadURL = vi.fn((url: string) => {
      loads.push(url);
      return Promise.resolve();
    });
    const checkHealth = vi.fn((_options: unknown, _contents: unknown, allowRepair = true) => {
      if (loads.length > 1 && healthyAfterRepair) return Promise.resolve('healthy');
      if (!allowRepair) return Promise.resolve('failed');
      repairs++;
      return Promise.resolve('repaired');
    });
    const state = {
      __dirname,
      path: { join },
      pathToFileURL,
      process: { platform, env: {} },
      app: {
        isPackaged: true,
        getPath: () => '/test/profile',
        getVersion: () => 'test',
      },
      win: { isDestroyed: () => false, webContents, loadURL },
      trustedRendererUrl: '',
      RENDERER_INDEX_URL,
      OSM_HTTP_REFERRER: 'https://mesh-client.org/',
      resumePendingRendererStorageReset: vi.fn().mockResolvedValue(undefined),
      runWebStorageOriginMigration: vi.fn().mockResolvedValue('completed'),
      resolveRendererLoadUrl: vi.fn(() => ({
        source: 'custom-protocol',
        url: RENDERER_INDEX_URL,
        openDevTools: false,
      })),
      checkRendererOriginStorageHealth: checkHealth,
      sanitizeLogMessage: (message: string) => message,
      console: { debug: vi.fn() },
      // loadRenderer starts the main-owned sampler after a trusted app URL loads (#1358).
      rendererMemoryAutoSampler: { start: vi.fn(), stop: vi.fn() },
    };
    const start = INDEX_SOURCE.indexOf('const loadRenderer = async (beforeLoad?');
    const end = INDEX_SOURCE.indexOf('  reloadMainRenderer = loadRenderer;', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    // Run the real startup branch so removing its second probe or fallback breaks this test.
    const source = `(function () {
      ${INDEX_SOURCE.slice(start, end)}
      return loadRenderer;
    })()`;
    const runLoadRenderer = runInNewContext(transpileModule(source, {}).outputText, state) as (
      beforeLoad?: () => void,
    ) => Promise<void>;
    const loadRenderer = async (beforeLoad?: () => void) => {
      await runLoadRenderer(beforeLoad);
      await new Promise<void>((resolve) => setImmediate(resolve));
    };
    return { loadRenderer, loads, checkHealth, webContents, state, repairs: () => repairs };
  }

  it.each(['linux', 'darwin', 'win32'])(
    'falls back to file after one repair when the reloaded main document is unhealthy on %s',
    async (platform) => {
      const harness = rendererLoadHarness(platform, false);
      await harness.loadRenderer();
      const fileUrl = pathToFileURL(resolve(__dirname, '../../dist/renderer/index.html')).href;
      expect(harness.loads).toEqual([RENDERER_INDEX_URL, RENDERER_INDEX_URL, fileUrl]);
      expect(harness.state.trustedRendererUrl).toBe(fileUrl);
      expect(harness.checkHealth).toHaveBeenCalledTimes(2);
      expect(harness.checkHealth.mock.calls[0]).toHaveLength(2);
      expect(harness.checkHealth.mock.calls[1]).toEqual([
        expect.any(Object),
        harness.webContents,
        false,
      ]);
      expect(harness.repairs()).toBe(1);
      expect(harness.state.console.debug).toHaveBeenCalledWith(
        '[Startup] renderer load source:',
        'dist',
        'phase:',
        'health-failed',
        'crossOriginIsolated:',
        false,
      );
      expect(harness.state.rendererMemoryAutoSampler.stop).toHaveBeenCalledTimes(1);
      expect(harness.state.rendererMemoryAutoSampler.start).toHaveBeenCalledTimes(1);
    },
  );

  it.each(['linux', 'darwin', 'win32'])(
    'keeps the custom origin after the repaired main document verifies on %s',
    async (platform) => {
      const harness = rendererLoadHarness(platform, true);
      await harness.loadRenderer();
      expect(harness.loads).toEqual([RENDERER_INDEX_URL, RENDERER_INDEX_URL]);
      expect(harness.state.trustedRendererUrl).toBe(RENDERER_INDEX_URL);
      expect(harness.checkHealth).toHaveBeenCalledTimes(2);
      expect(harness.checkHealth.mock.calls[1]?.[2]).toBe(false);
      expect(harness.repairs()).toBe(1);
      expect(harness.state.console.debug).toHaveBeenCalledWith(
        '[Startup] renderer load source:',
        'custom-protocol',
        'phase:',
        'repaired',
        'crossOriginIsolated:',
        true,
      );
      expect(harness.state.rendererMemoryAutoSampler.stop).toHaveBeenCalledTimes(1);
      expect(harness.state.rendererMemoryAutoSampler.start).toHaveBeenCalledTimes(1);
    },
  );

  it.each(['failed', 'skipped'])(
    'reports the actual file-origin isolation state after migration %s',
    async (phase) => {
      const harness = rendererLoadHarness('darwin', true);
      const fileUrl = pathToFileURL(resolve(__dirname, '../../dist/renderer/index.html')).href;
      harness.state.runWebStorageOriginMigration.mockResolvedValue(phase);
      harness.state.resolveRendererLoadUrl.mockReturnValue({
        source: 'dist',
        url: fileUrl,
        openDevTools: false,
      });
      await harness.loadRenderer();
      expect(harness.loads).toEqual([fileUrl]);
      expect(harness.checkHealth).not.toHaveBeenCalled();
      expect(harness.state.console.debug).toHaveBeenCalledWith(
        '[Startup] renderer load source:',
        'dist',
        'phase:',
        phase,
        'crossOriginIsolated:',
        false,
      );
    },
  );

  it.each(['rejected', 'hung'])(
    'does not block startup or a following data reset on a %s isolation diagnostic',
    async (failure) => {
      const harness = rendererLoadHarness('darwin', true);
      if (failure === 'rejected')
        harness.webContents.executeJavaScript.mockRejectedValueOnce(
          new Error('Execution context was destroyed'),
        );
      else harness.webContents.executeJavaScript.mockReturnValueOnce(new Promise(() => {}));
      const rendererLoadPromise = harness.loadRenderer();
      const resetStarted = vi.fn();
      await rendererLoadPromise;
      resetStarted();
      expect(resetStarted).toHaveBeenCalledOnce();
      expect(harness.state.trustedRendererUrl).toBe(RENDERER_INDEX_URL);
      if (failure === 'rejected')
        expect(harness.state.console.debug).toHaveBeenCalledWith(
          '[Startup] renderer load source:',
          'custom-protocol',
          'phase:',
          'repaired',
          'crossOriginIsolated:',
          'unknown',
        );
    },
  );
});

// ─── app lifecycle handlers ───────────────────────────────────────────────────

/**
 * Return the braced body that follows `signature`, so a refactor that moves a
 * call out of a fixed character window does not fail a source contract.
 */
function extractBracedBody(source: string, signature: string): string {
  const signatureIdx = source.indexOf(signature);
  expect(signatureIdx).toBeGreaterThan(-1);
  const open = source.indexOf('{', signatureIdx);
  expect(open).toBeGreaterThan(-1);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(open, i + 1);
    }
  }
  return source.slice(open);
}

describe('app lifecycle handlers', () => {
  it("handles 'window-all-closed' to quit on non-darwin platforms", () => {
    const body = extractBracedBody(INDEX_SOURCE, "app.on('window-all-closed'");
    // Must check platform before quitting (darwin keeps the process alive)
    expect(body).toContain("process.platform !== 'darwin'");
    expect(body).toContain('app.quit()');
  });

  it("handles 'activate' to recreate the window when no windows exist", () => {
    expect(extractBracedBody(INDEX_SOURCE, "app.on('activate'")).toContain(
      'showOrCreateMainWindow()',
    );
    expect(extractBracedBody(INDEX_SOURCE, 'function showOrCreateMainWindow()')).toContain(
      'BrowserWindow.getAllWindows()',
    );
  });

  it("handles 'before-quit' for graceful shutdown", () => {
    expect(INDEX_SOURCE).toContain("app.on('before-quit'");
  });

  it('skips db IPC handlers quietly when SQLite is already closed', () => {
    expect(INDEX_SOURCE).toContain("from './db-ipc-lifecycle'");
    expect(INDEX_SOURCE).toContain('getDbForIpc(');
    expect(INDEX_SOURCE).toContain('finishDbIpcHandler');
  });
});

describe('window close-to-tray behaviour', () => {
  const closeHandlerBody = () => {
    const start = INDEX_SOURCE.indexOf("win.on('close', (event)");
    expect(start).toBeGreaterThan(-1);
    return INDEX_SOURCE.slice(start, start + 900);
  };

  it('routes the close decision through resolveWindowCloseAction', () => {
    const body = closeHandlerBody();
    expect(body).toContain('resolveWindowCloseAction({');
    expect(body).toContain('closeToTrayEnabled: readCloseToTrayEnabled()');
    expect(body).toContain('trayAvailable: tray !== null');
    expect(body).toContain('hasConnection: hasLiveConnection()');
  });

  function closeActionFor(flags: {
    meshcore?: boolean;
    sidecar?: boolean;
    meshtastic?: boolean;
    mqtt?: boolean;
  }): 'allow' | 'hide' | 'minimize' {
    const state = {
      process: { platform: 'linux' as const },
      resolveWindowCloseAction,
      isQuitting: false,
      meshtasticDeviceConnected: flags.meshtastic ?? false,
      meshcoreDeviceConnected: flags.meshcore ?? false,
      reticulumSidecarManager: flags.sidecar ? { getStatus: () => ({ running: true }) } : null,
      isAnyMqttConnected: () => flags.mqtt ?? false,
      readCloseToTrayEnabled: () => true,
      tray: {},
      console: { debug: vi.fn() },
    };
    const fnStart = INDEX_SOURCE.indexOf('function isReticulumSidecarRunning()');
    const fnEnd = INDEX_SOURCE.indexOf('let mainWindow: BrowserWindow | null = null;');
    const closeStart = INDEX_SOURCE.indexOf("win.on('close', (event)");
    const closeEnd = INDEX_SOURCE.indexOf("win.on('focus'", closeStart);
    expect(fnStart).toBeGreaterThan(-1);
    expect(fnEnd).toBeGreaterThan(fnStart);
    expect(closeStart).toBeGreaterThan(-1);
    const source = `(function (win) {
      ${INDEX_SOURCE.slice(fnStart, fnEnd)}
      ${INDEX_SOURCE.slice(closeStart, closeEnd)}
      return win;
    })`;
    const register = runInNewContext(transpileModule(source, {}).outputText, state) as (
      win: ReturnType<typeof createCloseWindow>,
    ) => ReturnType<typeof createCloseWindow>;
    const win = createCloseWindow();
    register(win);
    const event = { preventDefault: vi.fn() };
    win.emit('close', event);
    if (!event.preventDefault.mock.calls.length) return 'allow';
    if (win.hide.mock.calls.length) return 'hide';
    return 'minimize';
  }

  function createCloseWindow() {
    return Object.assign(new EventEmitter(), {
      hide: vi.fn(),
      minimize: vi.fn(),
    });
  }

  it('keeps the window when only MeshCore, or only the sidecar, is up', () => {
    expect(closeActionFor({ meshcore: true })).toBe('hide');
    expect(closeActionFor({ sidecar: true })).toBe('hide');
    expect(closeActionFor({})).toBe('allow');
  });

  it('hides to tray and keeps the minimize fallback', () => {
    const body = closeHandlerBody();
    expect(body).toContain("if (action === 'allow') return;");
    expect(body).toContain('event.preventDefault();');
    expect(body).toContain('win.hide();');
    expect(body).toContain('win.minimize();');
  });

  it('reads the closeToTray flag from SQLite app_settings', () => {
    const start = INDEX_SOURCE.indexOf('function readCloseToTrayEnabled()');
    expect(start).toBeGreaterThan(-1);
    const body = INDEX_SOURCE.slice(start, start + 700);
    expect(body).toContain('SELECT value FROM app_settings WHERE key = ?');
    expect(body).toContain('closeToTrayEnabledFromStored(row?.value)');
    expect(body).toContain('return true;');
  });

  it("allow-lists the 'closeToTray' app_settings key", () => {
    expect(INDEX_SOURCE).toContain("'closeToTray',");
  });
});

describe('Web Serial window ownership', () => {
  interface SerialPortMeta {
    displayName: string;
    portName: string;
    vendorId: string | number | undefined;
    productId: string | number | undefined;
  }

  function serialSelectionHarness(platform: string) {
    const session = new EventEmitter();
    const ipcHandlers = new Map<string, (...args: unknown[]) => void>();
    let timeoutHandler: (() => void) | null = null;
    const state = {
      process: { platform },
      resolveWindowCloseAction,
      isQuitting: false,
      hasLiveConnection: () => true,
      isAnyMqttConnected: () => false,
      readCloseToTrayEnabled: () => true,
      tray: {},
      trustedRendererUrl: 'mesh-client://renderer/index.html',
      isAllowedRendererNavigation,
      pendingSerialCallback: null as ((portId: string) => void) | null,
      pendingSerialSelectionTimer: null as ReturnType<typeof setTimeout> | null,
      lastSerialPortIds: new Set<string>(),
      lastSerialPortsById: new Map<string, SerialPortMeta>(),
      clearLastSerialPortDiscovery: () => {
        /* assigned below so free calls keep state refs after Map reassignment */
      },
      clearPendingSerialSelectionTimer: vi.fn(),
      SERIAL_PORT_SELECTION_TIMEOUT_MS: 120_000,
      setTimeout: vi.fn((cb: () => void) => {
        timeoutHandler = cb;
        return 1 as unknown as ReturnType<typeof setTimeout>;
      }),
      clearTimeout: vi.fn(),
      ipcMain: {
        on(channel: string, handler: (...args: unknown[]) => void) {
          ipcHandlers.set(channel, handler);
        },
      },
      validateIpcSender: () => true,
      sanitizeLogMessage: (message: string) => message,
      console: { debug: vi.fn(), warn: vi.fn() },
    };
    state.clearLastSerialPortDiscovery = () => {
      state.lastSerialPortIds.clear();
      state.lastSerialPortsById.clear();
    };
    const createWindow = () =>
      Object.assign(new EventEmitter(), {
        hide: vi.fn(),
        minimize: vi.fn(),
        isDestroyed: () => false,
        webContents: {
          session,
          mainFrame: { url: state.trustedRendererUrl },
          send: vi.fn(),
          isDestroyed: () => false,
        },
      });
    const start = INDEX_SOURCE.indexOf('// ─── Web Serial: Port Selection');
    const end = INDEX_SOURCE.indexOf("mainWindow.webContents.on('select-bluetooth-device'", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const closeStart = INDEX_SOURCE.indexOf("win.on('close', (event)");
    const closeEnd = INDEX_SOURCE.indexOf("win.on('focus'", closeStart);
    expect(closeStart).toBeGreaterThan(-1);
    expect(closeEnd).toBeGreaterThan(closeStart);
    // Execute the actual registration and close handlers without booting Electron.
    const source = `(function (win) {
      const mainWindow = win;
      ${INDEX_SOURCE.slice(start, end)}
      ${INDEX_SOURCE.slice(closeStart, closeEnd)}
    })`;
    const register = runInNewContext(transpileModule(source, {}).outputText, state) as (
      window: ReturnType<typeof createWindow>,
    ) => void;

    const ipcStart = INDEX_SOURCE.indexOf('// ─── IPC: Serial port selected by user');
    const ipcEnd = INDEX_SOURCE.indexOf(
      '// ─── IPC: Connection status tracking (module-scope',
      ipcStart,
    );
    expect(ipcStart).toBeGreaterThan(-1);
    expect(ipcEnd).toBeGreaterThan(ipcStart);
    runInNewContext(
      transpileModule(`(function () { ${INDEX_SOURCE.slice(ipcStart, ipcEnd)} })()`, {}).outputText,
      state,
    );

    const emitSerialIpc = (
      channel: 'serial-port-selected' | 'serial-port-cancelled',
      portId?: unknown,
    ) => {
      const handler = ipcHandlers.get(channel);
      expect(handler).toBeTypeOf('function');
      handler?.({}, portId);
    };
    const fireSelectionTimeout = () => {
      expect(timeoutHandler).toBeTypeOf('function');
      timeoutHandler?.();
    };
    return {
      session,
      state,
      createWindow,
      register,
      emitSerialIpc,
      fireSelectionTimeout,
    };
  }

  function startSerialSelection(
    harness: ReturnType<typeof serialSelectionHarness>,
    ports: {
      portId: string;
      displayName?: string;
      portName?: string;
      vendorId?: string | number;
      productId?: string | number;
    }[],
  ) {
    const window = harness.createWindow();
    harness.register(window);
    const callback = vi.fn();
    harness.session.emit(
      'select-serial-port',
      { preventDefault: vi.fn() },
      ports,
      window.webContents,
      callback,
    );
    return { window, callback };
  }

  it.each(['linux', 'darwin', 'win32'])(
    'only lets the reopened window own its chooser callback on %s',
    (platform) => {
      const harness = serialSelectionHarness(platform);
      const { session, state, createWindow, register, emitSerialIpc } = harness;
      const unrelatedListener = vi.fn();
      session.on('select-serial-port', unrelatedListener);
      const original = createWindow();
      const originalContents = original.webContents;
      register(original);
      expect(session.listenerCount('select-serial-port')).toBe(2);
      Object.defineProperty(original, 'webContents', {
        get: () => {
          throw new Error('Window has been destroyed');
        },
      });
      original.emit('closed');
      expect(session.listeners('select-serial-port')).toEqual([unrelatedListener]);

      const reopened = createWindow();
      register(reopened);
      const callback = vi.fn();
      const event = { preventDefault: vi.fn() };
      session.emit(
        'select-serial-port',
        event,
        [{ portId: 'new-window-port', portName: 'USB radio' }],
        reopened.webContents,
        callback,
      );
      expect(event.preventDefault).toHaveBeenCalledOnce();
      expect(callback).not.toHaveBeenCalled();
      expect(state.pendingSerialCallback).toBe(callback);
      emitSerialIpc('serial-port-selected', 'new-window-port');
      expect(callback).toHaveBeenCalledExactlyOnceWith('new-window-port');
      expect(originalContents.send).not.toHaveBeenCalled();
      expect(reopened.webContents.send).toHaveBeenCalledOnce();
      expect(unrelatedListener).toHaveBeenCalledOnce();
      reopened.emit('closed');
      expect(session.listeners('select-serial-port')).toEqual([unrelatedListener]);
    },
  );

  it.each(['linux', 'darwin', 'win32'])(
    'keeps selection working when closing hides the window to the tray on %s',
    (platform) => {
      const { session, state, createWindow, register } = serialSelectionHarness(platform);
      const window = createWindow();
      register(window);
      const closeEvent = { preventDefault: vi.fn() };
      window.emit('close', closeEvent);
      expect(closeEvent.preventDefault).toHaveBeenCalledOnce();
      expect(window.hide).toHaveBeenCalledOnce();
      expect(window.minimize).not.toHaveBeenCalled();
      expect(session.listenerCount('select-serial-port')).toBe(1);
      const callback = vi.fn();
      session.emit(
        'select-serial-port',
        { preventDefault: vi.fn() },
        [],
        window.webContents,
        callback,
      );
      expect(state.pendingSerialCallback).toBe(callback);
      expect(callback).not.toHaveBeenCalled();
    },
  );

  it.each(['linux', 'darwin', 'win32'])(
    'logs selected port metadata and clears discovery via serial-port-selected on %s',
    (platform) => {
      const harness = serialSelectionHarness(platform);
      const clearSpy = vi.spyOn(harness.state, 'clearLastSerialPortDiscovery');
      const { callback } = startSerialSelection(harness, [
        {
          portId: 'wio-port',
          displayName: 'Wio Tracker',
          portName: '/dev/ttyACM0',
          vendorId: '2886',
          productId: '0057',
        },
      ]);
      expect(harness.state.lastSerialPortsById.get('wio-port')).toEqual({
        displayName: 'Wio Tracker',
        portName: '/dev/ttyACM0',
        vendorId: '2886',
        productId: '0057',
      });

      harness.emitSerialIpc('serial-port-selected', 'wio-port');

      expect(callback).toHaveBeenCalledExactlyOnceWith('wio-port');
      expect(harness.state.console.debug).toHaveBeenCalledWith(
        '[IPC] serial-port-selected:',
        'wio-port',
        'Wio Tracker',
        '/dev/ttyACM0',
        'vid=2886',
        'pid=0057',
      );
      expect(clearSpy).toHaveBeenCalled();
      expect(harness.state.lastSerialPortIds.size).toBe(0);
      expect(harness.state.lastSerialPortsById.size).toBe(0);
      expect(harness.state.pendingSerialCallback).toBeNull();
    },
  );

  it.each(['linux', 'darwin', 'win32'])(
    'clears discovery maps on serial-port-cancelled on %s',
    (platform) => {
      const harness = serialSelectionHarness(platform);
      const clearSpy = vi.spyOn(harness.state, 'clearLastSerialPortDiscovery');
      const { callback } = startSerialSelection(harness, [
        { portId: 'busy-port', portName: '/dev/ttyUSB0', vendorId: 1, productId: 2 },
      ]);
      expect(harness.state.lastSerialPortsById.size).toBe(1);

      harness.emitSerialIpc('serial-port-cancelled');

      expect(callback).toHaveBeenCalledExactlyOnceWith('');
      expect(clearSpy).toHaveBeenCalled();
      expect(harness.state.lastSerialPortIds.size).toBe(0);
      expect(harness.state.lastSerialPortsById.size).toBe(0);
      expect(harness.state.pendingSerialCallback).toBeNull();
    },
  );

  it.each(['linux', 'darwin', 'win32'])(
    'clears discovery maps when serial selection times out on %s',
    (platform) => {
      const harness = serialSelectionHarness(platform);
      const clearSpy = vi.spyOn(harness.state, 'clearLastSerialPortDiscovery');
      const { callback } = startSerialSelection(harness, [
        { portId: 'stale-port', displayName: 'Stale', portName: '/dev/ttyACM1' },
      ]);
      expect(harness.state.lastSerialPortsById.size).toBe(1);

      harness.fireSelectionTimeout();

      expect(callback).toHaveBeenCalledExactlyOnceWith('');
      expect(harness.state.console.warn).toHaveBeenCalledWith(
        'mcL0062 [IPC] Serial port selection callback stale after timeout — auto-cancelling',
      );
      expect(clearSpy).toHaveBeenCalled();
      expect(harness.state.lastSerialPortIds.size).toBe(0);
      expect(harness.state.lastSerialPortsById.size).toBe(0);
      expect(harness.state.pendingSerialCallback).toBeNull();
    },
  );
});

// ─── Navigation security ──────────────────────────────────────────────────────

describe('navigation and window-open security', () => {
  it('registers a will-navigate handler', () => {
    expect(INDEX_SOURCE).toContain("on('will-navigate'");
  });

  it('calls event.preventDefault() in will-navigate when navigating externally', () => {
    const handlerIdx = INDEX_SOURCE.indexOf("on('will-navigate'");
    expect(handlerIdx).toBeGreaterThan(-1);
    const body = INDEX_SOURCE.slice(handlerIdx, handlerIdx + 350);
    expect(body).toContain('event.preventDefault()');
  });

  it('uses setWindowOpenHandler to intercept all window.open calls', () => {
    expect(INDEX_SOURCE).toContain('setWindowOpenHandler');
  });
});

describe('Linux Web Bluetooth device selection', () => {
  it('cancels Chromium select-bluetooth-device (LoRa BLE uses sidecar GATT)', () => {
    expect(INDEX_SOURCE).not.toContain("from './linuxWebBluetoothDeviceSelection'");
    expect(INDEX_SOURCE).not.toContain("from './linuxWebBluetoothCancelIpc'");
    expect(INDEX_SOURCE).not.toContain('linuxWebBluetoothDeviceSelection');
    expect(INDEX_SOURCE).not.toContain('beginOrMergeDiscovery');
    expect(INDEX_SOURCE).not.toContain('armStaleTimeout');
    expect(INDEX_SOURCE).not.toContain("ipcMain.on('bluetooth-device-selected'");
    expect(INDEX_SOURCE).not.toContain("ipcMain.handle('bluetooth-device-cancel'");
    expect(INDEX_SOURCE).not.toContain('bluetooth-devices-discovered');
    const handlerIdx = INDEX_SOURCE.indexOf("on('select-bluetooth-device'");
    expect(handlerIdx).toBeGreaterThan(-1);
    const body = INDEX_SOURCE.slice(handlerIdx, handlerIdx + 500);
    expect(body).toContain("callback('')");
    expect(body).toContain('Web BT LoRa removed');
  });

  it('enables Web Serial blink features without WebBluetooth', () => {
    expect(INDEX_SOURCE).toContain("appendSwitch('enable-blink-features', 'Serial')");
    expect(INDEX_SOURCE).not.toContain("'Serial,WebBluetooth'");
    expect(INDEX_SOURCE).not.toContain("appendSwitch('enable-features', 'WebBluetooth')");
  });

  it('disables Chromium out-of-process audio on win32 for WASAPI session reliability (#1487)', () => {
    const switchCall =
      "appendSwitch('disable-features', 'AudioServiceOutOfProcess,AudioServiceSandbox')";
    const switchIdx = INDEX_SOURCE.indexOf(switchCall);
    expect(switchIdx).toBeGreaterThan(-1);
    const guardIdx = INDEX_SOURCE.lastIndexOf("if (process.platform === 'win32')", switchIdx);
    expect(guardIdx).toBeGreaterThan(-1);
    const between = INDEX_SOURCE.slice(guardIdx, switchIdx);
    expect(between).not.toMatch(/^}/m);
  });
});

// ─── Session permission handlers ─────────────────────────────────────────────

describe('session permission handlers', () => {
  it('registers both setPermissionCheckHandler and setPermissionRequestHandler', () => {
    expect(INDEX_SOURCE).toContain('setPermissionCheckHandler');
    expect(INDEX_SOURCE).toContain('setPermissionRequestHandler');
  });

  it('does not call setPermissionCheckHandler with a blanket return true', () => {
    const checkIdx = INDEX_SOURCE.indexOf('setPermissionCheckHandler');
    expect(checkIdx).toBeGreaterThan(-1);
    const body = INDEX_SOURCE.slice(checkIdx, checkIdx + 300);
    // Blanket 'return true' inside the handler would grant all permissions
    expect(body).not.toMatch(/setPermissionCheckHandler[^{]*\{[^}]*return true/s);
  });
});

// ─── did-fail-load error handling ────────────────────────────────────────────

describe('renderer load error handling', () => {
  it("handles 'did-fail-load' on webContents", () => {
    expect(INDEX_SOURCE).toContain("on('did-fail-load'");
  });
});
