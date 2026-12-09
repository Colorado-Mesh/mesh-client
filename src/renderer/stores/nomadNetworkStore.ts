import { create } from 'zustand';

import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import {
  clearNomadImageCacheForHash,
  getNomadImageCache,
  getNomadImageCacheGeneration,
  setNomadImageCache,
} from '@/renderer/lib/nomad/nomadImageCache';
import { clearNomadPageCacheForHash } from '@/renderer/lib/nomad/nomadPageCache';
import {
  resolveReticulumOutboundViaFromInterfaces,
  type ReticulumVia,
} from '@/renderer/lib/reticulum/classifyReticulumVia';
import {
  fetchReticulumInterfaces,
  getCachedReticulumEffectivePrimaryLocalSerialInterfaceId,
  isReticulumSidecar404Error,
  isReticulumSidecarExpectedProxyError,
  isReticulumSidecarRunning,
} from '@/renderer/lib/reticulum/reticulumSidecarReads';
import type {
  NomadFileResponse,
  NomadNodeRow,
  NomadPageRequestData,
  NomadPageResponse,
} from '@/shared/nomad-types';

const NOMAD_EGRESS_CACHE_MS = 60_000;

let cachedNomadEgress: ReticulumVia = 'network';
let cachedNomadEgressAt = 0;

async function resolveNomadEgress(): Promise<ReticulumVia> {
  if (Date.now() - cachedNomadEgressAt < NOMAD_EGRESS_CACHE_MS) {
    return cachedNomadEgress;
  }
  const interfaces = await fetchReticulumInterfaces();
  if (interfaces.length === 0) {
    // Failure point: interfaces query timed out while transport is busy.
    // Fallback: do not cache `network` — retry on the next page fetch.
    return cachedNomadEgressAt > 0 ? cachedNomadEgress : 'network';
  }
  cachedNomadEgress = resolveReticulumOutboundViaFromInterfaces(
    interfaces,
    getCachedReticulumEffectivePrimaryLocalSerialInterfaceId(),
  );
  cachedNomadEgressAt = Date.now();
  return cachedNomadEgress;
}

function invalidateNomadEgressCache(): void {
  cachedNomadEgressAt = 0;
}

/** @internal test helper */
export function resetNomadEgressCacheForTests(): void {
  invalidateNomadEgressCache();
}

function nomadHashPrefixForLog(hash: string): string {
  const clean = hash.replace(/[^a-fA-F0-9]/g, '');
  return clean.slice(0, 8) || 'unknown';
}

interface NomadFetchLogDiag {
  pathHops?: number;
  linkHops?: number;
  proofBudgetSecs?: number;
  timeoutSecs?: number;
  forcePathOk?: boolean;
  pathEnsureKind?: string;
  elapsedMs?: number;
  rawError?: string;
  triedInterfaces?: string[];
  failoverRounds?: number;
  iface?: string;
}

function optionalFiniteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function optionalBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

function diagFieldsFromResponse(res: unknown): NomadFetchLogDiag {
  const r = res as {
    path_hops?: unknown;
    link_hops?: unknown;
    proof_budget_secs?: unknown;
    timeout_secs?: unknown;
    force_path_ok?: unknown;
    path_ensure_kind?: unknown;
    elapsed_ms?: unknown;
    raw_error?: unknown;
    tried_interfaces?: unknown;
    failover_rounds?: unknown;
    iface?: unknown;
  };
  const rawError = typeof r.raw_error === 'string' ? r.raw_error.trim() : undefined;
  const pathEnsureKind =
    typeof r.path_ensure_kind === 'string' && r.path_ensure_kind.trim()
      ? r.path_ensure_kind.trim()
      : undefined;
  const sanitizeIfaceName = (value: string): string =>
    value
      .replace(/[\r\n]+/g, ' ')
      .trim()
      .slice(0, 200);
  const triedInterfaces = Array.isArray(r.tried_interfaces)
    ? r.tried_interfaces
        .filter((n): n is string => typeof n === 'string')
        .map(sanitizeIfaceName)
        .filter((n) => n.length > 0)
    : undefined;
  const iface =
    typeof r.iface === 'string' && r.iface.trim() ? sanitizeIfaceName(r.iface) : undefined;
  const ifaceOrUndefined = iface && iface.length > 0 ? iface : undefined;
  return {
    pathHops: optionalFiniteNumber(r.path_hops),
    linkHops: optionalFiniteNumber(r.link_hops),
    proofBudgetSecs: optionalFiniteNumber(r.proof_budget_secs),
    timeoutSecs: optionalFiniteNumber(r.timeout_secs),
    forcePathOk: optionalBoolean(r.force_path_ok),
    pathEnsureKind,
    elapsedMs: optionalFiniteNumber(r.elapsed_ms),
    rawError: rawError || undefined,
    triedInterfaces: triedInterfaces?.length ? triedInterfaces : undefined,
    failoverRounds: optionalFiniteNumber(r.failover_rounds),
    iface: ifaceOrUndefined,
  };
}

