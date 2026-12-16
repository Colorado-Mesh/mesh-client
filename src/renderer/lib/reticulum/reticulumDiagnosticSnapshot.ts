import type { ReticulumSidecarStatus, ReticulumStatusResponse } from '@/shared/reticulum-types';

import { useDiagnosticsStore } from '../../stores/diagnosticsStore';
import { useReticulumPropagationStore } from '../../stores/reticulumPropagationStore';
import { isReticulumDiagnosticRow } from '../diagnostics/ReticulumDiagnosticEngine';
import { errLikeToLogString } from '../errLikeToLogString';
import type { DiagnosticRow } from '../types';
import type { ReticulumConfigAuditIssue } from './reticulumConfigAudit';
import { getReticulumInboundLxmfDiagnostics } from './reticulumInboundLxmfDiagnostics';
import {
  formatAutoPropagationTargetLabel,
  pickAutoPropagationTarget,
  propagationAutoBlacklistSet,
  readReticulumPropagationMode,
  resolvePropagationSyncTargetId,
  type ReticulumPropagationMode,
} from './reticulumPropagationMode';

const RETICULUM_PROXY_ROUTES = [
  '/api/v1/status',
  '/api/v1/app/info',
  '/api/v1/identity/status',
  '/api/v1/diagnostics',
  '/api/v1/config/audit',
  '/api/v1/stack/settings',
  '/api/v1/propagation',
] as const;

export type ReticulumDiagnosticProxyRoute = (typeof RETICULUM_PROXY_ROUTES)[number];

export type ReticulumDiagnosticFetchErrorKey = ReticulumDiagnosticProxyRoute | 'getStatus';

export interface ReticulumIdentityStatusWire {
  configured?: boolean;
  identity_hash?: string;
  lxmf_hash?: string;
  display_name?: string | null;
}

export interface ReticulumAppInfoWire {
  sidecar_version?: string;
  rns_version?: string;
  lxmf_version?: string;
}

export interface ReticulumStackDiagnosticPayload {
  status?: ReticulumStatusResponse;
  appInfo?: ReticulumAppInfoWire;
  identityStatus?: ReticulumIdentityStatusWire;
  diagnostics?: unknown;
  configAudit?: { issues?: ReticulumConfigAuditIssue[]; ok?: boolean; error?: string };
  stackSettings?: unknown;
  propagation?: unknown;
}

/** Sidecar + store diagnostic payload embedded in debug-snapshot.json. */
export interface ReticulumDiagnosticSidecarSnapshot {
  sidecar: ReticulumSidecarStatus;
  /**
   * True when `sidecar` was sampled from the main process. False/omitted means the snapshot is
   * the synchronous renderer slice where the sidecar status was not read (do not treat as down).
   */
  sidecarStatusKnown?: boolean;
  stack: ReticulumStackDiagnosticPayload | null;
  diagnosticRows: DiagnosticRow[];
  fetchErrors: Partial<Record<ReticulumDiagnosticFetchErrorKey, string>>;
  /** Inbound LXMF catch-up / WS lag counters (renderer process-local). */
  inboundLxmf?: {
    lastEventsLaggedAt: number | null;
    lastEventsLaggedSkipped: number | null;
    lastInboundCatchUpAt: number | null;
    lastInboundCatchUpCount: number | null;
    inboundCatchUpWatermarkTs: number | null;
    inboundCatchUpWatermarkSeq: number | null;
    lastInboundRingLen: number | null;
  };
  /**
   * Renderer-side propagation client state for PN island diagnosis: which node the app
   * would sync (mode-resolved), the mode, last sync error, and preferred/attempt timing.
   */
  propagationClient?: ReticulumPropagationClientSnapshot;
}

export interface ReticulumPropagationClientSnapshot {
  mode: ReticulumPropagationMode;
  preferredId: string | null;
  resolvedSyncTargetId: string | null;
  /** What Auto would apply as Preferred right now (kind:id) — helps spot island drift. */
  autoTarget: string | null;
  lastSyncError: string | null;
  lastPropagationSyncAt: number | null;
  lastPropagationSyncAttemptAt: number | null;
  autoSyncIntervalSec: number;
  nodeCount: number;
  discoveredCount: number;
}

