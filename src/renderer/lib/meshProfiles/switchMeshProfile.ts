import type { MeshProfileId } from '@/shared/hobbyistGapsContracts';
import {
  MESH_PROFILE_DEFAULT_ID,
  meshProfileMtMcIdentityIds,
} from '@/shared/meshProfileIdentityIds';

import { getIdentity, setActiveIdentity, useIdentityStore } from '../../stores/identityStore';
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
 * One switch at a time. A later call waits and then reads the store (or its explicit
 * `fromProfileId`) so it cannot stash the live MQTT secrets under the profile it left.
 */
let meshProfileSwitchChain: Promise<void> = Promise.resolve();

/**
 * Activate `nextId` and rebind MQTT/hydrate from the previous profile.
 * Pass `fromProfileId` when the store already shows `nextId` as active (e.g. after
 * archiving the active profile, main writes the fallback id before the renderer switches).
 *
 * Order matters for ingest isolation: disconnect MQTT + RF first, activate/hydrate the
 * target profile and rebind runtime identity refs, then reconnect MQTT.
 */
export function switchMeshProfile(
  nextId: MeshProfileId,
  opts?: { fromProfileId?: MeshProfileId | null },
): Promise<void> {
  const run = meshProfileSwitchChain.then(() => performMeshProfileSwitch(nextId, opts));
  meshProfileSwitchChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

async function hydrateMeshProfileMtMcStores(ids: {
  meshtastic: string;
  meshcore: string;
}): Promise<void> {
  await Promise.all([
    hydrateIdentityStoresFromDb('meshtastic', ids.meshtastic, {
      nodes: true,
      messages: true,
      nodesMode: 'replace',
      messagesMode: 'replace',
    }),
    hydrateIdentityStoresFromDb('meshcore', ids.meshcore, {
      nodes: true,
      messages: true,
      nodesMode: 'replace',
      messagesMode: 'replace',
    }),
  ]);
}

/**
 * A connect makes the radio's identity the active one. After the switch that is the identity of
 * the profile that was left, and the panels would go on showing that profile.
 */
function moveActiveIdentityToMeshProfile(ids: { meshtastic: string; meshcore: string }): void {
  const { activeIdentityId } = useIdentityStore.getState();
  const protocol = activeIdentityId ? getIdentity(activeIdentityId)?.protocol.type : undefined;
  if (protocol === 'meshtastic' || protocol === 'meshcore') setActiveIdentity(ids[protocol]);
}

async function performMeshProfileSwitch(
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
  moveActiveIdentityToMeshProfile(ids);
  await hydrateMeshProfileMtMcStores(ids);
  notifyMeshProfileHistoryIdentity({
    meshtastic: ids.meshtastic,
    meshcore: ids.meshcore,
  });
  await launchMqttAfterMeshProfileSwitch();
}

let resolveBootstrapped: () => void = () => {};
const bootstrapped = new Promise<void>((resolve) => {
  resolveBootstrapped = resolve;
});

/**
 * Resolves once {@link bootstrapMeshProfiles} has bound the runtimes to the active profile
 * (also after a failed bootstrap, which leaves Home). Startup MQTT waits on this so it cannot
 * persist a travel profile's traffic under Home's offline identities.
 */
export function whenMeshProfilesBootstrapped(): Promise<void> {
  return bootstrapped;
}

/**
 * Load the active mesh profile at launch. A non-Home profile is hydrated and the runtimes'
 * history identity refs are rebound to it, as a switch does, before anything ingests.
 */
export async function bootstrapMeshProfiles(): Promise<void> {
  try {
    const id = await loadActiveMeshProfileId();
    if (!id) return;
    ensureMeshProfileIdentitiesForProfile(id);
    // Home's ids are the offline identities the runtimes start on.
    if (id === MESH_PROFILE_DEFAULT_ID) return;
    const ids = meshProfileMtMcIdentityIds(id);
    await hydrateMeshProfileMtMcStores(ids);
    notifyMeshProfileHistoryIdentity({ meshtastic: ids.meshtastic, meshcore: ids.meshcore });
  } catch (err) {
    console.warn('mcL1525 [meshProfiles] bootstrap failed ' + errLikeToLogString(err));
  } finally {
    resolveBootstrapped();
  }
}
