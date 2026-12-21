import type { RngitRef } from './rngitApi';

export const RNGIT_HEAD_REF = 'HEAD';

/**
 * Pick the ref sent to local Git operations. The sidecar's local log/tree/file
 * APIs only accept a full ref name or a commit hash, so the UI's synthetic
 * HEAD selection must resolve to the local copy's HEAD ref (or a real ref).
 */
export function resolveRngitLocalRef(
  selectedRef: string,
  localHead: string | null | undefined,
  remoteHead: string | null | undefined,
  refs: RngitRef[],
): string | null {
  if (selectedRef !== RNGIT_HEAD_REF) return selectedRef;
  for (const candidate of [localHead, remoteHead]) {
    if (candidate && candidate !== RNGIT_HEAD_REF) return candidate;
  }
  return refs[0]?.name ?? null;
}

/**
 * Keep an explicit branch/tag selection across a ref refresh, but fall back to
 * HEAD when the selected ref disappeared. Passing null always resets to HEAD.
 */
export function resolveRngitRefAfterLoad(requestedRef: string | null, refs: RngitRef[]): string {
  if (!requestedRef || requestedRef === RNGIT_HEAD_REF) return RNGIT_HEAD_REF;
  return refs.some((ref) => ref.name === requestedRef) ? requestedRef : RNGIT_HEAD_REF;
}