function appendNomadDiagParts(parts: string[], diag: NomadFetchLogDiag): void {
  if (diag.pathHops != null) parts.push(`path_hops=${diag.pathHops}`);
  if (diag.linkHops != null) parts.push(`link_hops=${diag.linkHops}`);
  if (diag.proofBudgetSecs != null) parts.push(`proof_budget_secs=${diag.proofBudgetSecs}`);
  if (diag.timeoutSecs != null) parts.push(`timeout_secs=${diag.timeoutSecs}`);
  if (diag.forcePathOk != null) parts.push(`force_path_ok=${diag.forcePathOk}`);
  if (diag.pathEnsureKind) parts.push(`path_ensure=${diag.pathEnsureKind}`);
  if (diag.elapsedMs != null) parts.push(`elapsed_ms=${diag.elapsedMs}`);
  if (diag.triedInterfaces?.length) {
    parts.push(`tried_interfaces=${diag.triedInterfaces.join(',')}`);
  }
  if (diag.failoverRounds != null) parts.push(`failover_rounds=${diag.failoverRounds}`);
  if (diag.iface) parts.push(`iface=${diag.iface}`);
  if (diag.rawError) {
    parts.push(`raw=${diag.rawError.replace(/[\r\n]+/g, ' ').slice(0, 200)}`);
  }
}

/** Failure-only warn — keep link-budget / path-ensure fields for triage (not success spam). */
function logNomadFetchFailure(
  kind: 'page' | 'file' | 'media',
  opts: {
    hash: string;
    path: string;
    hops: number;
    egress: string;
    error: string;
    diag?: NomadFetchLogDiag;
  },
): void {
  const pathSafe = opts.path.replace(/[\r\n]+/g, ' ').slice(0, 200);
  const errorSafe = opts.error.replace(/[\r\n]+/g, ' ').slice(0, 200);
  const parts = [
    `path=${pathSafe}`,
    `hops=${opts.hops}`,
    `egress=${opts.egress}`,
    `error=${errorSafe}`,
  ];
  appendNomadDiagParts(parts, opts.diag ?? {});
  console.warn(
    `mcL1420 [nomadNetworkStore] ${kind} fetch failed hash=${nomadHashPrefixForLog(opts.hash)}… ` +
      parts.join(' '),
  );
}

function hopsForNomadHash(nodes: Map<string, NomadNodeRow>, hash: string): number {
  return nodes.get(hash.toLowerCase())?.hops ?? 8;
}

function nomadNodeKey(hash: string): string {
  return hash.replace(/[^a-fA-F0-9]/g, '').toLowerCase();
}

/** True when the user chose to identify to this Nomad node (default anonymous). */
export function isNomadNodeIdentifying(nodes: Map<string, NomadNodeRow>, hash: string): boolean {
  return nodes.get(nomadNodeKey(hash))?.identify === true;
}

function clearNomadCachesForHash(hash: string): void {
  clearNomadPageCacheForHash(hash);
  clearNomadImageCacheForHash(hash);
}

/** Mirrors the sidecar's placeholder row for a node that has not announced yet. */
function placeholderNomadNode(key: string): NomadNodeRow {
  return {
    destination_hash: key,
    identity_hash: null,
    display_name: null,
    last_seen: Math.floor(Date.now() / 1000),
    favorited: false,
    identify: false,
    hops: null,
    status: 'unknown',
  };
}

