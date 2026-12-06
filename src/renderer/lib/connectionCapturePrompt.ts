import type { ConnectionDebugCaptureStatus } from '@/shared/connectionDebugCapture';
import { REGISTERED_MESH_PROTOCOLS } from '@/shared/meshProtocol';

import type { ConnectionDiagnosticsState } from '../stores/connectionDiagnosticsStore';

/** Newest connection failure across all registered protocols, or null when none was recorded. */
export function latestConnectionFailureAt(
  byProtocol: ConnectionDiagnosticsState['byProtocol'],
): number | null {
  let latest: number | null = null;
  for (const protocol of REGISTERED_MESH_PROTOCOLS) {
    const at = byProtocol[protocol].lastFailure?.at;
    if (typeof at === 'number' && (latest === null || at > latest)) latest = at;
  }
  return latest;
}

/**
 * Export-time check. Prompt only when this session recorded a connection failure and the most
 * recent capture window does not cover it, because then the log has no debug lines for it.
 * Exports with no recorded failure never prompt.
 */
export function shouldPromptForConnectionCapture(
  failureAt: number | null,
  capture: ConnectionDebugCaptureStatus | null,
  nowMs: number,
): boolean {
  if (failureAt === null) return false;
  if (capture?.startedAtMs == null) return true;
  const end = capture.active ? nowMs : (capture.untilMs ?? capture.startedAtMs);
  return !(failureAt >= capture.startedAtMs && failureAt <= end);
}
