import { bytesToHex, hexToBytesExact } from '@/shared/hexBytes';
import { withTimeout } from '@/shared/withTimeout';

import { removeMeshcoreContactFromRadio } from '../../hooks/meshcore/meshcoreHookPreamble';
import { connectionDriver } from '../drivers/ConnectionDriver';
import { loadPersistedMeshcoreSelfNodeId } from '../meshcoreLastSelfNodeId';
import { clearMeshcoreLocallyDeletedContact } from '../meshcoreLocallyDeletedContacts';
import { addMeshcoreNodeContactToRadio } from '../meshcoreRoomLoginPathSync';
import {
  MESHCORE_CONTACT_FLAG_FAVORITE,
  MESHCORE_CONTACT_FLAG_REMOTE_CLI,
} from '../meshcoreTelemetryPrivacy';
import { CONTACT_TYPE_LABELS, meshcoreContactTypeFromHwModel } from '../meshcoreUtils';
import { getMeshProfileState } from '../meshProfiles/meshProfileStore';
import { MESHCORE_ROOM_LOGIN_PATH_SYNC_TIMEOUT_MS } from '../timeConstants';
import type { IdentityId, MeshNode } from '../types';
import type { MeshCoreConnection, MeshCoreContactRaw } from './meshcoreHookTypes';
import { getMeshcoreContacts, isCompleteMeshcoreContactList } from './meshcoreInitContacts';
import {
  isOtherMeshcoreContactKey,
  saveMeshcoreContactOnRadio,
} from './meshcoreLiveContactPersist';
import { serializeMeshcoreUserMessage } from './meshcoreMessageI18n';

export type MeshcoreContactFlagsListener = (
  conn: MeshCoreConnection,
  nodeId: number,
  flags: number,
) => void;

let contactFlagsListener: MeshcoreContactFlagsListener | null = null;

/**
 * The runtime writes the flags of the last contact list back with a route. The listener gets the
 * flags that a contact has after `setMeshcoreContactOnRadio`.
 */
export function registerMeshcoreContactFlagsListener(
  listener: MeshcoreContactFlagsListener | null,
): void {
  contactFlagsListener = listener;
}

/** Throws when the list is incomplete and does not have the key. */
async function findListedMeshcoreContact(
  conn: MeshCoreConnection,
  publicKey: Uint8Array,
): Promise<MeshCoreContactRaw | undefined> {
  const contacts = await withTimeout(
    getMeshcoreContacts(conn),
    MESHCORE_ROOM_LOGIN_PATH_SYNC_TIMEOUT_MS,
    'addToRadioGetContacts',
  );
  const hex = bytesToHex(publicKey);
  const listed = contacts.find((c) => bytesToHex(c.publicKey) === hex);
  if (listed || isCompleteMeshcoreContactList(contacts)) return listed;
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
  // The permission to run commands on our radio is only given with its own confirmation.
  let flags =
    ((row?.contact_flags ?? 0) & ~MESHCORE_CONTACT_FLAG_REMOTE_CLI) |
    (row?.favorited ? MESHCORE_CONTACT_FLAG_FAVORITE : 0);
  if (onRadio) {
    const listed = await findListedMeshcoreContact(conn, publicKey);
    if (listed) {
      flags = listed.flags;
    } else {
      const type = row?.contact_type || meshcoreContactTypeFromHwModel(node.hw_model) || 0;
      await addMeshcoreNodeContactToRadio(
        conn,
        publicKey,
        {
          ...node,
          // The name of the node can be a nickname.
          long_name: row?.adv_name || node.long_name,
          // A contact that was only heard shows no type yet.
          hw_model: CONTACT_TYPE_LABELS[type],
        },
        undefined,
        flags,
      );
    }
    clearMeshcoreLocallyDeletedContact(node.node_id, activeProfileId);
  } else {
    await removeMeshcoreContactFromRadio(conn, publicKey, radioId, activeProfileId);
  }
  contactFlagsListener?.(conn, node.node_id, flags);
  await saveMeshcoreContactOnRadio(
    identityId,
    node.node_id,
    publicKeyHex,
    node.hw_model,
    onRadio,
    activeProfileId,
  );
}
