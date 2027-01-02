/**
 * Coalesce MeshCore chat SQLite persists from high-rate ingest (~250ms window).
 * Enqueue order is preserved on flush; rows are not collapsed.
 */

import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import { MAX_SUPPRESSED_MESHCORE_WRITE_KEYS } from '@/renderer/lib/sessionMemoryCaps';

export const MESHCORE_MESSAGE_WRITE_COALESCE_MS = 250;
const MESHCORE_MESSAGE_WRITE_FLUSH_MAX_PENDING = 200;
const MAX_PENDING_MESHCORE_MESSAGE_WRITES = 2000;

export type MeshcoreMessageWriteRow = Parameters<
  typeof window.electronAPI.db.saveMeshcoreMessage
>[0];

const pending: MeshcoreMessageWriteRow[] = [];
/** Direct saves of messages that waited in `pending`, until main has answered them. */
const unconfirmedSaves = new Set<MeshcoreMessageWriteRow>();
/** Rows a blocked-author replay retracted. In-flight flushes must not write them back. */
const suppressedMeshcoreWriteKeys = new Set<string>();

function rememberSuppressedWriteKey(key: string): void {
  suppressedMeshcoreWriteKeys.delete(key);
  suppressedMeshcoreWriteKeys.add(key);
  while (suppressedMeshcoreWriteKeys.size > MAX_SUPPRESSED_MESHCORE_WRITE_KEYS) {
    const oldest = suppressedMeshcoreWriteKeys.values().next().value;
    if (oldest === undefined) break;
    suppressedMeshcoreWriteKeys.delete(oldest);
  }
}
let coalesceTimer: ReturnType<typeof setTimeout> | undefined;
let flushing = false;
let flushPromise: Promise<void> | null = null;
let capWarned = false;
let lifecycleHooksInstalled = false;

function armTimer(): void {
  if (coalesceTimer != null || flushing) return;
  coalesceTimer = setTimeout(() => {
    coalesceTimer = undefined;
    void flushMeshcoreMessageWrites();
  }, MESHCORE_MESSAGE_WRITE_COALESCE_MS);
}

function clearTimer(): void {
  if (coalesceTimer == null) return;
  clearTimeout(coalesceTimer);
  coalesceTimer = undefined;
}

function meshcoreWriteSuppressKey(row: MeshcoreMessageWriteRow): string {
  return [
    row.identity_id ?? '',
    row.room_server_id ?? '',
    row.timestamp,
    row.payload,
    row.sender_name ?? '',
  ].join('\0');
}

function withoutSuppressed(rows: MeshcoreMessageWriteRow[]): MeshcoreMessageWriteRow[] {
  if (suppressedMeshcoreWriteKeys.size === 0) return rows;
  return rows.filter((row) => !suppressedMeshcoreWriteKeys.has(meshcoreWriteSuppressKey(row)));
}

/** Drain every pending row via sync IPC so quit/reload cannot drop a trailing slice. */
function flushPendingSyncBestEffort(): void {
  clearTimer();
  const syncBatch = window.electronAPI.db.saveMeshcoreMessagesSync;
  if (typeof syncBatch !== 'function') {
    void flushMeshcoreMessageWrites();
    return;
  }
  while (pending.length > 0) {
    const slice = pending.slice(0, MESHCORE_MESSAGE_WRITE_FLUSH_MAX_PENDING);
    try {
      const saved = syncBatch(slice);
      // Acknowledge only an explicit success. `changes === 0` is also a successful INSERT OR IGNORE.
      if (!saved.ok) {
        console.warn(
          'mcL1565 [coalescedMeshcoreMessageWrites] sync flush failed ' + errLikeToLogString(saved),
        );
        break;
      }
      pending.splice(0, slice.length);
    } catch (e: unknown) {
      console.warn(
        'mcL1565 [coalescedMeshcoreMessageWrites] sync flush failed ' + errLikeToLogString(e),
      );
      break;
    }
  }
}

function ensureLifecycleFlushHooks(): void {
  if (lifecycleHooksInstalled || typeof window === 'undefined') return;
  lifecycleHooksInstalled = true;
  const flush = (): void => {
    flushPendingSyncBestEffort();
  };
  window.addEventListener('pagehide', flush);
  window.addEventListener('beforeunload', flush);
}

export function enqueueMeshcoreMessageWrite(
  row: Parameters<typeof window.electronAPI.db.saveMeshcoreMessage>[0],
): void {
  // Vitest: persist synchronously so ingest tests do not timer-drain.
  if (process.env.VITEST === 'true') {
    void persistBatch([row]);
    return;
  }
  ensureLifecycleFlushHooks();
  takeOverUnconfirmedSave(row);
  pending.push(row);
  if (pending.length > MAX_PENDING_MESHCORE_MESSAGE_WRITES) {
    if (!capWarned) {
      capWarned = true;
      console.warn(
        `mcL1564 [coalescedMeshcoreMessageWrites] pending cap ${MAX_PENDING_MESHCORE_MESSAGE_WRITES} exceeded; forcing flush`,
      );
    }
    clearTimer();
    void flushMeshcoreMessageWrites();
    return;
  }
  if (pending.length >= MESHCORE_MESSAGE_WRITE_FLUSH_MAX_PENDING) {
    clearTimer();
    void flushMeshcoreMessageWrites();
    return;
  }
  armTimer();
}

/** The fields main finds a saved message by. */
const SAME_MESSAGE_FIELDS = [
  'timestamp',
  'payload',
  'sender_id',
  'channel_idx',
  'to_node',
  'identity_id',
] as const;

