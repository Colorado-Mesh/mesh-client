// @vitest-environment node
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocketServer } from 'ws';

const { handlers } = vi.hoisted(() => ({
  handlers: new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>(),
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown) => {
      handlers.set(channel, fn);
    },
  },
}));

vi.mock('../log-service', () => ({
  sanitizeLogMessage: (value: string) => value,
  logDeviceConnection: vi.fn(),
}));

vi.mock('../live-session-meter', () => ({
  clearLiveSessionMeter: vi.fn(),
  noteLiveSessionData: vi.fn(),
  noteLiveSessionWrite: vi.fn(),
  resetLiveSessionMeter: vi.fn(),
}));

vi.mock('../localSubnetWarn', () => ({
  clearSubnetMismatchLatch: vi.fn(),
  maybeWarnSubnetMismatch: vi.fn(),
}));

import { registerTcpBridgeIpcHandlers, TCP_BRIDGE_DATA_MAX_BYTES } from './tcp-bridge';

describe('MeshCore WebSocket companion IPC bridge', () => {
  const send = vi.fn();
  const assertIpcSender = vi.fn();
  const event = {} as IpcMainInvokeEvent;

  beforeEach(() => {
    handlers.clear();
    send.mockReset();
    assertIpcSender.mockReset();
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    registerTcpBridgeIpcHandlers({
      getMainWindow: () => ({ webContents: { send } }) as unknown as BrowserWindow,
      validateHost: () => undefined,
      assertIpcSender,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('bridges a root WebSocket companion through main and validates the sender', async () => {
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await new Promise<void>((resolve) => {
      server.once('listening', () => {
        resolve();
      });
    });
    const address = server.address();
    if (address == null || typeof address === 'string') throw new Error('missing address');
    server.on('connection', (socket) => {
      socket.on('message', (data: unknown) => {
        const bytes = Buffer.from(data as Uint8Array);
        socket.send(Buffer.concat([Buffer.from('echo:'), bytes]));
      });
    });

    try {
      const connect = handlers.get('meshcore:ws-connect');
      const write = handlers.get('meshcore:ws-write');
      const disconnect = handlers.get('meshcore:ws-disconnect');
      if (!connect || !write || !disconnect) throw new Error('missing handlers');

      await expect(connect(event, 'ws://127.0.0.1:1/term')).rejects.toThrow(
        /invalid companion WebSocket URL/,
      );
      expect(assertIpcSender).toHaveBeenCalledWith(event, 'meshcore:ws-connect');

      await connect(event, `ws://127.0.0.1:${address.port}`);
      await write(event, [1, 2, 3]);
      await vi.waitFor(() => {
        expect(send).toHaveBeenCalledWith(
          'meshcore:ws-data',
          new Uint8Array([101, 99, 104, 111, 58, 1, 2, 3]),
        );
      });
      await disconnect(event);
      expect(send).not.toHaveBeenCalledWith('meshcore:ws-disconnected');
    } finally {
      for (const client of server.clients) client.terminate();
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    }
  });

  it('closes a companion socket when a frame exceeds maxPayload', async () => {
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await new Promise<void>((resolve) => {
      server.once('listening', () => {
        resolve();
      });
    });
    const address = server.address();
    if (address == null || typeof address === 'string') throw new Error('missing address');
    server.on('connection', (socket) => {
      socket.send(Buffer.alloc(TCP_BRIDGE_DATA_MAX_BYTES + 1, 1));
    });
    try {
      const connect = handlers.get('meshcore:ws-connect');
      if (!connect) throw new Error('missing connect');
      await connect(event, `ws://127.0.0.1:${address.port}`);
      await vi.waitFor(() => {
        expect(send).toHaveBeenCalledWith('meshcore:ws-disconnected');
      });
      expect(send).not.toHaveBeenCalledWith('meshcore:ws-data', expect.anything());
    } finally {
      for (const client of server.clients) client.terminate();
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    }
  });

  it('rejects an in-flight connect when superseded by disconnect or a newer connect', async () => {
    const net = await import('node:net');
    const silentServer = net.createServer();
    await new Promise<void>((resolve) => {
      silentServer.listen(0, '127.0.0.1', () => {
        resolve();
      });
    });
    const addr = silentServer.address();
    if (addr == null || typeof addr === 'string') throw new Error('missing address');
    try {
      const connect = handlers.get('meshcore:ws-connect');
      const disconnect = handlers.get('meshcore:ws-disconnect');
      if (!connect || !disconnect) throw new Error('missing handlers');
      const pending = connect(event, `ws://127.0.0.1:${addr.port}`) as Promise<void>;
      await disconnect(event);
      await expect(pending).rejects.toThrow(/disconnected before open/i);
    } finally {
      await new Promise<void>((resolve) => {
        silentServer.close(() => {
          resolve();
        });
      });
    }
  });
});
