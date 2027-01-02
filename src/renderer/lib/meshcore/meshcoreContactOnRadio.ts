import { bytesToHex, hexToBytesExact } from '@/shared/hexBytes';
import { withTimeout } from '@/shared/withTimeout';

import { removeMeshcoreContactFromRadio } from '../../hooks/meshcore/meshcoreHookPreamble';
import { connectionDriver } from '../drivers/ConnectionDriver';
import { loadPersistedMeshcoreSelfNodeId } from '../meshcoreLastSelfNodeId';
import { clearMeshcoreLocallyDeletedContact } from '../meshcoreLocallyDeletedContacts';
import { addMeshcoreNodeContactToRadio } from '../meshcoreRoomLoginPathSync';
import { MESHCORE_CONTACT_FLAG_FAVORITE } from '../meshcoreTelemetryPrivacy';
import { getMeshProfileState } from '../meshProfiles/meshProfileStore';
import { MESHCORE_ROOM_LOGIN_PATH_SYNC_TIMEOUT_MS } from '../timeConstants';
import type { IdentityId, MeshNode } from '../types';
import type { MeshCoreConnection } from './meshcoreHookTypes';
import { getMeshcoreContacts, isCompleteMeshcoreContactList } from './meshcoreInitContacts';
import {
  isOtherMeshcoreContactKey,
  saveMeshcoreContactOnRadio,
} from './meshcoreLiveContactPersist';
import { serializeMeshcoreUserMessage } from './meshcoreMessageI18n';

/** Throws when the list is incomplete and does not have the key. */
async function isMeshcoreContactListed(
  conn: MeshCoreConnection,
  publicKey: Uint8Array,
): Promise<boolean> {
  const contacts = await withTimeout(
    getMeshcoreContacts(conn),
    MESHCORE_ROOM_LOGIN_PATH_SYNC_TIMEOUT_MS,
    'addToRadioGetContacts',
  );
  const hex = bytesToHex(publicKey);
  if (contacts.some((c) => bytesToHex(c.publicKey) === hex)) return true;
  if (isCompleteMeshcoreContactList(contacts)) return false;
  throw new Error(serializeMeshcoreUserMessage({ key: 'nodeDetailModal.addToRadioFailed' }));
}

/**
 * Adds a contact to the connected radio or removes it there, and saves the new state. A contact
 * that the radio already has keeps the name, route and flags that it has there.
 * Failure point: no connection, another key has the node id, or the radio refuses. It throws,
 * and the saved state stays.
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
  const radioId = loadPersistedMeshcoreSelfNodeId();
  const row = await window.electronAPI.db.getMeshcoreContactById(identityId, node.node_id);
  if (isOtherMeshcoreContactKey(row?.public_key, publicKeyHex)) {
    throw new Error(serializeMeshcoreUserMessage({ key: 'qrIngest.meshcoreContactKeyCollision' }));
  }
  if (onRadio) {
    if (!(await isMeshcoreContactListed(conn, publicKey))) {
      await addMeshcoreNodeContactToRadio(
        conn,
        publicKey,
        // The name of the node can be a nickname.
        { ...node, long_name: row?.adv_name || node.long_name },
        undefined,
        row?.favorited ? MESHCORE_CONTACT_FLAG_FAVORITE : 0,
      );
    }
    clearMeshcoreLocallyDeletedContact(node.node_id, activeProfileId);
  } else {
    await removeMeshcoreContactFromRadio(conn, publicKey, radioId, activeProfileId);
  }
  await saveMeshcoreContactOnRadio(identityId, node.node_id, publicKeyHex, node.hw_model, onRadio);
}