function isSameMessage(a: MeshcoreMessageWriteRow, b: MeshcoreMessageWriteRow): boolean {
  return SAME_MESSAGE_FIELDS.every((field) => a[field] === b[field]);
}

/** `row` is saved directly: its older state must not be written over it from the queue. */
export function dropQueuedMeshcoreMessageWrite(row: MeshcoreMessageWriteRow): boolean {
  let dropped = false;
  for (let i = pending.length - 1; i >= 0; i--) {
    if (isSameMessage(pending[i], row)) {
      pending.splice(i, 1);
      dropped = true;
    }
  }
  return dropped;
}

/** `row` is newer than a direct save of its message: that one must not come back when it fails. */
function takeOverUnconfirmedSave(row: MeshcoreMessageWriteRow): boolean {
  for (const older of unconfirmedSaves) {
    if (isSameMessage(older, row)) return unconfirmedSaves.delete(older);
  }
  return false;
}

/** Saves `row` now. When that fails and the message waited in the queue, it waits there again. */
export async function saveMeshcoreMessageInsteadOfQueued(
  row: MeshcoreMessageWriteRow,
): Promise<void> {
  const wasQueued = dropQueuedMeshcoreMessageWrite(row);
  if (takeOverUnconfirmedSave(row) || wasQueued) unconfirmedSaves.add(row);
  let saved = false;
  try {
    await window.electronAPI.db.saveMeshcoreMessage(row);
    saved = true;
  } finally {
    if (unconfirmedSaves.delete(row) && !saved) enqueueMeshcoreMessageWrite(row);
  }
}

async function persistRowsOneByOne(rows: MeshcoreMessageWriteRow[]): Promise<void> {
  for (const row of withoutSuppressed(rows)) {
    try {
      await window.electronAPI.db.saveMeshcoreMessage(row);
    } catch (e: unknown) {
      console.warn(
        'mcL1568 [coalescedMeshcoreMessageWrites] per-row save failed ' + errLikeToLogString(e),
      );
    }
  }
}

async function persistBatch(rows: MeshcoreMessageWriteRow[]): Promise<void> {
  const live = withoutSuppressed(rows);
  if (live.length === 0) return;
  const batch = window.electronAPI.db.saveMeshcoreMessages;
  if (typeof batch === 'function') {
    try {
      await batch(live);
      return;
    } catch (e: unknown) {
      console.warn(
        'mcL1565 [coalescedMeshcoreMessageWrites] batch flush failed; falling back to per-row ' +
          errLikeToLogString(e),
      );
      await persistRowsOneByOne(live);
      return;
    }
  }
  await persistRowsOneByOne(live);
}

async function runFlushLoop(): Promise<void> {
  flushing = true;
  clearTimer();
  try {
    while (pending.length > 0) {
      const slice = pending.splice(0, MESHCORE_MESSAGE_WRITE_FLUSH_MAX_PENDING);
      try {
        await persistBatch(slice);
      } catch (e: unknown) {
        console.warn(
          'mcL1565 [coalescedMeshcoreMessageWrites] flush failed ' + errLikeToLogString(e),
        );
      }
    }
  } finally {
    flushing = false;
  }
  if (pending.length > 0) armTimer();
}

/**
 * Drain the coalesce queue. Concurrent callers await the in-flight flush, then drain any
 * rows enqueued while that flush ran (hydrate / profile-switch must not race an open write).
 */
export async function flushMeshcoreMessageWrites(): Promise<void> {
  if (flushPromise) {
    await flushPromise;
    if (pending.length > 0) {
      return flushMeshcoreMessageWrites();
    }
    return;
  }
  if (pending.length === 0) return;
  flushPromise = runFlushLoop().finally(() => {
    flushPromise = null;
  });
  await flushPromise;
}

/**
 * Drop a queued or in-flight write, then delete the unresolved room row it may already have saved.
 * The in-memory queue does not survive process exit, so the SQLite row has to go too.
 */
export async function retractMeshcoreMessageWrite(row: MeshcoreMessageWriteRow): Promise<void> {
  const key = meshcoreWriteSuppressKey(row);
  rememberSuppressedWriteKey(key);
  for (let i = pending.length - 1; i >= 0; i--) {
    if (meshcoreWriteSuppressKey(pending[i]) === key) pending.splice(i, 1);
  }
  if (pending.length === 0) clearTimer();
  try {
    if (flushPromise) await flushPromise;
    const roomServerId = row.room_server_id;
    const identityId = row.identity_id;
    const drop = window.electronAPI.db.deleteUnresolvedMeshcoreRoomMessage;
    if (typeof drop !== 'function' || identityId == null || roomServerId == null) return;
    await drop(identityId, {
      roomServerId,
      timestamp: row.timestamp,
      payload: row.payload,
    });
  } catch (e: unknown) {
    console.warn(
      'mcL1596 [coalescedMeshcoreMessageWrites] retract failed ' + errLikeToLogString(e),
    );
  }
}

/** Count of MeshCore room rows waiting for the coalesced persistence flush. */
export function getCoalescedMeshcoreMessageWritePendingCount(): number {
  return pending.length;
}

/** @internal */
export function suppressedMeshcoreWriteKeyCountForTests(): number {
  return suppressedMeshcoreWriteKeys.size;
}

/** @internal */
export function resetCoalescedMeshcoreMessageWritesForTests(): void {
  clearTimer();
  pending.length = 0;
  unconfirmedSaves.clear();
  suppressedMeshcoreWriteKeys.clear();
  flushing = false;
  flushPromise = null;
  capWarned = false;
}