function withNomadIdentify(
  nodes: Map<string, NomadNodeRow>,
  hashes: readonly string[],
  identify: boolean,
): Map<string, NomadNodeRow> {
  const next = new Map(nodes);
  for (const hash of hashes) {
    const key = nomadNodeKey(hash);
    const existing = next.get(key);
    if (existing) next.set(key, { ...existing, identify });
    else if (identify) next.set(key, { ...placeholderNomadNode(key), identify: true });
  }
  return next;
}

function withNomadFavorite(
  nodes: Map<string, NomadNodeRow>,
  key: string,
  favorited: boolean,
): Map<string, NomadNodeRow> {
  const next = new Map(nodes);
  const existing = next.get(key);
  if (existing) next.set(key, { ...existing, favorited });
  else if (favorited) next.set(key, { ...placeholderNomadNode(key), favorited: true });
  return next;
}

/** Restore one node's row to its value in `previous` (dropping a placeholder we added). */
function withNomadRowRestored(
  current: Map<string, NomadNodeRow>,
  previous: Map<string, NomadNodeRow>,
  key: string,
): Map<string, NomadNodeRow> {
  const next = new Map(current);
  const prior = previous.get(key);
  if (prior) next.set(key, prior);
  else next.delete(key);
  return next;
}

function sidecarBodyFailed(body: unknown): string | null {
  if (body && typeof body === 'object' && (body as { ok?: unknown }).ok === false) {
    const err = (body as { error?: unknown }).error;
    return typeof err === 'string' && err.trim() ? err : 'unknown';
  }
  return null;
}

function encodeUtf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

async function fetchNomadResource<T extends { ok: boolean; error?: string }>(
  kind: 'page' | 'file' | 'media',
  opts: {
    hash: string;
    path: string;
    nodes: Map<string, NomadNodeRow>;
    requestData?: NomadPageRequestData;
    forcePathRefresh?: boolean;
    /** Echoed on sidecar `nomad.page_progress` for load correlation. */
    requestId?: string;
    /** Send LINKIDENTIFY on the Link; omitted from the URL when false. */
    identify?: boolean;
  },
): Promise<T> {
  const hops = hopsForNomadHash(opts.nodes, opts.hash);
  if (!(await isReticulumSidecarRunning())) {
    logNomadFetchFailure(kind, {
      hash: opts.hash,
      path: opts.path,
      hops,
      egress: 'unknown',
      error: 'sidecar_not_running',
    });
    return { ok: false, error: 'sidecar_not_running' } as T;
  }
  try {
    // Sidecar recomputes path-table egress for its Link deadline; main uses a flat
    // Nomad proxy timeout. Cached local egress is logging-only (never block on GET).
    const egress = cachedNomadEgressAt > 0 ? cachedNomadEgress : 'network';
    void resolveNomadEgress().catch((e: unknown) => {
      console.warn('mcL1421 [nomadNetworkStore] resolveNomadEgress ' + errLikeToLogString(e));
    });
    const qs = new URLSearchParams({ path: opts.path });
    if (opts.requestData && Object.keys(opts.requestData).length > 0) {
      qs.set('data', encodeUtf8ToBase64(JSON.stringify(opts.requestData)));
    }
    if (opts.forcePathRefresh) {
      qs.set('force_path_refresh', 'true');
    }
    if (opts.identify) {
      qs.set('identify', 'true');
    }
    const requestId = opts.requestId?.trim();
    if (requestId) {
      qs.set('request_id', requestId);
    }
    const cleanHash = opts.hash.replace(/[^a-fA-F0-9]/g, '');
    const apiPath = `/api/v1/nomadnetwork/${kind}/${cleanHash}?${qs.toString()}`;
    const res = (await window.electronAPI.reticulum.proxyGet(apiPath)) as T;
    if (!res.ok) {
      const resRecord = res as { egress?: unknown };
      const resEgress = typeof resRecord.egress === 'string' ? resRecord.egress : egress;
      const diag = diagFieldsFromResponse(res);
      logNomadFetchFailure(kind, {
        hash: cleanHash,
        path: opts.path,
        hops,
        egress: resEgress,
        error: res.error?.trim() || 'unknown',
        diag,
      });
    }
    return res;
  } catch (e) {
    console.debug('[renderer/stores/nomadNetworkStore] catch:', e);

    const error = errLikeToLogString(e);
    logNomadFetchFailure(kind, {
      hash: opts.hash,
      path: opts.path,
      hops: hopsForNomadHash(opts.nodes, opts.hash),
      egress: cachedNomadEgress,
      error,
    });
    return { ok: false, error } as T;
  }
}

