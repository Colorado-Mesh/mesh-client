import type { IpcMain } from 'electron';

import {
  MESH_PROFILE_IPC,
  type MeshProfileId,
  type MeshProfileRecord,
} from '../../shared/hobbyistGapsContracts';
import type { NodeSqliteDB } from '../db-compat';
import {
  archiveMeshProfile,
  createMeshProfile,
  listMeshProfiles,
  renameMeshProfile,
  setActiveMeshProfile,
} from '../mesh-profile-store';

export interface MeshProfileIpcDeps {
  ipcMain: IpcMain;
  assertIpcSender: (event: unknown, channel: string) => void;
  getDatabase: () => NodeSqliteDB;
  finishDbIpcHandler: (channel: string, err: unknown) => void;
}

function requireString(value: unknown, channel: string, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${channel}: ${field} required`);
  }
  return value;
}

export function registerMeshProfileHandlers(deps: MeshProfileIpcDeps): void {
  const { ipcMain, assertIpcSender, getDatabase, finishDbIpcHandler } = deps;

  ipcMain.handle('meshProfile:list', (event): MeshProfileRecord[] => {
    try {
      assertIpcSender(event, MESH_PROFILE_IPC.list);
      return listMeshProfiles(getDatabase());
    } catch (err) {
      finishDbIpcHandler(MESH_PROFILE_IPC.list, err);
      throw err;
    }
  });

  ipcMain.handle(
    'meshProfile:create',
    (event, name: unknown, notes?: unknown): MeshProfileRecord => {
      try {
        assertIpcSender(event, MESH_PROFILE_IPC.create);
        const profileName = requireString(name, MESH_PROFILE_IPC.create, 'name');
        const profileNotes = typeof notes === 'string' ? notes : undefined;
        return createMeshProfile(getDatabase(), profileName, profileNotes);
      } catch (err) {
        finishDbIpcHandler(MESH_PROFILE_IPC.create, err);
        throw err;
      }
    },
  );

  ipcMain.handle('meshProfile:rename', (event, id: unknown, name: unknown): MeshProfileRecord => {
    try {
      assertIpcSender(event, MESH_PROFILE_IPC.rename);
      const profileId = requireString(id, MESH_PROFILE_IPC.rename, 'id');
      const profileName = requireString(name, MESH_PROFILE_IPC.rename, 'name');
      return renameMeshProfile(getDatabase(), profileId, profileName);
    } catch (err) {
      finishDbIpcHandler(MESH_PROFILE_IPC.rename, err);
      throw err;
    }
  });

  ipcMain.handle('meshProfile:archive', (event, id: unknown): void => {
    try {
      assertIpcSender(event, MESH_PROFILE_IPC.archive);
      const profileId = requireString(id, MESH_PROFILE_IPC.archive, 'id');
      archiveMeshProfile(getDatabase(), profileId);
    } catch (err) {
      finishDbIpcHandler(MESH_PROFILE_IPC.archive, err);
      throw err;
    }
  });

  ipcMain.handle('meshProfile:setActive', (event, id: unknown): void => {
    try {
      assertIpcSender(event, MESH_PROFILE_IPC.setActive);
      if (id != null && typeof id !== 'string') {
        throw new Error(`${MESH_PROFILE_IPC.setActive}: id must be string or null`);
      }
      setActiveMeshProfile(getDatabase(), id as MeshProfileId | null);
    } catch (err) {
      finishDbIpcHandler(MESH_PROFILE_IPC.setActive, err);
      throw err;
    }
  });
}
