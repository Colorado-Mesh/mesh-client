import { useCallback, useSyncExternalStore } from 'react';

import type { MeshProfileId } from '@/shared/hobbyistGapsContracts';

import { errLikeToLogString } from '../lib/errLikeToLogString';
import { startMeshcoreLocallyDeletedContacts } from '../lib/meshcoreLocallyDeletedContacts';
import {
  getMeshProfileState,
  subscribeMeshProfileState,
} from '../lib/meshProfiles/meshProfileStore';
import {
  reloadMeshProfilesFromIpc,
  switchMeshProfile,
} from '../lib/meshProfiles/switchMeshProfile';

export function useMeshProfiles(): {
  profiles: ReturnType<typeof getMeshProfileState>['profiles'];
  activeProfileId: MeshProfileId | null;
  loaded: boolean;
  switchProfile: (id: MeshProfileId) => Promise<void>;
  createProfile: (name: string, notes?: string) => Promise<void>;
  renameProfile: (id: MeshProfileId, name: string) => Promise<void>;
  archiveProfile: (id: MeshProfileId) => Promise<void>;
  refresh: () => Promise<void>;
} {
  const snapshot = useSyncExternalStore(subscribeMeshProfileState, getMeshProfileState);

  const refresh = useCallback(async () => {
    await reloadMeshProfilesFromIpc();
  }, []);

  const switchProfile = useCallback(async (id: MeshProfileId) => {
    try {
      await switchMeshProfile(id);
      await reloadMeshProfilesFromIpc();
    } catch (err) {
      console.warn('mcL1526 [useMeshProfiles] switch failed ' + errLikeToLogString(err));
      throw err;
    }
  }, []);

  const createProfile = useCallback(async (name: string, notes?: string) => {
    const { id } = await window.electronAPI.meshProfiles.create(name, notes);
    startMeshcoreLocallyDeletedContacts(id);
    await reloadMeshProfilesFromIpc();
  }, []);

  const renameProfile = useCallback(async (id: MeshProfileId, name: string) => {
    await window.electronAPI.meshProfiles.rename(id, name);
    await reloadMeshProfilesFromIpc();
  }, []);

  const archiveProfile = useCallback(
    async (id: MeshProfileId) => {
      // Preserve before archive: main writes the fallback as active, then reload mirrors that
      // into the store — without fromProfileId, switchMeshProfile would no-op and leave MQTT.
      const previousActiveId = snapshot.activeProfileId;
      const wasActive = previousActiveId === id;
      await window.electronAPI.meshProfiles.archive(id);
      await reloadMeshProfilesFromIpc();
      if (wasActive) {
        const next = getMeshProfileState().activeProfileId;
        if (next) await switchMeshProfile(next, { fromProfileId: previousActiveId });
      }
    },
    [snapshot.activeProfileId],
  );

  return {
    profiles: snapshot.profiles,
    activeProfileId: snapshot.activeProfileId,
    loaded: snapshot.loaded,
    switchProfile,
    createProfile,
    renameProfile,
    archiveProfile,
    refresh,
  };
}
