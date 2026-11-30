import { meshProfileMtMcIdentityIds } from '@/shared/meshProfileIdentityIds';

import { getIdentity } from '../../stores/identityStore';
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

/**
 * SQLite bucket for a MeshCore write: the given (live or tab) identity, else the active mesh
 * profile's history id (Home's offline id when no profile is active). Never Home while a travel
 * profile is active and no identity is known.
 */
export function meshcoreDbIdentityId(identityId: IdentityId | null | undefined): IdentityId {
  return identityId ?? getActiveMeshProfileHistoryIdentityId('meshcore');
}

/** Same as {@link meshcoreDbIdentityId} for Meshtastic profile history. */
export function meshtasticDbIdentityId(identityId: IdentityId | null | undefined): IdentityId {
  return identityId ?? getActiveMeshProfileHistoryIdentityId('meshtastic');
}

/**
 * When mesh profiles are loaded, RF {@link ConnectionDriver.connect} must bind the session to
 * this history bucket so A→B reconnects cannot persist under A's `identity_id`.
 * Returns null when profiles are not loaded yet (legacy transport-key / offline reuse).
 */
export function preferredRfIdentityIdForActiveMeshProfile(
  protocol: 'meshtastic' | 'meshcore',
): IdentityId | null {
  const { activeProfileId, loaded } = getMeshProfileState();
  if (!loaded || !activeProfileId) return null;
  const id = getActiveMeshProfileHistoryIdentityId(protocol);
  return getIdentity(id) ? id : null;
}
