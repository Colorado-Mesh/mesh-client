import { hexToBytesExact } from '@/shared/hexBytes';

import { removeMeshcoreContactFromRadio } from '../../hooks/meshcore/meshcoreHookPreamble';
import { connectionDriver } from '../drivers/ConnectionDriver';
import { loadPersistedMeshcoreSelfNodeId } from '../meshcoreLastSelfNodeId';
import { clearMeshcoreLocallyDeletedContact } from '../meshcoreLocallyDeletedContacts';
import { addMeshcoreNodeContactToRadio } from '../meshcoreRoomLoginPathSync';
import { getMeshProfileState } from '../meshProfiles/meshProfileStore';
import type { IdentityId, MeshNode } from '../types';
import type { MeshCoreConnection } from './meshcoreHookTypes';
import { saveMeshcoreContactOnRadio } from './meshcoreLiveContactPersist';
import { serializeMeshcoreUserMessage } from './meshcoreMessageI18n';

/**
 * Adds a contact to the connected radio or removes it there, and saves the new state.
 * Failure point: no connection, or the radio refuses. It throws, and the saved state stays.
 */
export async function setMeshcoreContactOnRadio(
  identityId: IdentityId,
  node: MeshNode,
  publicKeyHex: string,
  onRadio: boolean,
): Promise<void> {
  const conn = connectionDriver.getHandle(identityId) as MeshCoreConnection | null;
  const publicKey = hexToBytesExact(publicKeyHex, 32);
  if (!conn || !publicKey) {
    throw new Error(serializeMeshcoreUserMessage('meshcore.errors.notConnected'));
  }
  const { activeProfileId } = getMeshProfileState();
  if (onRadio) {
    await addMeshcoreNodeContactToRadio(conn, publicKey, node);
    clearMeshcoreLocallyDeletedContact(node.node_id, activeProfileId);
  } else {
    const radioId = loadPersistedMeshcoreSelfNodeId();
    await removeMeshcoreContactFromRadio(conn, publicKey, radioId, activeProfileId);
  }
  await saveMeshcoreContactOnRadio(identityId, node.node_id, publicKeyHex, node.hw_model, onRadio);
}
