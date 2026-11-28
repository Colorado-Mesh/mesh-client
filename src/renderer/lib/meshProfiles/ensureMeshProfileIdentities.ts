import type { MeshProfileId } from '@/shared/hobbyistGapsContracts';
import { meshProfileMtMcIdentityIds } from '@/shared/meshProfileIdentityIds';

import { addIdentity, getIdentity } from '../../stores/identityStore';
import { meshcoreProtocol } from '../protocols/MeshCoreProtocol';
import { meshtasticProtocol } from '../protocols/MeshtasticProtocol';
import type { MeshProtocol } from '../types';
import { getMeshProfileState } from './meshProfileStore';

const PROFILE_IDENTITY_CREATED_AT = 1;

function ensureProfileIdentity(protocol: MeshProtocol, identityId: string): void {
  if (getIdentity(identityId)) return;
  const adapter = protocol === 'meshtastic' ? meshtasticProtocol : meshcoreProtocol;
  addIdentity({
    id: identityId,
    protocol: adapter,
    signature: '',
    transports: [],
    createdAt: PROFILE_IDENTITY_CREATED_AT,
    lastSeenAt: PROFILE_IDENTITY_CREATED_AT,
  });
}

export function ensureMeshProfileIdentitiesForActiveProfile(): void {
  const { activeProfileId } = getMeshProfileState();
  if (!activeProfileId) return;
  ensureMeshProfileIdentitiesForProfile(activeProfileId);
}

export function ensureMeshProfileIdentitiesForProfile(profileId: MeshProfileId): void {
  const ids = meshProfileMtMcIdentityIds(profileId);
  ensureProfileIdentity('meshtastic', ids.meshtastic);
  ensureProfileIdentity('meshcore', ids.meshcore);
}