/** Snapshot the renderer propagation store (preferred, sync target, mode, last error). */
function getReticulumPropagationClientSnapshot(): ReticulumPropagationClientSnapshot {
  const s = useReticulumPropagationStore.getState();
  const mode = readReticulumPropagationMode();
  const autoBlacklist = propagationAutoBlacklistSet(s.autoBlacklist);
  const auto = pickAutoPropagationTarget(s.nodes, s.discovered, autoBlacklist);
  return {
    mode,
    preferredId: s.preferredId,
    resolvedSyncTargetId: resolvePropagationSyncTargetId(
      mode,
      s.nodes,
      s.preferredId,
      s.discovered,
      autoBlacklist,
    ),
    autoTarget: formatAutoPropagationTargetLabel(auto),
    lastSyncError: s.lastSyncError,
    lastPropagationSyncAt: s.lastPropagationSyncAt,
    lastPropagationSyncAttemptAt: s.lastPropagationSyncAttemptAt,
    autoSyncIntervalSec: s.autoSyncIntervalSec,
    nodeCount: s.nodes.length,
    discoveredCount: s.discovered.length,
  };
}

function selectReticulumDiagnosticRows(): DiagnosticRow[] {
  return useDiagnosticsStore.getState().diagnosticRows.filter(isReticulumDiagnosticRow);
}

async function proxyGetSafe(path: ReticulumDiagnosticProxyRoute): Promise<{
  data?: unknown;
  error?: string;
}> {
  try {
    const data = await window.electronAPI.reticulum.proxyGet(path);
    return { data };
  } catch (e) {
    console.debug('[renderer/lib/reticulum/reticulumDiagnosticSnapshot] catch:', e);

    return { error: errLikeToLogString(e) };
  }
}

function assignStackPayload(
  stack: ReticulumStackDiagnosticPayload,
  path: ReticulumDiagnosticProxyRoute,
  data: unknown,
): void {
  switch (path) {
    case '/api/v1/status':
      stack.status = data as ReticulumStatusResponse;
      break;
    case '/api/v1/app/info':
      stack.appInfo = data as ReticulumAppInfoWire;
      break;
    case '/api/v1/identity/status':
      stack.identityStatus = data as ReticulumIdentityStatusWire;
      break;
    case '/api/v1/diagnostics':
      stack.diagnostics = data;
      break;
    case '/api/v1/config/audit':
      stack.configAudit = data as ReticulumStackDiagnosticPayload['configAudit'];
      break;
    case '/api/v1/stack/settings':
      stack.stackSettings = data;
      break;
    case '/api/v1/propagation':
      stack.propagation = data;
      break;
    default: {
      const _exhaustive: never = path;
      return _exhaustive;
    }
  }
}

/** Sync slice: sidecar status unavailable; diagnostic rows from store only. */
export function buildReticulumDiagnosticSnapshotSync(): ReticulumDiagnosticSidecarSnapshot {
  return {
    sidecar: { running: false, port: 0, pid: null },
    sidecarStatusKnown: false,
    stack: null,
    diagnosticRows: selectReticulumDiagnosticRows(),
    fetchErrors: {},
    inboundLxmf: getReticulumInboundLxmfDiagnostics(),
    propagationClient: getReticulumPropagationClientSnapshot(),
  };
}

/** Fetch live sidecar APIs when the stack is running (GitHub-safe — no mnemonics or packet tap). */
export async function fetchReticulumDiagnosticSnapshot(): Promise<ReticulumDiagnosticSidecarSnapshot> {
  const fetchErrors: Partial<Record<ReticulumDiagnosticFetchErrorKey, string>> = {};
  let sidecar: ReticulumSidecarStatus;
  let sidecarStatusKnown = true;

  try {
    sidecar = await window.electronAPI.reticulum.getStatus();
  } catch (e) {
    sidecarStatusKnown = false;
    console.debug('[renderer/lib/reticulum/reticulumDiagnosticSnapshot] catch:', e);

    fetchErrors.getStatus = errLikeToLogString(e);
    sidecar = { running: false, port: 0, pid: null };
  }

  const diagnosticRows = selectReticulumDiagnosticRows();
  const stack: ReticulumStackDiagnosticPayload = {};
  let anyStackData = false;

  if (sidecar.running && sidecar.port > 0) {
    const results = await Promise.all(
      RETICULUM_PROXY_ROUTES.map(async (path) => {
        const { data, error } = await proxyGetSafe(path);
        return { path, data, error };
      }),
    );

    for (const { path, data, error } of results) {
      if (error) fetchErrors[path] = error;
      if (data === undefined) continue;
      assignStackPayload(stack, path, data);
      anyStackData = true;
    }
  } else if (sidecarStatusKnown && !sidecar.running) {
    fetchErrors['/api/v1/status'] = sidecar.lastError ?? 'sidecar not running';
  }

  return {
    sidecar,
    sidecarStatusKnown,
    stack: anyStackData ? stack : null,
    diagnosticRows,
    fetchErrors,
    inboundLxmf: getReticulumInboundLxmfDiagnostics(),
    propagationClient: getReticulumPropagationClientSnapshot(),
  };
}
