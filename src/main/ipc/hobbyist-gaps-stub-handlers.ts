/**
 * Placeholder IPC for hobbyist-gaps namespaces until owning workstreams replace these.
 * Channel string literals must appear in ipcMain.handle(...) for check:ipc-contract.
 */
import type { IpcMain, IpcMainInvokeEvent } from 'electron';

import { assertIpcSender } from '../validate-ipc-sender';

const NOT_IMPLEMENTED = 'hobbyist-gaps: not implemented';

function notImplemented(event: IpcMainInvokeEvent, channel: string): never {
  assertIpcSender(event, channel);
  throw new Error(NOT_IMPLEMENTED);
}

export function registerHobbyistGapsStubHandlers(ipcMain: IpcMain): void {
  ipcMain.handle('meshProfile:list', (event) => notImplemented(event, 'meshProfile:list'));
  ipcMain.handle('meshProfile:create', (event) => notImplemented(event, 'meshProfile:create'));
  ipcMain.handle('meshProfile:rename', (event) => notImplemented(event, 'meshProfile:rename'));
  ipcMain.handle('meshProfile:archive', (event) => notImplemented(event, 'meshProfile:archive'));
  ipcMain.handle('meshProfile:setActive', (event) =>
    notImplemented(event, 'meshProfile:setActive'),
  );
  ipcMain.handle('localApi:getStatus', (event) => notImplemented(event, 'localApi:getStatus'));
  ipcMain.handle('localApi:setEnabled', (event) => notImplemented(event, 'localApi:setEnabled'));
  ipcMain.handle('localApi:setAuthEnabled', (event) =>
    notImplemented(event, 'localApi:setAuthEnabled'),
  );
  ipcMain.handle('localApi:setCredentials', (event) =>
    notImplemented(event, 'localApi:setCredentials'),
  );
  ipcMain.handle('localApi:forgetCredentials', (event) =>
    notImplemented(event, 'localApi:forgetCredentials'),
  );
  ipcMain.handle('localApi:getListenInfo', (event) =>
    notImplemented(event, 'localApi:getListenInfo'),
  );
}
