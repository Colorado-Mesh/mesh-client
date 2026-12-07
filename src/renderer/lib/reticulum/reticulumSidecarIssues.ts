import type { ReticulumInterfaceIssueAlert } from '@/shared/reticulum-types';

/** Interface rows only need a name and an enabled flag to scope sidecar issues. */
export interface ReticulumIssueScopeInterface {
  name: string;
  enabled: boolean;
}

/**
 * Number of stack-health issues in a sidecar alert (per-peer link timeouts are excluded; they
 * stay in Diagnostics/Chat). When `enabledInterfaceNames` is given, issues named after other
 * interfaces are skipped, matching `syncInterfaceIssueScope` in the Connection panel.
 */
export function countSidecarInterfaceIssues(
  alert: ReticulumInterfaceIssueAlert,
  enabledInterfaceNames?: ReadonlySet<string>,
): number {
  const inScope = (name: string): boolean =>
    enabledInterfaceNames == null || enabledInterfaceNames.has(name);
  return (
    alert.tcpConnectFailed.filter(inScope).length +
    (alert.tcpResetByPeer ?? []).filter(inScope).length +
    (alert.tcpReadEof ?? []).filter(inScope).length +
    alert.txQueueDrops.filter((drop) => inScope(drop.name)).length +
    alert.bleBondRemoved.filter(inScope).length +
    alert.blePairingTimedOut.filter(inScope).length +
    (alert.transportSaturatedCount > 0 ? 1 : 0) +
    (alert.slowTransportQueryCount > 0 ? 1 : 0)
  );
}

/**
 * True when the Reticulum Connection panel would show a sidecar issue or a shared-instance
 * conflict banner. Feeds Device attention (ZapOff) so the problem is visible from other panels
 * and protocols. An empty interface list means config has not hydrated, so no scoping is applied.
 */
export function reticulumSidecarProblemNeedsAttention(opts: {
  alert: ReticulumInterfaceIssueAlert | null | undefined;
  interfaces: readonly ReticulumIssueScopeInterface[];
  sharedInstanceConflict: string | null | undefined;
}): boolean {
  if (opts.sharedInstanceConflict != null && opts.sharedInstanceConflict !== '') return true;
  if (opts.alert == null) return false;
  const enabledNames =
    opts.interfaces.length > 0
      ? new Set(opts.interfaces.filter((row) => row.enabled).map((row) => row.name))
      : undefined;
  return countSidecarInterfaceIssues(opts.alert, enabledNames) > 0;
}