export interface FetchNomadPageOpts {
  forcePathRefresh?: boolean;
  requestId?: string;
  /**
   * Reveal our Reticulum identity to the node on the Link handshake.
   * When omitted, the node's saved choice is used (default anonymous).
   */
  identify?: boolean;
}

export interface NomadNetworkStoreState {
  nodes: Map<string, NomadNodeRow>;
  lastRefreshAt: number | null;
  nomadApiAvailable: boolean;
  refreshFromSidecar: () => Promise<void>;
  fetchNomadPage: (
    hash: string,
    path: string,
    requestData?: NomadPageRequestData,
    opts?: FetchNomadPageOpts,
  ) => Promise<NomadPageResponse>;
  fetchNomadFile: (
    hash: string,
    path: string,
    opts?: FetchNomadPageOpts,
  ) => Promise<NomadFileResponse>;
  fetchNomadMedia: (
    hash: string,
    path: string,
    opts?: FetchNomadPageOpts,
  ) => Promise<NomadFileResponse>;
  /** Persist the favourite star; returns false (and reverts) on failure. */
  toggleFavorite: (hash: string, favorited: boolean) => Promise<boolean>;
  /** Persist the per-node identify choice; returns false (and reverts) on failure. */
  setIdentify: (hash: string, identify: boolean) => Promise<boolean>;
  /** Stop identifying to every node; returns how many nodes changed, or null on failure. */
  clearAllIdentify: () => Promise<number | null>;
  getNode: (hash: string) => NomadNodeRow | undefined;
}

