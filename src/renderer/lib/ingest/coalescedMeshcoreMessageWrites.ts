/**
 * Coalesce MeshCore chat SQLite persists from high-rate ingest (~250ms window).
 * Enqueue order is preserved on flush; rows are not collapsed.
 */

import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';

export const MESHCORE_MESSAGE_WRITE_COALESCE_MS = 250;
const MESHCORE_MESSAGE_WRITE_FLUSH_MAX_PENDING = 200;
const MAX_PENDING_MESHCORE_MESSAGE_WRITES = 2000;

type MeshcoreMessageWriteRow = Parameters<typeof window.electronAPI.db.saveMeshcoreMessage>[0];

const pending: MeshcoreMessageWriteRow[] = [];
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

async function persistRowsOneByOne(rows: MeshcoreMessageWriteRow[]): Promise<void> {
  for (const row of rows) {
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
  if (rows.length === 0) return;
  const batch = window.electronAPI.db.saveMeshcoreMessages;
  if (typeof batch === 'function') {
    try {
      await batch(rows);
      return;
    } catch (e: unknown) {
      console.warn(
        'mcL1565 [coalescedMeshcoreMessageWrites] batch flush failed; falling back to per-row ' +
          errLikeToLogString(e),
      );
      await persistRowsOneByOne(rows);
      return;
    }
  }
  await persistRowsOneByOne(rows);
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

/** @internal */
export function resetCoalescedMeshcoreMessageWritesForTests(): void {
  clearTimer();
  pending.length = 0;
  flushing = false;
  flushPromise = null;
  capWarned = false;
}
