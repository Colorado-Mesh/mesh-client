/** Renderer heap snapshot capture (Support → memory card). IPC: `app:captureRendererHeapSnapshot`. */

export const HEAP_SNAPSHOT_CAPTURE_CHANNEL = 'app:captureRendererHeapSnapshot';
export const HEAP_SNAPSHOT_REVEAL_CHANNEL = 'app:revealRendererHeapSnapshot';

export type HeapSnapshotFailureReason =
  'busy' | 'debugger-attached' | 'insufficient-disk' | 'capture-failed' | 'unavailable';

export type HeapSnapshotResult =
  { ok: true; filePath: string; bytes: number } | { ok: false; reason: HeapSnapshotFailureReason };
