import { connectionDriver } from '@/renderer/lib/drivers/ConnectionDriver';
import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import type { IdentityId } from '@/renderer/lib/types';
import {
  setDeviceChannels,
  setMeshcoreChannels,
  useDeviceStore,
} from '@/renderer/stores/deviceStore';
import { useIdentityStore } from '@/renderer/stores/identityStore';

/** Ask Meshtastic/MeshCore runtimes to point ingest refs at the active profile history ids. */
export const MESH_PROFILE_HISTORY_IDENTITY_EVENT = 'mesh-client:mesh-profile-history-identity';

export interface MeshProfileHistoryIdentityDetail {
  meshtastic: IdentityId;
  meshcore: IdentityId;
}

export function notifyMeshProfileHistoryIdentity(detail: MeshProfileHistoryIdentityDetail): void {
  window.dispatchEvent(
    new CustomEvent<MeshProfileHistoryIdentityDetail>(MESH_PROFILE_HISTORY_IDENTITY_EVENT, {
      detail,
    }),
  );
}

/** Clear channel pills / configs so Boulder slots do not linger after a profile switch. */
export function clearChannelUiForIdentity(identityId: IdentityId): void {
  // Record indexing is always typed as present; require an owned key before clearing.
  if (!Object.hasOwn(useDeviceStore.getState().devices, identityId)) return;
  setDeviceChannels(identityId, [], []);
  setMeshcoreChannels(identityId, []);
}

/**
 * Disconnect Meshtastic + MeshCore RF and clear channel UI for those identities.
 * Profile history stays; channels are device-owned and must be re-read after reconnect.
 */
export async function disconnectRfAndClearChannelsForMeshProfileSwitch(): Promise<void> {
  const identities = Object.values(useIdentityStore.getState().identities).filter(
    (i) => i.protocol.type === 'meshtastic' || i.protocol.type === 'meshcore',
  );
  await Promise.allSettled(
    identities.map(async (identity) => {
      try {
        await connectionDriver.disconnect(identity.id);
      } catch (err: unknown) {
        console.warn(
          'mcL1550 [meshProfiles] RF disconnect on profile switch failed ' +
            errLikeToLogString(err),
        );
      }
      clearChannelUiForIdentity(identity.id);
    }),
  );
}
