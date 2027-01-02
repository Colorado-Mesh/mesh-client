import { meshcorePackPathLenByte, type MeshcorePathHashMode } from '@/shared/meshcorePathHash';
import { truncateUtf8Bytes } from '@/shared/utf8Text';
import { withTimeout } from '@/shared/withTimeout';

import type { MeshCoreContactRaw } from './meshcore/meshcoreHookTypes';
import { serializeMeshcoreUserMessage } from './meshcore/meshcoreMessageI18n';
import { meshcoreContactOutPathBytesForTrace } from './meshcoreRadioContactPath';
import { isMeshcoreTableFullError } from './meshcoreRadioErr';
import { meshcoreHashSizeForTraceSeed } from './meshcoreRepeaterTracePath';
import {
  MESHCORE_COORD_SCALE,
  meshcoreContactTypeFromHwModel,
  pubkeyToNodeId,
} from './meshcoreUtils';
import { MESHCORE_ROOM_LOGIN_PATH_SYNC_TIMEOUT_MS } from './timeConstants';
import type { MeshNode } from './types';

/** v1.19 firmware keeps 31 usable bytes in the 32-byte contact name field. */
const MESHCORE_CONTACT_NAME_MAX_BYTES = 31;

/** Companion connection surface needed to push a route before SendLogin. */
export interface MeshcoreRoomLoginPathSyncConn {
  getContacts(): Promise<MeshCoreContactRaw[]>;
  setContactPath(contact: MeshCoreContactRaw, path: number[]): Promise<void>;
  addOrUpdateContact?(
    publicKey: Uint8Array,
    type: number,
    flags: number,
    outPathLen: number,
    outPath: Uint8Array,
    advName: string,
    lastAdvert: number,
    advLat: number,
    advLon: number,
  ): Promise<void>;
  removeContact?(pubKey: Uint8Array): Promise<void>;
}

/**
 * Force companion `ContactInfo.sync_since = 0` so room login requests the ring-buffer catch-up.
 * Firmware only zeroes sync_since on *new* contacts; updates preserve the watermark.
 * Failure point: remove/re-add fails — caller continues login (may still get live posts).
 */
export async function resetMeshcoreRoomCompanionSyncSinceForCatchUp(
  conn: MeshcoreRoomLoginPathSyncConn,
  nodeId: number,
  pubKey: Uint8Array,
  signal?: AbortSignal,
): Promise<'reset' | 'skipped' | 'failed'> {
  const removeContact = conn.removeContact;
  const addOrUpdate = conn.addOrUpdateContact;
  if (!removeContact || !addOrUpdate) return 'skipped';
  if (signal?.aborted) return 'skipped';
  let contact: MeshCoreContactRaw | undefined;
  try {
    const contacts = await withTimeout(
      conn.getContacts(),
      MESHCORE_ROOM_LOGIN_PATH_SYNC_TIMEOUT_MS,
      'meshcoreRoomSyncSinceResetGetContacts',
    );
    contact = findRadioContact(contacts, nodeId);
  } catch (e: unknown) {
    console.debug('[renderer/lib/meshcoreRoomLoginPathSync] catch:', e);

    return 'failed';
  }
  if (!contact) return 'skipped';
  if (signal?.aborted) return 'skipped';
  const existing = contact;
  try {
    await withTimeout(
      removeContact.call(conn, pubKey),
      MESHCORE_ROOM_LOGIN_PATH_SYNC_TIMEOUT_MS,
      'meshcoreRoomSyncSinceResetRemove',
    );
  } catch (e: unknown) {
    console.warn(
      'mcL0928 [meshcoreRoomLoginPathSync] sync_since catch-up remove failed ' +
        (e instanceof Error ? e.message : String(e)),
    );
    return 'failed';
  }
  const addContact = (): Promise<void> =>
    withTimeout(
      addOrUpdate.call(
        conn,
        pubKey,
        existing.type,
        existing.flags,
        existing.outPathLen ?? 0,
        existing.outPath instanceof Uint8Array
          ? packContactOutPath(existing.outPath)
          : new Uint8Array(64),
        existing.advName,
        existing.lastAdvert,
        existing.advLat,
        existing.advLon,
      ),
      MESHCORE_ROOM_LOGIN_PATH_SYNC_TIMEOUT_MS,
      'meshcoreRoomSyncSinceResetAdd',
    );
  // Once remove succeeds, always try to restore the contact (retry once). Do not abort
  // between remove and add — that would drop the room from the companion table.
  try {
    await addContact();
    return 'reset';
  } catch (e: unknown) {
    console.warn(
      'mcL0929 [meshcoreRoomLoginPathSync] sync_since catch-up add failed, retrying restore ' +
        (e instanceof Error ? e.message : String(e)),
    );
    try {
      await addContact();
      return 'reset';
    } catch (e2: unknown) {
      console.warn(
        'mcL0930 [meshcoreRoomLoginPathSync] sync_since catch-up restore failed; contact may be missing ' +
          (e2 instanceof Error ? e2.message : String(e2)),
      );
      return 'failed';
    }
  }
}

