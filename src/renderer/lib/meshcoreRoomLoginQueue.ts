import { MESHCORE_ROOM_LOGIN_ABORT_MESSAGE } from './meshcoreRoomLoginRpc';
import {
  MESHCORE_ROOM_LOGIN_QUEUE_SKIP_POLL_MS,
  MESHCORE_ROOM_SYNC_MIN_MESH_TX_SPACING_MS,
} from './timeConstants';

/** One radio login at a time; many rooms can be queued. */
let chain: Promise<void> = Promise.resolve();
let activeNodeId: number | null = null;
let activeJobSeq: number | null = null;
/** Pending nodeId → latest enqueued job sequence (prevents stale duplicate dequeue from hiding a newer enqueue). */
const pendingSeqByNode = new Map<number, number>();
/**
 * Monotonic, never-reset generation per node (and global epoch) so a cancelled or pre-reset
 * queued job can never collide with a new enqueue after `resetMeshcoreRoomLoginQueue()`.
 */
let nextJobSeq = 0;
let queueEpoch = 0;
const jobGenerationByNode = new Map<number, number>();
let lastMeshLoginTxAt = 0;

export type QueueListener = () => void;
const queueListeners = new Set<QueueListener>();

function notifyQueueChanged(): void {
  for (const listener of queueListeners) {
    listener();
  }
}

function bumpJobGeneration(nodeId: number): number {
  nextJobSeq += 1;
  jobGenerationByNode.set(nodeId, nextJobSeq);
  return nextJobSeq;
}

function isJobStale(nodeId: number, jobSeq: number, epoch: number): boolean {
  return epoch !== queueEpoch || jobGenerationByNode.get(nodeId) !== jobSeq;
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** Wait up to `ms`, returning early when this job's generation/epoch is stale (cancelled). */
async function sleepMsUnlessStale(
  ms: number,
  nodeId: number,
  jobSeq: number,
  epoch: number,
): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (isJobStale(nodeId, jobSeq, epoch)) return;
    const slice = Math.min(MESHCORE_ROOM_LOGIN_QUEUE_SKIP_POLL_MS, deadline - Date.now());
    if (slice <= 0) return;
    await sleepMs(slice);
  }
}

function throwIfJobStale(nodeId: number, jobSeq: number, epoch: number): void {
  if (isJobStale(nodeId, jobSeq, epoch)) {
    throw new DOMException(MESHCORE_ROOM_LOGIN_ABORT_MESSAGE, 'AbortError');
  }
}

export function getMeshcoreRoomLoginQueueSnapshot(): {
  activeNodeId: number | null;
  pendingNodeIds: number[];
} {
  return {
    activeNodeId,
    pendingNodeIds: [...pendingSeqByNode.keys()],
  };
}

export function subscribeMeshcoreRoomLoginQueueChanges(listener: QueueListener): () => void {
  queueListeners.add(listener);
  return () => {
    queueListeners.delete(listener);
  };
}

export function meshcoreIsRoomLoginQueued(nodeId: number): boolean {
  return activeNodeId === nodeId || pendingSeqByNode.has(nodeId);
}

export function meshcoreRoomLoginQueueSize(): number {
  return pendingSeqByNode.size + (activeNodeId != null ? 1 : 0);
}

/**
 * Enqueue a room login (FIFO). Resolves when this room's login attempt finishes.
 * Failure point: prior jobs block the queue — callers should not assume immediate start.
 */
export function enqueueMeshcoreRoomLogin(nodeId: number, run: () => Promise<void>): Promise<void> {
  const myEpoch = queueEpoch;
  const jobSeq = bumpJobGeneration(nodeId);
  pendingSeqByNode.set(nodeId, jobSeq);
  notifyQueueChanged();

  const job = chain.then(async () => {
    // Check staleness BEFORE mutating pendingSeqByNode or activeNodeId so a superseded job
    // cannot delete a newer duplicate enqueue's pending entry or clobber a newer active job.
    throwIfJobStale(nodeId, jobSeq, myEpoch);
    if (pendingSeqByNode.get(nodeId) === jobSeq) {
      pendingSeqByNode.delete(nodeId);
    }
    activeNodeId = nodeId;
    activeJobSeq = jobSeq;
    notifyQueueChanged();
    try {
      const waitMs =
        lastMeshLoginTxAt > 0
          ? Math.max(
              0,
              MESHCORE_ROOM_SYNC_MIN_MESH_TX_SPACING_MS - (Date.now() - lastMeshLoginTxAt),
            )
          : 0;
      if (waitMs > 0) {
        await sleepMsUnlessStale(waitMs, nodeId, jobSeq, myEpoch);
      }
      throwIfJobStale(nodeId, jobSeq, myEpoch);
      await run();
      if (queueEpoch === myEpoch) {
        lastMeshLoginTxAt = Date.now();
      }
    } finally {
      if (activeJobSeq === jobSeq && queueEpoch === myEpoch) {
        activeNodeId = null;
        activeJobSeq = null;
        notifyQueueChanged();
      }
    }
  });

  chain = job.then(
    () => undefined,
    () => undefined,
  );
  return job;
}

/** Remove a room from the pending queue (does not abort an already-started run()). */
export function dequeueMeshcoreRoomLogin(nodeId: number): void {
  bumpJobGeneration(nodeId);
  pendingSeqByNode.delete(nodeId);
  notifyQueueChanged();
}

/** Skip all pending logins; active login must be aborted separately. */
export function clearMeshcoreRoomLoginQueue(): void {
  for (const nodeId of pendingSeqByNode.keys()) {
    bumpJobGeneration(nodeId);
  }
  pendingSeqByNode.clear();
  notifyQueueChanged();
}

/** Reset queue state (tests / disconnect). Keeps job sequences and epoch monotonic across resets. */
export function resetMeshcoreRoomLoginQueue(): void {
  queueEpoch += 1;
  for (const nodeId of jobGenerationByNode.keys()) {
    bumpJobGeneration(nodeId);
  }
  chain = Promise.resolve();
  activeNodeId = null;
  activeJobSeq = null;
  pendingSeqByNode.clear();
  lastMeshLoginTxAt = 0;
  notifyQueueChanged();
}
