import type { IpcMain, IpcMainInvokeEvent } from 'electron';

export interface ReticulumDbIpcFallbackDeps {
  ipcMain: Pick<IpcMain, 'handle'>;
  assertIpcSender: (event: IpcMainInvokeEvent, channel: string) => void;
}

const RETICULUM_DB_UNAVAILABLE_MESSAGE = 'Reticulum database unavailable';

/** Channels registered by {@link registerReticulumDbIpcHandlers} (preload must stay in sync). */
const RETICULUM_DB_LIST_CHANNELS = [
  'db:getReticulumMessages',
  'db:searchReticulumMessages',
  'db:getReticulumDestinations',
  'db:getBlockedContacts',
  'db:exportBlockedContacts',
  'db:getReticulumIdentityActivity',
  'db:getReticulumIdentityActivityByIdentity',
  'db:listReticulumRemoteAddresses',
  'db:listReticulumInboundPolicy',
] as const;

const RETICULUM_DB_MUTATION_CHANNELS = [
  'db:saveReticulumMessage',
  'db:deleteReticulumDestination',
  'db:deleteReticulumMessage',
  'db:setReticulumDestinationVerified',
  'db:upsertReticulumDestination',
  'db:markStaleReticulumOutbound',
  'db:clearReticulumMessages',
  'db:clearReticulumDmMessages',
  'db:clearReticulumContactDestinations',
  'db:pruneReticulumMessagesByCount',
  'db:pruneReticulumDestinationsByCount',
  'db:deleteReticulumDestinationsByAge',
  'db:pruneReticulumIdentityActivityByAge',
  'db:vacuumReticulumTables',
  'db:blockContact',
  'db:unblockContact',
  'db:upsertReticulumIdentityActivity',
  'db:upsertReticulumIdentityActivityBatch',
  'db:upsertReticulumRemoteAddress',
  'db:deleteReticulumRemoteAddress',
  'db:upsertReticulumInboundPolicy',
  'db:deleteReticulumInboundPolicy',
] as const;

function reticulumDbUnavailable(): never {
  throw new Error(RETICULUM_DB_UNAVAILABLE_MESSAGE);
}

/**
 * Lightweight IPC stubs when `reticulum-db-handlers.js` fails to load.
 * Read-only channels return empty lists; mutations reject so callers can surface failure.
 */
export function registerReticulumDbIpcFallbackHandlers(deps: ReticulumDbIpcFallbackDeps): void {
  const { ipcMain, assertIpcSender } = deps;
  for (const channel of RETICULUM_DB_LIST_CHANNELS) {
    ipcMain.handle(channel, (event) => {
      assertIpcSender(event, channel);
      return [];
    });
  }
  for (const channel of RETICULUM_DB_MUTATION_CHANNELS) {
    ipcMain.handle(channel, (event) => {
      assertIpcSender(event, channel);
      reticulumDbUnavailable();
    });
  }
  ipcMain.handle('db:importBlockedContacts', (event, _protocol, _identityId, hashes) => {
    assertIpcSender(event, 'db:importBlockedContacts');
    // Empty / invalid payloads are a no-op; nonempty imports must not look like success.
    if (!Array.isArray(hashes) || hashes.length === 0) {
      return { imported: 0, skipped: 0 };
    }
    reticulumDbUnavailable();
  });
}