function packContactOutPath(path: Uint8Array): Uint8Array {
  const buf = new Uint8Array(64);
  buf.set(path.subarray(0, 64));
  return buf;
}

/**
 * Encode `out_path_len` for companion `addOrUpdateContact` from outbound path bytes and path-hash
 * width (1/2/3 bytes):
 * - 1-byte mode stores `hops = max(0, bytes - 1)` (legacy format includes destination hash byte).
 * - 2-byte and 3-byte modes pack `(hashSizeCode << 6) | hopCount` where `hopCount = floor(bytes / hashSize)`.
 */
export function encodePathLenByte(pathBytes: Uint8Array, hashSizeBytes: 1 | 2 | 3): number {
  const clampedLen = Math.min(64, pathBytes.length);
  if (clampedLen === 0) return meshcorePackPathLenByte(0, hashSizeBytes);
  if (hashSizeBytes === 1) {
    return meshcorePackPathLenByte(Math.max(0, clampedLen - 1), 1);
  }
  const hopCount = Math.max(1, Math.floor(clampedLen / hashSizeBytes));
  return meshcorePackPathLenByte(hopCount, hashSizeBytes);
}

async function pushRouteToRadioContact(
  conn: MeshcoreRoomLoginPathSyncConn,
  contact: MeshCoreContactRaw,
  pubKey: Uint8Array,
  path: Uint8Array,
  packedPathLen?: number,
  companionPathHashMode?: MeshcorePathHashMode | null,
): Promise<void> {
  // Runtime evidence: setContactPath can hang 25s+ on BLE; addOrUpdateContact is reliable.
  if (conn.addOrUpdateContact) {
    let outPathLen = packedPathLen;
    if (outPathLen == null && path.length > 0) {
      // Decode contact.outPathLen via meshcoreRadioContactRoute (accepts both unsigned 0..0xbf and
      // negative int8 3-byte descriptors -127..-107) and fall back to companion pathHashMode.
      const hashSize = meshcoreHashSizeForTraceSeed(contact.outPathLen, companionPathHashMode);
      outPathLen = encodePathLenByte(path, hashSize);
    }
    await conn.addOrUpdateContact(
      pubKey,
      contact.type,
      contact.flags,
      outPathLen ?? 0,
      packContactOutPath(path),
      contact.advName,
      contact.lastAdvert,
      contact.advLat,
      contact.advLon,
    );
    return;
  }
  await conn.setContactPath(contact, Array.from(path));
}

export interface MeshcoreRoomLoginPathSyncResult {
  synced: boolean;
  pathByteLen: number;
  reason: 'direct' | 'no_path' | 'synced' | 'sync_failed';
  error?: string;
  /** A push was rejected with ERR_CODE_TABLE_FULL (radio contact table full). */
  tableFull?: boolean;
}

function findRadioContact(
  contacts: MeshCoreContactRaw[],
  nodeId: number,
): MeshCoreContactRaw | undefined {
  return contacts.find((c) => pubkeyToNodeId(c.publicKey) === nodeId);
}

function publicKeysEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/** Length-byte-owned slice only — leftover buffer bytes after a zero-hop / unknown route are ignored. */
function pathBytesFromRadioContact(contact: MeshCoreContactRaw): Uint8Array {
  return meshcoreContactOutPathBytesForTrace(contact);
}

function buildContactFromNode(
  pubKey: Uint8Array,
  node: Pick<MeshNode, 'long_name' | 'hw_model' | 'last_heard' | 'latitude' | 'longitude'>,
  opts?: { flags?: number; outPathLen?: number | null },
): MeshCoreContactRaw {
  const type = meshcoreContactTypeFromHwModel(node.hw_model) ?? 3;
  const lat =
    node.latitude != null && Number.isFinite(node.latitude)
      ? Math.round(node.latitude * MESHCORE_COORD_SCALE)
      : 0;
  const lon =
    node.longitude != null && Number.isFinite(node.longitude)
      ? Math.round(node.longitude * MESHCORE_COORD_SCALE)
      : 0;
  return {
    publicKey: pubKey,
    type,
    flags: opts?.flags ?? 0,
    ...(opts?.outPathLen != null ? { outPathLen: opts.outPathLen } : {}),
    // v1.19 firmware forces name[31] = 0, so keep 31 UTF-8 bytes and never split a code point.
    advName: truncateUtf8Bytes(node.long_name, MESHCORE_CONTACT_NAME_MAX_BYTES),
    lastAdvert: node.last_heard,
    advLat: lat,
    advLon: lon,
  };
}

/** meshcore.js writes `outPathLen` as a raw byte; 0xFF is firmware OUT_PATH_UNKNOWN (flood). */
const MESHCORE_OUT_PATH_UNKNOWN = 0xff;

/**
 * Re-add a node evicted from the companion contact table so SendLogin can address it.
 * The route is left unknown (flood); the login reply teaches the radio the path.
 * Failure point: TABLE_FULL — thrown as `meshcore.errors.radioContactTableFull` with `cause`.
 */
export async function addMeshcoreNodeContactToRadio(
  conn: MeshcoreRoomLoginPathSyncConn,
  pubKey: Uint8Array,
  node: Pick<MeshNode, 'long_name' | 'hw_model' | 'last_heard' | 'latitude' | 'longitude'>,
  runSerialized?: <T>(fn: () => Promise<T>) => Promise<T>,
  flags?: number,
): Promise<void> {
  const addOrUpdate = conn.addOrUpdateContact;
  if (!addOrUpdate) {
    throw new Error(serializeMeshcoreUserMessage('meshcore.errors.radioContactMissing'));
  }
  const contact = buildContactFromNode(pubKey, node, { flags });
  const op = () =>
    addOrUpdate.call(
      conn,
      pubKey,
      contact.type,
      contact.flags,
      MESHCORE_OUT_PATH_UNKNOWN,
      new Uint8Array(64),
      contact.advName,
      contact.lastAdvert,
      contact.advLat,
      contact.advLon,
    );
  try {
    await withTimeout(
      runSerialized ? runSerialized(op) : op(),
      MESHCORE_ROOM_LOGIN_PATH_SYNC_TIMEOUT_MS,
      'meshcoreAddNodeContactToRadio',
    );
  } catch (e: unknown) {
    if (isMeshcoreTableFullError(e)) {
      throw new Error(serializeMeshcoreUserMessage('meshcore.errors.radioContactTableFull'), {
        cause: e,
      });
    }
    throw e;
  }
}

/**
 * Point the companion contact at `nodeId` with a zero-hop route, for the Repeaters "Zero-hop"
 * route mode (issue 1566). The written `out_path_len` has zero hops and keeps the path hash size
 * (the contact's own when it holds a route, else the companion's mode), the same size Ping seeds
 * from. Keeps the radio's own type, flags, name and advert fields when the contact is present;
 * adds it from the node when it is not. Returns the packed byte written.
 * Failure point: a read or write error rejects, and the caller sends nothing; TABLE_FULL maps to
 * `meshcore.errors.radioContactTableFull` with the radio error as `cause`.
 */
