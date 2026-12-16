// @vitest-environment node
import type { IpcMainInvokeEvent } from 'electron';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { clearStorageData, clearCache, flushStorageData, fromPartition } = vi.hoisted(() => ({
  clearStorageData: vi.fn().mockResolvedValue(undefined),
  clearCache: vi.fn().mockResolvedValue(undefined),
  flushStorageData: vi.fn(),
  fromPartition: vi.fn(),
}));

vi.mock('electron', () => ({
  BrowserWindow: class {
    private destroyed = false;
    webContents = {
      on: vi.fn(),
      setWindowOpenHandler: vi.fn(),
    };
    on = vi.fn();
    once = vi.fn();
    isDestroyed = () => this.destroyed;
    isMinimized = vi.fn(() => false);
    restore = vi.fn();
    focus = vi.fn();
    loadURL = vi.fn();
    show = vi.fn();
    destroy = () => {
      this.destroyed = true;
    };
  },
  shell: { openExternal: vi.fn() },
  session: { fromPartition },
}));

import {
  clearWadameshConsoleSession,
  normalizeWadameshConsoleUrl,
  registerWadameshConsoleIpcHandlers,
  WADAMESH_CONSOLE_PARTITION,
} from './wadamesh-console';

describe('normalizeWadameshConsoleUrl', () => {
  it('defaults the console port and strips path/query/hash', () => {
    expect(normalizeWadameshConsoleUrl('http://192.168.1.193:8765/#settings')).toBe(
      'http://192.168.1.193:8765/',
    );
    expect(normalizeWadameshConsoleUrl('https://mesh.local')).toBe('https://mesh.local:8765/');
    expect(normalizeWadameshConsoleUrl('https://mesh.local:443')).toBe('https://mesh.local:443/');
  });

  it('rejects non-http schemes, credentials, and garbage', () => {
    expect(normalizeWadameshConsoleUrl('ws://192.168.1.193:8765')).toBeNull();
    expect(normalizeWadameshConsoleUrl('http://user:pass@192.168.1.193:8765')).toBeNull();
    expect(normalizeWadameshConsoleUrl('not a url')).toBeNull();
    expect(normalizeWadameshConsoleUrl(null)).toBeNull();
  });
});

describe('probe console IPC handler', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('parses /api/info capabilities and treats an all-off console as off', async () => {
    const handlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>();
    registerWadameshConsoleIpcHandlers(
      {
        handle(channel: string, fn: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown) {
          handlers.set(channel, fn);
        },
      },
      () => undefined,
    );
    const probe = handlers.get('wadamesh:probeConsole');
    expect(probe).toBeDefined();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            dashboard: true,
            mesh: true,
            screen: false,
            files: false,
            settings: true,
          }),
          { status: 200 },
        ),
      ),
    );
    const result = (await probe?.({} as IpcMainInvokeEvent, 'http://192.168.1.193:8765')) as {
      ok: boolean;
      tabs?: Record<string, boolean>;
    };
    expect(result.ok).toBe(true);
    expect(result.tabs).toEqual({
      dashboard: true,
      mesh: true,
      screen: false,
      files: false,
      settings: true,
    });
    expect(fetch).toHaveBeenCalledWith(
      'http://192.168.1.193:8765/api/info',
      expect.objectContaining({ method: 'GET', redirect: 'error' }),
    );
  });

  it('rejects oversized Content-Length before reading the probe body', async () => {
    const handlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>();
    registerWadameshConsoleIpcHandlers(
      {
        handle(channel: string, fn: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown) {
          handlers.set(channel, fn);
        },
      },
      () => undefined,
    );
    const read = vi.fn();
    const cancel = vi.fn();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-length': '4097' }),
        body: { getReader: () => ({ read, cancel }) },
      }),
    );
    const result = (await handlers.get('wadamesh:probeConsole')?.(
      {} as IpcMainInvokeEvent,
      'https://mesh.local:443',
    )) as { ok: boolean; error?: string };
    expect(result).toEqual({ ok: false, error: 'Console response was too large.' });
    expect(read).not.toHaveBeenCalled();
  });

  it('cancels a streamed probe body that exceeds the byte limit', async () => {
    const handlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>();
    registerWadameshConsoleIpcHandlers(
      {
        handle(channel: string, fn: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown) {
          handlers.set(channel, fn);
        },
      },
      () => undefined,
    );
    const chunk = new Uint8Array(2000);
    const cancel = vi.fn().mockResolvedValue(undefined);
    const read = vi
      .fn()
      .mockResolvedValueOnce({ done: false, value: chunk })
      .mockResolvedValueOnce({ done: false, value: chunk })
      .mockResolvedValueOnce({ done: false, value: chunk })
      .mockResolvedValueOnce({ done: true, value: undefined });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: new Headers(),
        body: { getReader: () => ({ read, cancel }) },
      }),
    );
    const result = (await handlers.get('wadamesh:probeConsole')?.(
      {} as IpcMainInvokeEvent,
      'https://mesh.local:443',
    )) as { ok: boolean; error?: string };
    expect(result).toEqual({ ok: false, error: 'Console response was too large.' });
    expect(read).toHaveBeenCalledTimes(3);
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});

describe('openConsole IPC handler', () => {
  it('installs fail-closed permission handlers on the console session before loading', () => {
    const setPermissionCheckHandler = vi.fn();
    const setPermissionRequestHandler = vi.fn();
    const setDevicePermissionHandler = vi.fn();
    fromPartition.mockReturnValue({
      clearStorageData,
      clearCache,
      flushStorageData,
      setPermissionCheckHandler,
      setPermissionRequestHandler,
      setDevicePermissionHandler,
    });
    const handlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>();
    registerWadameshConsoleIpcHandlers(
      {
        handle(channel: string, fn: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown) {
          handlers.set(channel, fn);
        },
      },
      () => undefined,
    );
    const open = handlers.get('wadamesh:openConsole');
    expect(open).toBeDefined();
    expect(open?.({} as IpcMainInvokeEvent, 'https://mesh.local:443/', 'settings')).toEqual({
      ok: true,
    });
    expect(fromPartition).toHaveBeenCalledWith(WADAMESH_CONSOLE_PARTITION);
    expect(setPermissionCheckHandler).toHaveBeenCalledTimes(1);
    expect(setPermissionRequestHandler).toHaveBeenCalledTimes(1);
    expect(setDevicePermissionHandler).toHaveBeenCalledTimes(1);
    const check = setPermissionCheckHandler.mock.calls[0]?.[0] as (...args: unknown[]) => boolean;
    expect(check({}, 'media', 'https://mesh.local', {})).toBe(false);
    const request = setPermissionRequestHandler.mock.calls[0]?.[0] as (...args: unknown[]) => void;
    const callback = vi.fn();
    request({}, 'media', callback, {});
    expect(callback).toHaveBeenCalledWith(false);
    const device = setDevicePermissionHandler.mock.calls[0]?.[0] as (...args: unknown[]) => boolean;
    expect(device({})).toBe(false);
  });
});

describe('clearWadameshConsoleSession', () => {
  it('clears cookies/cache in the persistent WADAMESH console partition', async () => {
    fromPartition.mockReturnValue({ clearStorageData, clearCache, flushStorageData });
    await clearWadameshConsoleSession();
    expect(fromPartition).toHaveBeenCalledWith(WADAMESH_CONSOLE_PARTITION);
    expect(clearStorageData).toHaveBeenCalledTimes(1);
    expect(clearCache).toHaveBeenCalledTimes(1);
    expect(flushStorageData).toHaveBeenCalledTimes(1);
  });
});
