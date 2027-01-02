/**
 * Persist MeshCore live advert / contact events to SQLite when legacy conn handlers
 * are skipped (driver + PacketRouter path).
 *
 * Failure point: DB IPC — logged; Zustand store remains authoritative for UI.
 * Fallback: skip DB write; reconnect refreshContacts repairs rows.
 */
import { bytesToHex } from '@/shared/hexBytes';
import type { MeshProfileId } from '@/shared/hobbyistGapsContracts';

import { useNodeStore } from '../../stores/nodeStore';
import { usePositionHistoryStore } from '../../stores/positionHistoryStore';
import { errLikeToLogString } from '../errLikeToLogString';
import { shouldPreserveStaticGpsForSelfNode } from '../gpsSource';
import { getIdentityNode } from '../identityStoreReads';
import { loadPersistedMeshcoreSelfNodeId } from '../meshcoreLastSelfNodeId';
import {
  shouldApplyMeshcoreContact,
  showMeshcoreLocallyDeletedContact,
} from '../meshcoreLocallyDeletedContacts';
import {
  CONTACT_TYPE_LABELS,
  mergeHwModelOnContactUpdate,
  meshcoreContactTypeFromHwModel,
  meshcoreIsPlaceholderNodeLongName,
  meshcoreIsSyntheticPlaceholderPubKeyHex,
  meshcoreMinimalNodeFromAdvertEvent,
  pubkeyToNodeId,
} from '../meshcoreUtils';
import { getMeshProfileState } from '../meshProfiles/meshProfileStore';
import { mergeMeshcoreLastHeardFromAdvert } from '../nodeStatus';
import type { NodeInfoEvent } from '../protocols/Protocol';
import { MAX_MESH_ENTITY_CAP, setWithMaxSize } from '../sessionMemoryCaps';
import type { IdentityId } from '../types';
import { registerMeshcorePubKey } from './meshcorePubKeyRegistry';

const MESHCORE_COORD_SCALE = 1e6;

const liveAdvertNamesByNodeId = new Map<number, string>();

/** Non-empty, non-placeholder advert name to write to SQLite; otherwise omit the column. */
function persistableMeshcoreAdvertName(
  longName: string | undefined,
  nodeId: number,
): string | undefined {
  const trim = typeof longName === 'string' && longName.trim() ? longName.trim() : undefined;
  if (!trim || meshcoreIsPlaceholderNodeLongName(trim, nodeId)) return undefined;
  return trim;
}

/** Keep the last real advert name so PathUpdated rebuilds can merge independently of nicknames. */
export function rememberMeshcoreLiveAdvertName(
  nodeId: number,
  name: string | null | undefined,
): void {
  const persistable = persistableMeshcoreAdvertName(name ?? undefined, nodeId);
  if (persistable) {
    setWithMaxSize(liveAdvertNamesByNodeId, nodeId, persistable, MAX_MESH_ENTITY_CAP);
  }
}

export function rememberedMeshcoreLiveAdvertName(nodeId: number): string | undefined {
  return liveAdvertNamesByNodeId.get(nodeId);
}

/** Drop one node's remembered advert name (contact delete). */
export function forgetMeshcoreLiveAdvertName(nodeId: number): void {
  liveAdvertNamesByNodeId.delete(nodeId);
}

export function resetMeshcoreLiveAdvertNames(): void {
  liveAdvertNamesByNodeId.clear();
}

export function meshcoreLiveAdvertNameCacheSize(): number {
  return liveAdvertNamesByNodeId.size;
}

export function resetMeshcoreLiveAdvertNamesForTests(): void {
  resetMeshcoreLiveAdvertNames();
}

export interface PersistMeshcoreNodeInfoOpts {
  /** MeshCore contact type from advert (138) when known. */
  contactType?: number;
  latitudeDeg?: number | null;
  longitudeDeg?: number | null;
}

/** Two keys can have the same node id. A placeholder is no key, the real one may replace it. */
export function isOtherMeshcoreContactKey(
  savedKeyHex: string | undefined,
  publicKeyHex: string,
): boolean {
  return (
    savedKeyHex?.length === 64 &&
    !meshcoreIsSyntheticPlaceholderPubKeyHex(savedKeyHex) &&
    savedKeyHex.toLowerCase() !== publicKeyHex.toLowerCase()
  );
}

/**
 * Saves whether the radio has a contact, unless it is removed in the profile of the radio. A new row
 * gets what the app heard of the contact.
 */