export async function setMeshcoreRadioContactZeroHop(
  conn: MeshcoreRoomLoginPathSyncConn,
  nodeId: number,
  pubKey: Uint8Array,
  node: Pick<MeshNode, 'long_name' | 'hw_model' | 'last_heard' | 'latitude' | 'longitude'>,
  runSerialized?: <T>(fn: () => Promise<T>) => Promise<T>,
  companionPathHashMode?: MeshcorePathHashMode | null,
): Promise<number> {
  const addOrUpdate = conn.addOrUpdateContact;
  if (!addOrUpdate) {
    throw new Error(serializeMeshcoreUserMessage('meshcore.errors.radioContactMissing'));
  }
  const contacts = await withTimeout(
    conn.getContacts(),
    MESHCORE_ROOM_LOGIN_PATH_SYNC_TIMEOUT_MS,
    'meshcoreZeroHopGetContacts',
  );
  // Match the whole key: two keys can fold to one 32-bit node id, and the write targets `pubKey`.
  const existing = contacts.find(
    (c) => pubkeyToNodeId(c.publicKey) === nodeId && publicKeysEqual(c.publicKey, pubKey),
  );
  const contact = existing ?? buildContactFromNode(pubKey, node);
  const packedPathLen = meshcorePackPathLenByte(
    0,
    meshcoreHashSizeForTraceSeed(existing?.outPathLen, companionPathHashMode),
  );
  const op = () =>
    addOrUpdate.call(
      conn,
      pubKey,
      contact.type,
      contact.flags,
      packedPathLen,
      new Uint8Array(64),
      contact.advName,
      contact.lastAdvert,
      contact.advLat,
      contact.advLon,
    );
  try {
    await withTimeout(
      runSerialized ? runSerialized(op) : op(),
      MESHCORE_ROOM_LOGIN_PATH_SYNC_TIMEOUT_MS,
      'meshcoreZeroHopContactWrite',
    );
  } catch (e: unknown) {
    if (isMeshcoreTableFullError(e)) {
      throw new Error(serializeMeshcoreUserMessage('meshcore.errors.radioContactTableFull'), {
        cause: e,
      });
    }
    throw e;
  }
  return packedPathLen;
}

export interface SyncMeshcoreRoomContactPathOptions {
  /** Companion path.hash.mode (0=1B, 1=2B, 2=3B) for encoding multi-byte out_path_len. */
  companionPathHashMode?: MeshcorePathHashMode | null;
  /** Last known companion contact outPathLen byte (handles signed int8 3-byte descriptors). */
  radioContactPathLen?: number | null;
  /** Last known companion contact flags to preserve on the fast path. */
  contactFlags?: number;
}

/**
 * Push a known multi-hop route to the companion contact table before SendLogin.
 * Failure point: radio contact has outPathLen 0 while UI shows hops — login never reaches the room.
 * Fallback: skip sync for direct (0-hop) rooms.
 */
