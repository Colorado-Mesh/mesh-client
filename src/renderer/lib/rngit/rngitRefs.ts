import type { RngitRef } from './rngitApi';

export const RNGIT_HEAD_REF = 'HEAD';

/**
 * Pick the ref sent to local Git operations. The sidecar's local log/tree/file
 * APIs only accept a full ref name or a commit hash, so the UI's synthetic
 * HEAD selection must resolve to the local copy's recorded HEAD ref. Never
 * substitute the server's current HEAD or an advertised ref: the saved copy is
 * the authority for what HEAD means locally.
 */
export function resolveRngitLocalRef(
  selectedRef: string,
  localHead: string | null | undefined,
): string | null {
  if (selectedRef !== RNGIT_HEAD_REF) return selectedRef;
  return localHead && localHead !== RNGIT_HEAD_REF ? localHead : null;
}

/**
 * Keep an explicit branch/tag selection across a ref refresh, but fall back to
 * HEAD when the selected ref disappeared. Passing null always resets to HEAD.
 */
export function resolveRngitRefAfterLoad(requestedRef: string | null, refs: RngitRef[]): string {
  if (!requestedRef || requestedRef === RNGIT_HEAD_REF) return RNGIT_HEAD_REF;
  return refs.some((ref) => ref.name === requestedRef) ? requestedRef : RNGIT_HEAD_REF;
}
