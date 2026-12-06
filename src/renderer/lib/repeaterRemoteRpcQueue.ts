/**
 * Serialize MeshCore companion RPCs that share `ResponseCodes.Sent` (getStatus, sendBinaryRequest,
 * CLI, trace **send**, etc.). Trace **results** are matched by 32-bit tag in
 * `meshcoreTracePathMultiplex.ts`, so multiple traces can wait for `TraceData` concurrently once
 * each send has passed the queue.
 */
export interface RepeaterRemoteRpcQueue {
  <T>(fn: () => Promise<T>): Promise<T>;
  /** Queued plus running RPCs. Link watchdogs skip probing while this is above zero. */
  pendingCount: () => number;
}

export function createRepeaterRemoteRpcQueue(): RepeaterRemoteRpcQueue {
  let tail: Promise<unknown> = Promise.resolve();
  let pending = 0;

  function runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    pending += 1;
    const next = tail.then(() => fn());
    tail = next.then(
      () => undefined,
      () => undefined,
    );
    const release = () => {
      pending -= 1;
    };
    next.then(release, release);
    return next;
  }
  runExclusive.pendingCount = () => pending;
  return runExclusive;
}
