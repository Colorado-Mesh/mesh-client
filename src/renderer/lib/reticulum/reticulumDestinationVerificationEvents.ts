/** Notify open Reticulum destination lists after a verify/revoke write succeeds. */
const listeners = new Set<() => void>();

export function notifyReticulumDestinationVerificationChanged(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function subscribeReticulumDestinationVerificationChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
