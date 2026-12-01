import type { MeshProfileId } from './hobbyistGapsContracts';
import {
  OFFLINE_MESHCORE_IDENTITY_ID,
  OFFLINE_MESHTASTIC_IDENTITY_ID,
} from './offlineProtocolIdentityIds';

export const MESH_PROFILE_DEFAULT_ID = 'home';

/** Identity partition keys for Meshtastic/MeshCore history (must match `mesh-profile-store.ts`). */
export function meshProfileMtMcIdentityIds(id: MeshProfileId): {
  meshtastic: string;
  meshcore: string;
} {
  if (id === MESH_PROFILE_DEFAULT_ID) {
    return {
      meshtastic: OFFLINE_MESHTASTIC_IDENTITY_ID,
      meshcore: OFFLINE_MESHCORE_IDENTITY_ID,
    };
  }
  const safe = id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48);
  return {
    meshtastic: `mp:${safe}:mt`.slice(0, 128),
    meshcore: `mp:${safe}:mc`.slice(0, 128),
  };
}
