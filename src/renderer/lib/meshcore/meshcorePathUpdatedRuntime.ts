import type { MeshProfileId } from '@/shared/hobbyistGapsContracts';
import { meshcoreRadioContactRoute } from '@/shared/meshcorePathHash';

import {
  meshcoreContactRawFromDevice,
  retryRadioRemoveDeletedContacts,
} from '../../hooks/meshcore/meshcoreHookPreamble';
import { usePathHistoryStore } from '../../stores/pathHistoryStore';
import { errLikeToLogString } from '../errLikeToLogString';
import type {
  MeshCoreConnection,
  MeshCoreContactRaw,
  MeshCoreSelfInfo,
} from '../meshcore/meshcoreHookTypes';
import {
  getMeshcoreContacts,
  isCompleteMeshcoreContactList,
} from '../meshcore/meshcoreInitContacts';
import { meshcoreContactListOrigin } from '../meshcoreLocallyDeletedContacts';
import { meshcoreContactOutPathBytesForTrace } from '../meshcoreRadioContactPath';
import { meshcoreInferHopsFromOutPath, pubkeyToNodeId } from '../meshcoreUtils';
import type { MeshNode } from '../types';

/** Path updates change hop counts; coalesce bursts before the full contact rebuild. */
export const MESHCORE_PATH_UPDATED_CONTACTS_REBUILD_DEBOUNCE_MS = 2000;

/**
 * Refresh outPath bytes for one contact after path-updated (129) so trace/ping can proceed.
 *
 * Failure point: `getContacts` timeout — logged; pending path update retried on debounced refresh.
 * Fallback: {@link rebuildMeshcoreContactsAfterPathUpdated}.
 */
export async function refreshMeshcoreOutPathAfterPathUpdated(
  conn: MeshCoreConnection,
  nodeId: number,
  outPathMapRef: Map<number, Uint8Array>,
  pathUpdatePending: Set<number>,
  /**
   * Returns the live map of the last `outPathLen` byte read per contact; a zero-hop route has
   * a length but no path bytes. An accessor, not the map: a staged contacts rebuild can replace
   * the map while `getContacts` is awaited, and the length must land in the current one.
   */
  getRadioContactPathLenByNode?: () => Map<number, number>,
): Promise<void> {
  try {
    const contactsRaw = await conn.getContacts();
    const contacts = contactsRaw.map(meshcoreContactRawFromDevice);
    for (const contact of contacts) {
      const cNodeId = pubkeyToNodeId(contact.publicKey);
      if (cNodeId !== nodeId) continue;
      if (typeof contact.outPathLen === 'number' && Number.isFinite(contact.outPathLen)) {
        getRadioContactPathLenByNode?.().set(cNodeId, contact.outPathLen);
      }
      const sliced = meshcoreContactOutPathBytesForTrace(contact);
      if (sliced.length > 0) {
        outPathMapRef.set(cNodeId, sliced);
        const pathBytes = Array.from(sliced);
        const hops = meshcoreInferHopsFromOutPath(contact) ?? Math.max(0, pathBytes.length - 1);
        usePathHistoryStore.getState().recordPathUpdated(cNodeId, pathBytes, hops, false);
        pathUpdatePending.delete(cNodeId);
      }
      break;
    }
  } catch (e) {
    console.warn(
      'mcL0896 [meshcorePathUpdatedRuntime] getContacts refresh failed ' + errLikeToLogString(e),
    );
  }
}

export interface MeshcoreContactsRebuildDeps {
  conn: MeshCoreConnection;
  buildNodesFromContacts: (
    contacts: MeshCoreContactRaw[],
    profileId: MeshProfileId | null,
    opts?: {
      self?: MeshCoreSelfInfo | null;
      myNodeId?: number;
      previousNodes?: Map<number, MeshNode>;
      contactsFromRadio?: boolean;
      radioSnapshotBefore?: string;
    },
  ) => Promise<Map<number, MeshNode>>;
  self: MeshCoreSelfInfo | null;
  myNodeId: number;
  previousNodes: Map<number, MeshNode>;
  /** Node ids that saw path-updated (129) since the last rebuild; consumed by this call. */
  pendingPathUpdateNodeIds: Set<number>;
  /** `complete`: no contact of the list was lost on the way. */
  onContacts: (contacts: MeshCoreContactRaw[], complete: boolean) => void;
  onNodes: (nodes: Map<number, MeshNode>) => void;
  /** Re-queue pending ids when the rebuild throws so their path history isn't lost until the next 129. */
  onPendingRetained?: (nodeIds: Set<number>) => void;
}

/**
 * Full contact rebuild after a burst of path-updated (129) pushes, so hop counts and
 * `outPathLen` reflect the new routes and path history gets one row per updated node.
 *
 * Failure point: `getContacts` / rebuild rejection — logged; the previous node map stays in
 * place and the next path update schedules another rebuild.
 */
export async function rebuildMeshcoreContactsAfterPathUpdated(
  deps: MeshcoreContactsRebuildDeps,
): Promise<void> {
  try {
    const list = meshcoreContactListOrigin(deps.myNodeId);
    const radioSnapshotBefore = new Date().toISOString();
    const contactsRaw = await getMeshcoreContacts(deps.conn);
    const contacts = await retryRadioRemoveDeletedContacts(deps.conn, contactsRaw, list);
    const complete = isCompleteMeshcoreContactList(contactsRaw);
    deps.onContacts(contacts, complete);
    const newNodes = await deps.buildNodesFromContacts(contacts, list.profileId, {
      self: deps.self,
      myNodeId: deps.myNodeId,
      previousNodes: deps.previousNodes,
      // These contacts come from a live `getContacts` dump; preserve `on_radio=1` so a
      // path-updated rebuild does not wipe on-radio state after a successful sync.
      contactsFromRadio: true,
      radioSnapshotBefore: complete ? radioSnapshotBefore : undefined,
    });
    deps.onNodes(newNodes);
    for (const contact of contacts) {
      const nodeId = pubkeyToNodeId(contact.publicKey);
      if (!deps.pendingPathUpdateNodeIds.has(nodeId)) continue;
      const sliced = meshcoreContactOutPathBytesForTrace(contact);
      if (sliced.length === 0) continue;
      // Displayed hops keep the lowest count ever seen, so a route brings its own.
      const hops =
        meshcoreRadioContactRoute(contact.outPathLen)?.hopCount ??
        newNodes.get(nodeId)?.hops_away ??
        0;
      usePathHistoryStore.getState().recordPathUpdated(nodeId, Array.from(sliced), hops, false);
    }
  } catch (e) {
    console.warn(
      'mcL0897 [meshcorePathUpdatedRuntime] debounced contacts refresh error ' +
        errLikeToLogString(e),
    );
    // The caller already drained these ids into a fresh set, so a rejection here would otherwise
    // discard them until another 129 arrives; hand them back so path history can retry.
    if (deps.pendingPathUpdateNodeIds.size > 0) {
      deps.onPendingRetained?.(deps.pendingPathUpdateNodeIds);
    }
  }
}
