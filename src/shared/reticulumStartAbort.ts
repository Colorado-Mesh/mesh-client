/**
 * Reticulum sidecar start aborts that are not failures: a quit, a Stop/Cancel, or a newer
 * spawn that replaced the child. Tagged so the IPC boundary, the renderer, and tests can
 * tell them apart from real start errors without matching message text.
 */
export type ReticulumStartAbortReason = 'quit' | 'stop' | 'replaced';

export interface ReticulumStartAbortError extends Error {
  isReticulumStartAbort: true;
  reticulumStartAbortReason: ReticulumStartAbortReason;
}

/** Message prefix kept stable for logs and `/START_ABORTED/` assertions. */
const RETICULUM_START_ABORT_PREFIX = 'RETICULUM_SIDECAR_START_ABORTED';

export function reticulumStartAbortError(reason: ReticulumStartAbortReason, detail: string): Error {
  const error = new Error(`${RETICULUM_START_ABORT_PREFIX}: ${detail}`) as ReticulumStartAbortError;
  error.isReticulumStartAbort = true;
  error.reticulumStartAbortReason = reason;
  return error;
}

export function isReticulumStartAbortError(err: unknown): err is ReticulumStartAbortError {
  return err instanceof Error && 'isReticulumStartAbort' in err;
}

export function reticulumStartAbortReason(err: unknown): ReticulumStartAbortReason | null {
  return isReticulumStartAbortError(err) ? err.reticulumStartAbortReason : null;
}
