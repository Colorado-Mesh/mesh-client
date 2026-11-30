import { connectionDriver } from '@/renderer/lib/drivers/ConnectionDriver';
import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import { tryGetMeshcoreSession } from '@/renderer/lib/sessions/meshcoreSession';
import { tryGetMeshtasticSession } from '@/renderer/lib/sessions/meshtasticSession';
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

async function disconnectOrWarn(step: () => Promise<void>): Promise<void> {
  try {
    await step();
  } catch (err: unknown) {
    console.warn(
      'mcL1550 [meshProfiles] RF disconnect on profile switch failed ' + errLikeToLogString(err),
    );
  }
}

/**
 * Disconnect Meshtastic + MeshCore RF and clear channel UI for those identities.
 * Profile history stays; channels are device-owned and must be re-read after reconnect.
 *
 * Each runtime first tears down like the user's own Disconnect: the explicit-disconnect latch
 * is set, so BLE/serial/TCP loss handlers do not reconnect (possibly under the old profile).
 * The driver pass then drops any slot a runtime did not own.
 */
export async function disconnectRfAndClearChannelsForMeshProfileSwitch(): Promise<void> {
  await Promise.allSettled(
    [tryGetMeshtasticSession(), tryGetMeshcoreSession()].map((session) =>
      disconnectOrWarn(async () => {
        if (!session) return;
        session.latchExplicitDisconnect?.();
        await session.finalizeDriverDisconnect({ disconnectDriver: true });
      }),
    ),
  );
  const identities = Object.values(useIdentityStore.getState().identities).filter(
    (i) => i.protocol.type === 'meshtastic' || i.protocol.type === 'meshcore',
  );
  await Promise.allSettled(
    identities.map(async (identity) => {
      await disconnectOrWarn(() => connectionDriver.disconnect(identity.id));
      clearChannelUiForIdentity(identity.id);
    }),
  );
}
