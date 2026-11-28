import { meshProfileMtMcIdentityIds } from '@/shared/meshProfileIdentityIds';

import { getOfflineIdentityIdForProtocol } from '../offlineProtocolIdentities';
import type { IdentityId } from '../types';
import { getMeshProfileState } from './meshProfileStore';

/**
 * SQLite / in-memory history bucket for Meshtastic or MeshCore under the active mesh profile.
 * Live RF sessions may still use a connected identity; this id scopes offline/hydrated history.
 */
export function getActiveMeshProfileHistoryIdentityId(
  protocol: 'meshtastic' | 'meshcore',
): IdentityId {
  const { activeProfileId } = getMeshProfileState();
  if (!activeProfileId) return getOfflineIdentityIdForProtocol(protocol);
  const ids = meshProfileMtMcIdentityIds(activeProfileId);
  return protocol === 'meshtastic' ? ids.meshtastic : ids.meshcore;
}
