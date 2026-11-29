import type { MeshProfileId } from '@/shared/hobbyistGapsContracts';
import { meshProfileMtMcIdentityIds } from '@/shared/meshProfileIdentityIds';

import { errLikeToLogString } from '../errLikeToLogString';
import { hydrateIdentityStoresFromDb } from '../hydrateIdentityStoresFromDb';
import { meshcoreCancelAllRoomLogins } from '../meshcoreRoomSession';
import { ensureMeshProfileIdentitiesForProfile } from './ensureMeshProfileIdentities';
import {
  launchMqttAfterMeshProfileSwitch,
  prepareMqttForMeshProfileSwitch,
} from './meshProfileMqtt';
import { getMeshProfileState, setMeshProfileState } from './meshProfileStore';
import {
  disconnectRfAndClearChannelsForMeshProfileSwitch,
  notifyMeshProfileHistoryIdentity,
} from './meshProfileSwitchTeardown';

export async function reloadMeshProfilesFromIpc(): Promise<void> {
  const profiles = await window.electronAPI.meshProfiles.list();
  const settings = await window.electronAPI.appSettings.getAll();
  const raw = settings['meshProfiles.activeId'];
  const activeProfileId =
    typeof raw === 'string' && raw.trim() && profiles.some((p) => p.id === raw.trim())
      ? raw.trim()
      : (profiles[0]?.id ?? null);
  setMeshProfileState({ profiles, activeProfileId, loaded: true });
}

export async function loadActiveMeshProfileId(): Promise<MeshProfileId | null> {
  await reloadMeshProfilesFromIpc();
  const settings = await window.electronAPI.appSettings.getAll();
  const raw = settings['meshProfiles.activeId'];
  const id = typeof raw === 'string' && raw.trim() ? raw.trim() : null;
  const { profiles } = getMeshProfileState();
  if (id && profiles.some((p) => p.id === id)) {
    setMeshProfileState({ activeProfileId: id });
    return id;
  }
  const fallback = profiles[0]?.id ?? null;
  setMeshProfileState({ activeProfileId: fallback });
  return fallback;
}

/**
 * Activate `nextId` and rebind MQTT/hydrate from the previous profile.
 * Pass `fromProfileId` when the store already shows `nextId` as active (e.g. after
 * archiving the active profile, main writes the fallback id before the renderer switches).
 *
 * Order matters for ingest isolation: disconnect MQTT + RF first, activate/hydrate the
 * target profile and rebind runtime identity refs, then reconnect MQTT.
 */
export async function switchMeshProfile(
  nextId: MeshProfileId,
  opts?: { fromProfileId?: MeshProfileId | null },
): Promise<void> {
  const fromProfileId =
    opts && 'fromProfileId' in opts
      ? (opts.fromProfileId ?? null)
      : getMeshProfileState().activeProfileId;
  if (fromProfileId === nextId) return;
  meshcoreCancelAllRoomLogins();
  await prepareMqttForMeshProfileSwitch(fromProfileId, nextId);
  await disconnectRfAndClearChannelsForMeshProfileSwitch();
  await window.electronAPI.meshProfiles.setActive(nextId);
  setMeshProfileState({ activeProfileId: nextId });
  ensureMeshProfileIdentitiesForProfile(nextId);
  const ids = meshProfileMtMcIdentityIds(nextId);
  await hydrateIdentityStoresFromDb('meshtastic', ids.meshtastic, {
    nodes: true,
    messages: true,
    nodesMode: 'replace',
    messagesMode: 'replace',
  });
  await hydrateIdentityStoresFromDb('meshcore', ids.meshcore, {
    nodes: true,
    messages: true,
    nodesMode: 'replace',
    messagesMode: 'replace',
  });
  notifyMeshProfileHistoryIdentity({
    meshtastic: ids.meshtastic,
    meshcore: ids.meshcore,
  });
  await launchMqttAfterMeshProfileSwitch();
}

export async function bootstrapMeshProfiles(): Promise<void> {
  try {
    const id = await loadActiveMeshProfileId();
    if (!id) return;
    ensureMeshProfileIdentitiesForProfile(id);
  } catch (err) {
    console.warn('mcL1525 [meshProfiles] bootstrap failed ' + errLikeToLogString(err));
  }
}