export async function syncMeshcoreRoomContactPathBeforeLogin(
  conn: MeshcoreRoomLoginPathSyncConn,
  nodeId: number,
  pubKey: Uint8Array,
  node:
    | Pick<
        MeshNode,
        'long_name' | 'hw_model' | 'hops_away' | 'latitude' | 'longitude' | 'last_heard'
      >
    | undefined,
  outPathFromMap: Uint8Array | undefined,
  loginHopsAway: number,
  runSerialized?: <T>(fn: () => Promise<T>) => Promise<T>,
  options?: SyncMeshcoreRoomContactPathOptions,
): Promise<MeshcoreRoomLoginPathSyncResult> {
  const pushWithTimeout = async (
    contact: MeshCoreContactRaw,
    path: Uint8Array,
    label: string,
    packedPathLen?: number,
  ): Promise<void> => {
    const op = () =>
      pushRouteToRadioContact(
        conn,
        contact,
        pubKey,
        path,
        packedPathLen,
        options?.companionPathHashMode,
      );
    if (runSerialized) {
      await withTimeout(runSerialized(op), MESHCORE_ROOM_LOGIN_PATH_SYNC_TIMEOUT_MS, label);
    } else {
      await withTimeout(op(), MESHCORE_ROOM_LOGIN_PATH_SYNC_TIMEOUT_MS, label);
    }
  };
  if (!Number.isFinite(loginHopsAway) || loginHopsAway <= 0) {
    return { synced: false, pathByteLen: 0, reason: 'direct' };
  }

  let path = outPathFromMap && outPathFromMap.length > 0 ? outPathFromMap : new Uint8Array(0);
  let tableFull = false;

  if (path.length > 1 && node) {
    const contact = buildContactFromNode(pubKey, node, {
      flags: options?.contactFlags,
      outPathLen: options?.radioContactPathLen,
    });
    try {
      await pushWithTimeout(contact, path, 'meshcoreRoomLoginPathSyncFast');
      return { synced: true, pathByteLen: path.length, reason: 'synced' };
    } catch (e: unknown) {
      const error = e instanceof Error ? e.message : String(e);
      console.warn(`mcL0931 [meshcoreRoomLoginPathSync] fast path sync failed ${error}`);
      tableFull = isMeshcoreTableFullError(e);
    }
  }

  let contact: MeshCoreContactRaw | undefined;
  try {
    const contacts = await withTimeout(
      conn.getContacts(),
      MESHCORE_ROOM_LOGIN_PATH_SYNC_TIMEOUT_MS,
      'meshcoreRoomLoginPathSyncGetContacts',
    );
    contact = findRadioContact(contacts, nodeId);
    if (path.length === 0 && contact) {
      path = pathBytesFromRadioContact(contact);
    }
  } catch (e: unknown) {
    console.debug('[renderer/lib/meshcoreRoomLoginPathSync] catch:', e);
  }

  if (path.length <= 1 && loginHopsAway > 0) {
    return {
      synced: false,
      pathByteLen: path.length,
      reason: 'no_path',
      ...(tableFull && { tableFull: true }),
    };
  }
  if (path.length === 0) {
    return {
      synced: false,
      pathByteLen: 0,
      reason: 'no_path',
      ...(tableFull && { tableFull: true }),
    };
  }

  if (!contact && node) {
    try {
      const contacts = await withTimeout(
        conn.getContacts(),
        MESHCORE_ROOM_LOGIN_PATH_SYNC_TIMEOUT_MS,
        'meshcoreRoomLoginPathSyncGetContacts2',
      );
      contact =
        findRadioContact(contacts, nodeId) ??
        buildContactFromNode(pubKey, node, {
          flags: options?.contactFlags,
          outPathLen: options?.radioContactPathLen,
        });
    } catch (e: unknown) {
      console.debug('[renderer/lib/meshcoreRoomLoginPathSync] catch:', e);

      contact = buildContactFromNode(pubKey, node, {
        flags: options?.contactFlags,
        outPathLen: options?.radioContactPathLen,
      });
    }
  }

  if (!contact) {
    return {
      synced: false,
      pathByteLen: path.length,
      reason: 'no_path',
      ...(tableFull && { tableFull: true }),
    };
  }

  try {
    await pushWithTimeout(contact, path, 'meshcoreRoomLoginPathSyncPush');
    return {
      synced: true,
      pathByteLen: path.length,
      reason: 'synced',
      ...(tableFull && { tableFull: true }),
    };
  } catch (e: unknown) {
    console.warn(
      `mcL0932 [meshcoreRoomLoginPathSync] path push failed ${e instanceof Error ? e.message : String(e)}`,
    );
    const error = e instanceof Error ? e.message : String(e);
    return {
      synced: false,
      pathByteLen: path.length,
      reason: 'sync_failed',
      error,
      ...((tableFull || isMeshcoreTableFullError(e)) && { tableFull: true }),
    };
  }
}