export const useNomadNetworkStore = create<NomadNetworkStoreState>((set, get) => ({
  nodes: new Map(),
  lastRefreshAt: null,
  nomadApiAvailable: true,

  refreshFromSidecar: async () => {
    if (!(await isReticulumSidecarRunning())) return;
    try {
      const body = (await window.electronAPI.reticulum.proxyGet('/api/v1/nomadnetwork/nodes')) as {
        nodes?: NomadNodeRow[];
      };
      const map = new Map<string, NomadNodeRow>();
      for (const node of body.nodes ?? []) {
        map.set(node.destination_hash.toLowerCase(), node);
      }
      set({ nodes: map, lastRefreshAt: Date.now(), nomadApiAvailable: true });
      invalidateNomadEgressCache();
      void resolveNomadEgress().catch((err: unknown) => {
        console.warn('mcL1422 [nomadNetworkStore] resolveNomadEgress ' + errLikeToLogString(err));
      });
    } catch (e) {
      if (isReticulumSidecar404Error(e)) {
        set({ nomadApiAvailable: false });
      } else if (!isReticulumSidecarExpectedProxyError(e)) {
        console.warn('mcL1423 [nomadNetworkStore] refresh ' + errLikeToLogString(e));
      }
    }
  },

  fetchNomadPage: async (hash, path, requestData, opts) =>
    fetchNomadResource<NomadPageResponse>('page', {
      hash,
      path,
      nodes: get().nodes,
      requestData,
      forcePathRefresh: opts?.forcePathRefresh,
      requestId: opts?.requestId,
      identify: opts?.identify ?? isNomadNodeIdentifying(get().nodes, hash),
    }),

  fetchNomadFile: async (hash, path, opts) =>
    fetchNomadResource<NomadFileResponse>('file', {
      hash,
      path,
      nodes: get().nodes,
      forcePathRefresh: opts?.forcePathRefresh,
      requestId: opts?.requestId,
      identify: opts?.identify ?? isNomadNodeIdentifying(get().nodes, hash),
    }),

  fetchNomadMedia: async (hash, path, opts) => {
    const cached = opts?.forcePathRefresh
      ? undefined
      : getNomadImageCache({ hash, mediaPath: path });
    if (cached) {
      return {
        ok: true,
        content_base64: cached.content_base64,
        ...(cached.file_name ? { file_name: cached.file_name } : {}),
      };
    }
    const generation = getNomadImageCacheGeneration();
    const res = await fetchNomadResource<NomadFileResponse>('media', {
      hash,
      path,
      nodes: get().nodes,
      forcePathRefresh: opts?.forcePathRefresh,
      requestId: opts?.requestId,
      identify: opts?.identify ?? isNomadNodeIdentifying(get().nodes, hash),
    });
    if (res.ok && res.content_base64 && generation === getNomadImageCacheGeneration()) {
      setNomadImageCache(
        { hash, mediaPath: path },
        {
          content_base64: res.content_base64,
          ...(res.file_name ? { file_name: res.file_name } : {}),
        },
      );
    }
    return res;
  },

  toggleFavorite: async (hash, favorited) => {
    const key = nomadNodeKey(hash);
    if (!key) return false;
    const previous = get().nodes;
    set({ nodes: withNomadFavorite(previous, key, favorited) });
    try {
      if (!(await isReticulumSidecarRunning())) {
        throw new Error('sidecar_not_running');
      }
      const body = await window.electronAPI.reticulum.proxyPost(
        '/api/v1/nomadnetwork/nodes/favorite',
        { destination_hash: key, favorited },
      );
      const failed = sidecarBodyFailed(body);
      if (failed) throw new Error(failed);
      return true;
    } catch (e) {
      // Failure point: sidecar rejected or unreachable. Fallback: restore the
      // previous row so the star never shows a choice that was not saved.
      if (!isReticulumSidecarExpectedProxyError(e)) {
        console.warn('mcL1424 [nomadNetworkStore] favorite ' + errLikeToLogString(e));
      }
      set({ nodes: withNomadRowRestored(get().nodes, previous, key) });
      return false;
    }
  },

  setIdentify: async (hash, identify) => {
    const key = nomadNodeKey(hash);
    if (!key) return false;
    const previous = get().nodes;
    set({ nodes: withNomadIdentify(previous, [key], identify) });
    clearNomadCachesForHash(key);
    try {
      if (!(await isReticulumSidecarRunning())) {
        throw new Error('sidecar_not_running');
      }
      const body = await window.electronAPI.reticulum.proxyPost(
        '/api/v1/nomadnetwork/nodes/identify',
        { destination_hash: key, identify },
      );
      const failed = sidecarBodyFailed(body);
      if (failed) throw new Error(failed);
      return true;
    } catch (e) {
      // Failure point: sidecar rejected or unreachable. Fallback: restore the
      // previous flag so the UI never shows a choice that was not saved.
      console.warn('mcL1425 [nomadNetworkStore] identify ' + errLikeToLogString(e));
      set({ nodes: withNomadRowRestored(get().nodes, previous, key) });
      clearNomadCachesForHash(key);
      return false;
    }
  },

  clearAllIdentify: async () => {
    const previous = get().nodes;
    const affected = [...previous.values()]
      .filter((n) => n.identify === true)
      .map((n) => nomadNodeKey(n.destination_hash));
    set({ nodes: withNomadIdentify(previous, affected, false) });
    for (const key of affected) clearNomadCachesForHash(key);
    try {
      if (!(await isReticulumSidecarRunning())) {
        throw new Error('sidecar_not_running');
      }
      const body = await window.electronAPI.reticulum.proxyPost(
        '/api/v1/nomadnetwork/nodes/identify/clear',
        {},
      );
      const failed = sidecarBodyFailed(body);
      if (failed) throw new Error(failed);
      await get().refreshFromSidecar();
      const cleared = (body as { cleared?: unknown } | null)?.cleared;
      return typeof cleared === 'number' ? cleared : affected.length;
    } catch (e) {
      console.warn('mcL1426 [nomadNetworkStore] clear identify ' + errLikeToLogString(e));
      set({ nodes: withNomadIdentify(get().nodes, affected, true) });
      for (const key of affected) clearNomadCachesForHash(key);
      return null;
    }
  },

  getNode: (hash) => get().nodes.get(hash.toLowerCase()),
}));
