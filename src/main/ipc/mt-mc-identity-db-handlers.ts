import type { IpcMain } from 'electron';

import type { NodeSqliteDB } from '../db-compat';
import {
  claimLegacyMtMcIdentityOn,
  clampMtMcIdentityId,
  requireMtMcIdentityId,
} from '../mtMcIdentityDb';

export interface MtMcIdentityDbIpcDeps {
  ipcMain: IpcMain;
  assertIpcSender: (event: unknown, channel: string) => void;
  getDbForIpc: (channel: string) => NodeSqliteDB | null;
  finishDbIpcHandler: (channel: string, err: unknown) => void;
}

function parseMtMcProtocol(value: unknown): 'meshtastic' | 'meshcore' | null {
  return value === 'meshtastic' || value === 'meshcore' ? value : null;
}

export function registerMtMcIdentityDbIpcHandlers({
  ipcMain,
  assertIpcSender,
  getDbForIpc,
  finishDbIpcHandler,
}: MtMcIdentityDbIpcDeps): void {
  ipcMain.handle('db:claimLegacyMtMcIdentity', (event, protocol: unknown, identityId: unknown) => {
    try {
      assertIpcSender(event, 'db:claimLegacyMtMcIdentity');
      const parsed = parseMtMcProtocol(protocol);
      if (!parsed) {
        throw new Error('db:claimLegacyMtMcIdentity: protocol must be meshtastic or meshcore');
      }
      const identity = requireMtMcIdentityId(identityId, 'db:claimLegacyMtMcIdentity');
      const db = getDbForIpc('db:claimLegacyMtMcIdentity');
      if (!db) return { messages: 0, contacts: 0 };
      return claimLegacyMtMcIdentityOn(db, parsed, identity);
    } catch (err) {
      finishDbIpcHandler('db:claimLegacyMtMcIdentity', err);
    }
  });
}

export function resolvePersistedMtMcIdentityId(raw: unknown, channel: string): string {
  const id = clampMtMcIdentityId(raw);
  if (!id) throw new Error(`${channel}: identity_id required`);
  return id;
}