export async function saveMeshcoreContactOnRadio(
  identityId: IdentityId,
  nodeId: number,
  publicKeyHex: string,
  hwModel: string | undefined,
  onRadio: boolean,
  profileId: MeshProfileId | null,
): Promise<void> {
  const on_radio = onRadio ? 1 : 0;
  const row = await window.electronAPI.db.getMeshcoreContactById(identityId, nodeId);
  if (isOtherMeshcoreContactKey(row?.public_key, publicKeyHex)) return;
  if (row?.on_radio === on_radio || !shouldApplyMeshcoreContact(nodeId, profileId)) return;
  const node = getIdentityNode(identityId, nodeId);
  await window.electronAPI.db.saveMeshcoreContact({
    identity_id: identityId,
    node_id: nodeId,
    public_key: publicKeyHex,
    // The database then refuses another key too; it takes a placeholder for one.
    create_only: !meshcoreIsSyntheticPlaceholderPubKeyHex(row?.public_key ?? ''),
    // Without them the database saves 0 for both.
    contact_type: row?.contact_type || meshcoreContactTypeFromHwModel(hwModel ?? ''),
    contact_flags: row?.contact_flags,
    ...(row
      ? {}
      : {
          adv_name: rememberedMeshcoreLiveAdvertName(nodeId),
          last_advert: node?.last_heard,
          adv_lat: node?.latitude,
          adv_lon: node?.longitude,
        }),
    on_radio,
  });
}

/**
 * After PacketRouter `upsertNode`, mirror legacy event 128/138 SQLite + pubkey registry side effects.
 */
