import type { ConnectionDebugCaptureStatus } from '@/shared/connectionDebugCapture';

const listeners = new Set<(status: ConnectionDebugCaptureStatus) => void>();

/** Notify mounted capture UIs (modal / Discord summary) after IPC start or refresh. */
export function publishConnectionDebugCaptureStatus(status: ConnectionDebugCaptureStatus): void {
  for (const listener of listeners) listener(status);
}

export function subscribeConnectionDebugCaptureStatus(
  listener: (status: ConnectionDebugCaptureStatus) => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
