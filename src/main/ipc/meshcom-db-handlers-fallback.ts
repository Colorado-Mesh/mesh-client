import type { IpcMain, IpcMainInvokeEvent } from 'electron';

import { MESHCOM_DB_DEGRADED_CHANNEL, type MeshcomDbDegradedPayload } from './meshcom-db-status';

export interface MeshcomDbIpcFallbackDeps {
  ipcMain: Pick<IpcMain, 'handle'>;
  assertIpcSender: (event: IpcMainInvokeEvent, channel: string) => void;
}

/** Channels registered by {@link registerMeshcomDbIpcHandlers} (preload must stay in sync). */
const MESHCOM_DB_IPC_CHANNELS = [
  'db:getMeshcomMessages',
  'db:searchMeshcomMessages',
  'db:saveMeshcomMessage',
  'db:updateMeshcomMessageStatus',
  'db:pruneMeshcomMessagesByCount',
  'db:getMeshcomMessageChannels',
  'db:clearMeshcomMessages',
  'db:clearMeshcomMessagesByChannel',
  'db:clearMeshcomDmMessages',
  'db:getMeshcomContacts',
  'db:saveMeshcomContact',
  'db:pruneMeshcomContactsByCount',
  'db:deleteMeshcomContact',
  'db:clearMeshcomContacts',
  'db:rebindMeshcomIdentity',
] as const;

const MESHCOM_DB_UNAVAILABLE_MESSAGE = 'MeshCom database unavailable';

/**
 * Lightweight IPC stubs when `meshcom-db-handlers.js` fails to load.
 * Read-only/background history channels return empty / zero-change results; explicit user
 * delete actions reject so the UI does not report a clear that could not persist.
 */
export function registerMeshcomDbIpcFallbackHandlers(deps: MeshcomDbIpcFallbackDeps): void {
  const { ipcMain, assertIpcSender } = deps;
  ipcMain.handle('meshcom:db-degraded', (event) => {
    assertIpcSender(event, MESHCOM_DB_DEGRADED_CHANNEL);
    const payload: MeshcomDbDegradedPayload = { degraded: true };
    return payload;
  });
  for (const channel of MESHCOM_DB_IPC_CHANNELS) {
    ipcMain.handle(channel, (event) => {
      assertIpcSender(event, channel);
      if (channel === 'db:clearMeshcomDmMessages' || channel === 'db:deleteMeshcomContact') {
        throw new Error(MESHCOM_DB_UNAVAILABLE_MESSAGE);
      }
      if (
        channel === 'db:getMeshcomMessages' ||
        channel === 'db:searchMeshcomMessages' ||
        channel === 'db:getMeshcomMessageChannels' ||
        channel === 'db:getMeshcomContacts'
      ) {
        return [];
      }
      return { changes: 0 };
    });
  }
}
