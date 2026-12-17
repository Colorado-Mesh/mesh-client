/**
 * TCP bridge IPC stubs when `tcp-bridge.js` fails to load.
 * Keeps preload invoke paths alive with a clear error (sibling chunk — out of index.js budget).
 */

import type { IpcMain, IpcMainInvokeEvent } from 'electron';

const LOAD_ERROR =
  'TCP bridge is unavailable (tcp-bridge failed to load). Reinstall or rebuild the app.';

const TCP_CHANNELS = [
  'meshcore:tcp-connect',
  'meshcore:tcp-write',
  'meshcore:tcp-disconnect',
  'meshcore:ws-connect',
  'meshcore:ws-write',
  'meshcore:ws-disconnect',
  'meshtastic:tcp-connect',
  'meshtastic:tcp-write',
  'meshtastic:tcp-disconnect',
  'meshcom:tcp-connect',
  'meshcom:tcp-write',
  'meshcom:tcp-disconnect',
] as const;

export interface TcpBridgeFallbackDeps {
  ipcMain: Pick<IpcMain, 'handle'>;
  assertIpcSender: (event: IpcMainInvokeEvent, channel: string) => void;
}

export function registerTcpBridgeIpcFallbackHandlers(deps: TcpBridgeFallbackDeps): void {
  const { ipcMain, assertIpcSender } = deps;
  for (const channel of TCP_CHANNELS) {
    ipcMain.handle(channel, (event: IpcMainInvokeEvent) => {
      assertIpcSender(event, channel);
      if (channel.endsWith(':tcp-disconnect') || channel.endsWith(':ws-disconnect')) return;
      return Promise.reject(new Error(LOAD_ERROR));
    });
  }
}
