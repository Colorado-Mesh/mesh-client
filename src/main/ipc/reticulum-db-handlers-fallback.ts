import type { IpcMain, IpcMainInvokeEvent } from 'electron';

export interface ReticulumDbIpcFallbackDeps {
  ipcMain: Pick<IpcMain, 'handle'>;
  assertIpcSender: (event: IpcMainInvokeEvent, channel: string) => void;
}

/** Channels registered by {@link registerReticulumDbIpcHandlers} (preload must stay in sync). */
const RETICULUM_DB_LIST_CHANNELS = [
  'db:getReticulumMessages',
  'db:searchReticulumMessages',
  'db:getReticulumDestinations',
  'db:getBlockedContacts',
  'db:exportBlockedContacts',
  'db:getReticulumIdentityActivityByIdentity',
  'db:listReticulumRemoteAddresses',
  'db:listReticulumInboundPolicy',
] as const;

const RETICULUM_DB_NULL_CHANNELS = ['db:getReticulumIdentityActivity'] as const;

const RETICULUM_DB_MUTATION_CHANNELS = [
  'db:saveReticulumMessage',
  'db:deleteReticulumDestination',
  'db:deleteReticulumMessage',
  'db:setReticulumDestinationVerified',
  'db:upsertReticulumDestination',
  'db:markStaleReticulumOutbound',
  'db:clearReticulumMessages',
  'db:clearReticulumContactDestinations',
  'db:pruneReticulumMessagesByCount',
  'db:pruneReticulumDestinationsByCount',
  'db:deleteReticulumDestinationsByAge',
  'db:pruneReticulumIdentityActivityByAge',
  'db:vacuumReticulumTables',
  'db:blockContact',
  'db:unblockContact',
  'db:importBlockedContacts',
  'db:upsertReticulumIdentityActivity',
  'db:upsertReticulumIdentityActivityBatch',
  'db:upsertReticulumRemoteAddress',
  'db:deleteReticulumRemoteAddress',
  'db:upsertReticulumInboundPolicy',
  'db:deleteReticulumInboundPolicy',
] as const;

/**
 * Lightweight IPC stubs when `reticulum-db-handlers.js` fails to load.
 * Prefer empty / zero-change results so startup can continue; chat history is unavailable.
 */
export function registerReticulumDbIpcFallbackHandlers(deps: ReticulumDbIpcFallbackDeps): void {
  const { ipcMain, assertIpcSender } = deps;
  for (const channel of RETICULUM_DB_LIST_CHANNELS) {
    ipcMain.handle(channel, (event) => {
      assertIpcSender(event, channel);
      return [];
    });
  }
  for (const channel of RETICULUM_DB_NULL_CHANNELS) {
    ipcMain.handle(channel, (event) => {
      assertIpcSender(event, channel);
      return null;
    });
  }
  for (const channel of RETICULUM_DB_MUTATION_CHANNELS) {
    ipcMain.handle(channel, (event) => {
      assertIpcSender(event, channel);
      return { changes: 0 };
    });
  }
}
