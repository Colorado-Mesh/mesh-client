// @vitest-environment node
import type { IpcMainInvokeEvent } from 'electron';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  normalizeWadameshConsoleUrl,
  registerWadameshConsoleIpcHandlers,
} from './wadamesh-console';

describe('normalizeWadameshConsoleUrl', () => {
  it('defaults the console port and strips path/query/hash', () => {
    expect(normalizeWadameshConsoleUrl('http://192.168.1.193:8765/#settings')).toBe(
      'http://192.168.1.193:8765/',
    );
    expect(normalizeWadameshConsoleUrl('https://mesh.local')).toBe('https://mesh.local:8765/');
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
});
