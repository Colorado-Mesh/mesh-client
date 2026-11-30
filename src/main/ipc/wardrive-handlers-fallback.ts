import type { IpcMain, IpcMainInvokeEvent } from 'electron';

const WARDRIVE_UNAVAILABLE_MESSAGE = 'Wardrive unavailable';

export interface WardriveIpcFallbackDeps {
  ipcMain: Pick<IpcMain, 'handle'>;
  assertIpcSender: (event: IpcMainInvokeEvent, channel: string) => void;
}

const CHANNELS = [
  'wardrive:start',
  'wardrive:stop',
  'wardrive:list',
  'wardrive:export',
  'wardrive:getActive',
  'wardrive:getTrack',
  'wardrive:recordPoint',
  'wardrive:recordPacket',
  'wardrive:clearAll',
] as const;

function wardriveUnavailable(): never {
  throw new Error(WARDRIVE_UNAVAILABLE_MESSAGE);
}

/** IPC stubs when `wardrive-handlers.js` fails to load (out of measured main bundle). */
export function registerWardriveIpcFallbackHandlers(deps: WardriveIpcFallbackDeps): void {
  for (const channel of CHANNELS) {
    deps.ipcMain.handle(channel, (event) => {
      deps.assertIpcSender(event, channel);
      wardriveUnavailable();
    });
  }
}
