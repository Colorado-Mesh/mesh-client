// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const browserWindows = vi.hoisted(() => [] as Record<string, unknown>[]);
const consoleSession = vi.hoisted(() => ({
  clearStorageData: vi.fn(() => Promise.resolve()),
  clearCache: vi.fn(() => Promise.resolve()),
  flushStorageData: vi.fn(),
}));
const fromPartition = vi.hoisted(() => vi.fn(() => consoleSession));

vi.mock('electron', () => ({
  BrowserWindow: {
    getAllWindows: vi.fn(() => browserWindows),
  },
  session: { fromPartition },
}));

import { registerEnvironmentTelemetryIpcFallbackHandlers } from './environment-telemetry-handlers-fallback';

function collector() {
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const listeners = new Map<string, (...args: unknown[]) => void>();
  const ipcMain = {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      handlers.set(channel, handler);
    }),
    on: vi.fn((channel: string, listener: (...args: unknown[]) => void) => {
      listeners.set(channel, listener);
    }),
  };
  return { ipcMain, handlers, listeners };
}

beforeEach(() => {
  browserWindows.length = 0;
  fromPartition.mockClear();
  consoleSession.clearStorageData.mockClear();
  consoleSession.clearCache.mockClear();
  consoleSession.flushStorageData.mockClear();
});

describe('environment telemetry IPC fallback', () => {
  it('registers every channel with sender validation and conservative fallbacks', () => {
    const { ipcMain, handlers } = collector();
    const assertIpcSender = vi.fn();
    registerEnvironmentTelemetryIpcFallbackHandlers({ ipcMain, assertIpcSender } as never);
    expect(ipcMain.handle).toHaveBeenCalledTimes(17);
    expect(ipcMain.on).toHaveBeenCalledWith('db:saveLinkTestRunSync', expect.any(Function));

    const event = { sender: { id: 1 } };
    const invoke = (channel: string) => handlers.get(channel)!(event);
    expect(invoke('db:getEnvironmentTelemetry')).toEqual([]);
    expect(invoke('db:getRadioHealthSamples')).toEqual([]);
    expect(invoke('db:getLinkTestRuns')).toEqual([]);
    expect(invoke('db:pruneEnvironmentTelemetry')).toBe(0);
    expect(invoke('db:pruneRadioHealth')).toBe(0);
    expect(invoke('db:saveLinkTestRun')).toEqual({ id: null });
    expect(invoke('wadamesh:probeConsole')).toEqual({
      ok: false,
      error: 'Device console integration is unavailable.',
    });
    expect(invoke('wadamesh:openConsole')).toEqual({ ok: false });
    expect(invoke('wadamesh:webSettingsCode')).toEqual({
      ok: false,
      status: 'error',
      error: 'Device settings integration is unavailable.',
    });
    expect(invoke('wadamesh:webSettingsConnect')).toEqual({
      ok: false,
      status: 'error',
      error: 'Device settings integration is unavailable.',
    });
    expect(invoke('wadamesh:webSettingsRequest')).toEqual({
      ok: false,
      error: 'Device settings integration is unavailable.',
    });
    expect(invoke('db:saveEnvironmentTelemetry')).toEqual({ changes: 0 });
    expect(assertIpcSender).toHaveBeenCalledWith(event, 'db:saveEnvironmentTelemetry');
  });

  it('always sets the sync response even when sender validation rejects', () => {
    const { ipcMain, listeners } = collector();
    const assertIpcSender = vi.fn(() => {
      throw new Error('untrusted');
    });
    registerEnvironmentTelemetryIpcFallbackHandlers({ ipcMain, assertIpcSender } as never);
    const event = { sender: { id: 9 }, returnValue: undefined as unknown };
    listeners.get('db:saveLinkTestRunSync')!(event);
    expect(assertIpcSender).toHaveBeenCalledWith(event, 'db:saveLinkTestRunSync');
    expect(event.returnValue).toEqual({ id: null });
  });

  it('clears only WADAMESH console sessions, skips destroyed/other sessions, and flushes storage', async () => {
    const { ipcMain } = collector();
    const sameSessionDestroyed = { isDestroyed: vi.fn(() => true), destroy: vi.fn() };
    const sameSessionLive = {
      isDestroyed: vi.fn(() => false),
      destroy: vi.fn(),
      webContents: { session: consoleSession },
    };
    const otherSession = {
      isDestroyed: vi.fn(() => false),
      destroy: vi.fn(),
      webContents: { session: { other: true } },
    };
    browserWindows.push(
      {
        isDestroyed: vi.fn(() => false),
        webContents: { session: consoleSession },
        destroy: vi.fn(),
      },
      sameSessionDestroyed,
      sameSessionLive,
      otherSession,
    );

    const handles = registerEnvironmentTelemetryIpcFallbackHandlers({
      ipcMain,
      assertIpcSender: vi.fn(),
    } as never);
    await handles.clearWadameshSessions();

    expect(fromPartition).toHaveBeenCalledWith('persist:wadamesh-console');
    expect(browserWindows[0].destroy).toHaveBeenCalled();
    expect(otherSession.destroy).not.toHaveBeenCalled();
    expect(consoleSession.clearStorageData).toHaveBeenCalled();
    expect(consoleSession.clearCache).toHaveBeenCalled();
    expect(consoleSession.flushStorageData).toHaveBeenCalled();
    expect(() => {
      handles.closeWadameshSessionsForQuit();
    }).not.toThrow();
  });
});
