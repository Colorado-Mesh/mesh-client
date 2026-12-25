import type { ReticulumInterfaceIssueAlert } from '@/shared/reticulum-types';

import { isReticulumInterfaceOnlineStatus } from './reticulumLocalInterfaceHealth';

/**
 * Interface rows scope sidecar issues. `status` lets attention ignore transient TCP
 * latches for an interface that is already reported online again.
 */
export interface ReticulumIssueScopeInterface {
  name: string;
  enabled: boolean;
  status?: string | null;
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
 * Drop TCP connect/reset/EOF latches for interfaces already observed online only when the
 * interface observation covers the alert's latest latch. Main clears latches with the same
 * `atMs <= observedAtMs` ordering; if freshness is unavailable or older than the alert,
 * retain every TCP fault so a newer failure cannot be hidden behind a cached online row.
 */
function withoutOnlineTcpLatches(
  alert: ReticulumInterfaceIssueAlert,
  interfaces: readonly ReticulumIssueScopeInterface[],
  observedAtMs: number | null | undefined,
): ReticulumInterfaceIssueAlert {
  if (interfaces.length === 0) return alert;
  if (
    typeof observedAtMs !== 'number' ||
    !Number.isFinite(observedAtMs) ||
    observedAtMs <= 0 ||
    !Number.isFinite(alert.lastAtMs) ||
    observedAtMs < alert.lastAtMs
  ) {
    return alert;
  }
  const online = new Set(
    interfaces
      .filter((row) => row.enabled && isReticulumInterfaceOnlineStatus(row.status ?? ''))
      .map((row) => row.name),
  );
  if (online.size === 0) return alert;
  const dropOnline = (names: readonly string[] | undefined): string[] | undefined =>
    names?.filter((name) => !online.has(name));
  const tcpConnectFailed = dropOnline(alert.tcpConnectFailed) ?? [];
  const tcpResetByPeer = dropOnline(alert.tcpResetByPeer);
  const tcpReadEof = dropOnline(alert.tcpReadEof);
  return {
    ...alert,
    tcpConnectFailed,
    ...(tcpResetByPeer !== undefined ? { tcpResetByPeer } : {}),
    ...(tcpReadEof !== undefined ? { tcpReadEof } : {}),
  };
}

/**
 * True when the Reticulum Connection panel would show a sidecar issue or a shared-instance
 * conflict banner. Feeds Device attention (ZapOff) so the problem is visible from other panels
 * and protocols. An empty interface list means config has not hydrated, so no scoping is applied.
 */
export function reticulumSidecarProblemNeedsAttention(opts: {
  alert: ReticulumInterfaceIssueAlert | null | undefined;
  interfaces: readonly ReticulumIssueScopeInterface[];
  observedAtMs?: number | null;
  sharedInstanceConflict: string | null | undefined;
}): boolean {
  if (opts.sharedInstanceConflict != null && opts.sharedInstanceConflict !== '') return true;
  if (opts.alert == null) return false;
  const enabledNames =
    opts.interfaces.length > 0
      ? new Set(opts.interfaces.filter((row) => row.enabled).map((row) => row.name))
      : undefined;
  return (
    countSidecarInterfaceIssues(
      withoutOnlineTcpLatches(opts.alert, opts.interfaces, opts.observedAtMs),
      enabledNames,
    ) > 0
  );
}