export function persistMeshcoreNodeInfoAfterAdvert(
  identityId: IdentityId,
  event: NodeInfoEvent,
  opts?: PersistMeshcoreNodeInfoOpts,
): void {
  const publicKey = event.publicKey;
  if (!(publicKey instanceof Uint8Array) || publicKey.length !== 32) {
    console.debug(
      `[meshcoreLiveContactPersist] skip advert nodeId=${event.nodeId}: invalid publicKey`,
    );
    return;
  }

  const nodeId = event.nodeId > 0 ? event.nodeId : pubkeyToNodeId(publicKey);
  if (nodeId === 0) return;
  const { activeProfileId } = getMeshProfileState();
  const tombstoned = !shouldApplyMeshcoreContact(nodeId);
  if (tombstoned) {
    // Live radio advert (128/138 / RF) means the companion re-added the contact.
    showMeshcoreLocallyDeletedContact(nodeId);
  }

  registerMeshcorePubKey(nodeId, publicKey);

  const nowSec = Math.floor(Date.now() / 1000);
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Identity bucket may be absent at runtime.
  const existingRecord = useNodeStore.getState().nodes[identityId]?.[nodeId];
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Node may be absent when its identity bucket is missing.
  const existingLastHeard = existingRecord?.lastHeardAt;
  const rawAdvertSec =
    event.lastHeardAt != null && Number.isFinite(event.lastHeardAt) && event.lastHeardAt > 0
      ? Math.floor(event.lastHeardAt)
      : undefined;
  const lastAdvert = mergeMeshcoreLastHeardFromAdvert(
    rawAdvertSec,
    existingLastHeard ?? nowSec,
    nowSec,
  );

  const preserveStaticSelf = shouldPreserveStaticGpsForSelfNode(
    nodeId,
    loadPersistedMeshcoreSelfNodeId(),
  );
  // Store typings treat the bucket/node as always present; runtime may still lack the row.
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Node may be absent at runtime.
  const existingLat = existingRecord?.latitude ?? null;
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Node may be absent at runtime.
  const existingLon = existingRecord?.longitude ?? null;
  // Persist advert coords from the radio when present; static GPS is display-only (nodeStore / overlay).
  const latDeg = opts?.latitudeDeg ?? existingLat;
  const lonDeg = opts?.longitudeDeg ?? existingLon;

  if (
    !preserveStaticSelf &&
    latDeg != null &&
    lonDeg != null &&
    Number.isFinite(latDeg) &&
    Number.isFinite(lonDeg) &&
    latDeg !== 0 &&
    lonDeg !== 0
  ) {
    usePositionHistoryStore.getState().recordPosition(nodeId, latDeg, lonDeg);
  }

  const contactType = opts?.contactType ?? event.contactType;
  const built = meshcoreMinimalNodeFromAdvertEvent(publicKey, {
    nowSec,
    advLat: latDeg != null && latDeg !== 0 ? Math.round(latDeg * MESHCORE_COORD_SCALE) : undefined,
    advLon: lonDeg != null && lonDeg !== 0 ? Math.round(lonDeg * MESHCORE_COORD_SCALE) : undefined,
    lastAdvert: rawAdvertSec,
    contactType,
    advName: event.longName,
  });

  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Runtime guard protects external or callback-mutated state.
  if (!existingRecord || tombstoned) {
    if (built) {
      let advName = persistableMeshcoreAdvertName(event.longName, nodeId) ?? null;
      if (!advName) {
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Node may be absent when its identity bucket is missing.
        const stored = existingRecord?.longName?.trim();
        if (stored && !meshcoreIsPlaceholderNodeLongName(stored, nodeId)) {
          advName = stored;
        }
      }
      rememberMeshcoreLiveAdvertName(nodeId, advName);
      void window.electronAPI.db
        .saveMeshcoreContact({
          identity_id: identityId,
          node_id: nodeId,
          public_key: bytesToHex(publicKey),
          adv_name: advName,
          contact_type: built.contactType,
          last_advert: lastAdvert,
          adv_lat: built.persistAdvLatDeg,
          adv_lon: built.persistAdvLonDeg,
          nickname: null,
          on_radio: event.onRadio === undefined ? null : Number(event.onRadio),
        })
        .catch((e: unknown) => {
          console.warn(
            'mcL0892 [meshcoreLiveContactPersist] saveMeshcoreContact (new) ' +
              errLikeToLogString(e),
          );
        });
    }
    return;
  }

  // Persist a real on-air name even when the store already has one (PacketRouter upserts
  // before this runs; companion getContacts often keeps the old advName). Empty / Node-HEX
  // 128 payloads must not wipe a known name.
  const persistAdvName = persistableMeshcoreAdvertName(event.longName, nodeId);
  rememberMeshcoreLiveAdvertName(nodeId, persistAdvName);
  const existingHw = existingRecord.hwModel;
  let hwModel = existingHw;
  if (contactType != null && Number.isFinite(contactType)) {
    const newHw = CONTACT_TYPE_LABELS[Math.floor(contactType)] ?? 'Unknown';
    const merged = mergeHwModelOnContactUpdate(existingHw, newHw);
    hwModel = merged;
    if (merged !== existingHw) {
      const mergedType = meshcoreContactTypeFromHwModel(merged);
      if (mergedType !== undefined) {
        void window.electronAPI.db
          .updateMeshcoreContactType(identityId, nodeId, mergedType)
          .catch((e: unknown) => {
            console.warn(
              'mcL0893 [meshcoreLiveContactPersist] updateMeshcoreContactType ' +
                errLikeToLogString(e),
            );
          });
      }
    }
  }

  void window.electronAPI.db
    .updateMeshcoreContactAdvert(identityId, nodeId, lastAdvert, latDeg, lonDeg, persistAdvName)
    .then(() => {
      if (event.onRadio === undefined) return;
      return saveMeshcoreContactOnRadio(
        identityId,
        nodeId,
        bytesToHex(publicKey),
        hwModel,
        event.onRadio,
        activeProfileId,
      );
    })
    .catch((e: unknown) => {
      console.warn(
        'mcL0894 [meshcoreLiveContactPersist] updateMeshcoreContactAdvert ' + errLikeToLogString(e),
      );
    });
}

/** Path-updated (129): insert minimal contact when node was unknown. */
export function persistMeshcorePathUpdatedNewContact(
  identityId: IdentityId,
  nodeId: number,
  publicKey: Uint8Array,
  lastAdvertSec: number,
): void {
  if (nodeId === 0 || publicKey.length !== 32) return;
  if (!shouldApplyMeshcoreContact(nodeId)) return;
  registerMeshcorePubKey(nodeId, publicKey);
  void window.electronAPI.db
    .saveMeshcoreContact({
      identity_id: identityId,
      node_id: nodeId,
      public_key: bytesToHex(publicKey),
      adv_name: null,
      contact_type: 0,
      last_advert: lastAdvertSec,
      adv_lat: null,
      adv_lon: null,
      nickname: null,
      on_radio: 1,
    })
    .catch((e: unknown) => {
      console.warn(
        'mcL0895 [meshcoreLiveContactPersist] saveMeshcoreContact (path 129) ' +
          errLikeToLogString(e),
      );
    });
}
