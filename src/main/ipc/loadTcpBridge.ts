import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { ipcMain, type IpcMainInvokeEvent } from 'electron';

import { sanitizeLogMessage } from '../sanitize-log-message';
import type { TcpBridgeRegisterDeps } from './tcp-bridge';

export interface LoadTcpBridgeDeps extends TcpBridgeRegisterDeps {
  dirname: string;
  assertIpcSender: (event: IpcMainInvokeEvent, channel: string) => void;
}

export async function loadTcpBridge(
  deps: LoadTcpBridgeDeps,
): Promise<((reason: string) => void) | null> {
  const registerFallback = async (): Promise<null> => {
    const fb = (
      process.env.VITEST
        ? await import('./tcp-bridge-fallback')
        : await import(pathToFileURL(path.join(deps.dirname, 'tcp-bridge-fallback.js')).href)
    ) as {
      registerTcpBridgeIpcFallbackHandlers: (args: {
        ipcMain: typeof ipcMain;
        assertIpcSender: LoadTcpBridgeDeps['assertIpcSender'];
      }) => void;
    };
    fb.registerTcpBridgeIpcFallbackHandlers({
      ipcMain,
      assertIpcSender: deps.assertIpcSender,
    });
    return null;
  };

  try {
    const tcpBridgeMod = (
      process.env.VITEST
        ? await import('./tcp-bridge')
        : await import(pathToFileURL(path.join(deps.dirname, 'tcp-bridge.js')).href)
    ) as {
      registerTcpBridgeIpcHandlers: (bridgeDeps: TcpBridgeRegisterDeps) => void;
      destroyRegisteredTcpBridgeSockets: (reason: string) => void;
    };
    tcpBridgeMod.registerTcpBridgeIpcHandlers({
      getMainWindow: deps.getMainWindow,
      validateHost: deps.validateHost,
      assertIpcSender: deps.assertIpcSender,
    });
    return tcpBridgeMod.destroyRegisteredTcpBridgeSockets;
  } catch (err: unknown) {
    console.error(
      'mcL1638 [main] TCP bridge IPC registration failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
    return registerFallback();
  }
}
