import { create } from 'zustand';

import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import {
  readReticulumPropagationMode,
  RETICULUM_PROPAGATION_DESTINATION_HASH_RE,
  type ReticulumPropagationMode,
  writeReticulumPropagationMode,
} from '@/renderer/lib/reticulum/reticulumPropagationMode';
import {
  isPropagationSyncSoftDeferError,
  isPropagationSyncStillEstablishing,
  mapPropagationSyncError,
  PROPAGATION_LOCAL_STORE_LOADING,
  RETICULUM_PROPAGATION_SYNC_CEILING_MS,
  RETICULUM_PROPAGATION_SYNC_IDLE,
  RETICULUM_PROPAGATION_SYNC_STALL_MS,
  SYNC_TIMED_OUT_KEY,
} from '@/renderer/lib/reticulum/reticulumPropagationSyncShared';
import {
  isReticulumSidecarExpectedProxyError,
  isReticulumSidecarRunning,
} from '@/renderer/lib/reticulum/reticulumSidecarReads';
import {
  DEFAULT_PN_HOSTING_POLICY,
  mapPnHostingPolicyError,
  parsePnHostingPolicy,
  type PnHostingPolicy,
  sanitizePnHostingPolicy,
} from '@/shared/pnHostingPolicy';
import { RETICULUM_PROPAGATION_AUTO_SYNC_DEFAULT_SEC } from '@/shared/reticulumPropagationAutoSync';

/** i18n key written when the user cancels an in-flight propagation sync. */
export const PROPAGATION_SYNC_USER_CANCEL_KEY = 'reticulumPropagation.syncCancelled';

/**
 * Sidecar acceptance for a sync start.
 * - `accepted` — request is in flight (or local-prop already settled).
 * - `deferred` — soft defer (outbound deposit owns the PN link); retry without backoff.
 * - `failed` — hard reject; cascade may backoff and advance.
 */
export type PropagationStartSyncResult = 'accepted' | 'deferred' | 'failed';

/** Persists "stop reminding me in Chat to set up a propagation node". */
export const RETICULUM_PROPAGATION_NOTICE_DISMISSED_KEY =
  'mesh-client:reticulumPropagationNoticeDismissed';

function readChatNoticeDismissed(): boolean {
  try {
    return localStorage.getItem(RETICULUM_PROPAGATION_NOTICE_DISMISSED_KEY) === '1';
  } catch (e: unknown) {
    console.debug('[renderer/stores/reticulumPropagationStore] catch:', e);

    return false;
  }
}

function writeChatNoticeDismissed(dismissed: boolean): void {
  try {
    if (dismissed) {
      localStorage.setItem(RETICULUM_PROPAGATION_NOTICE_DISMISSED_KEY, '1');
    } else {
      localStorage.removeItem(RETICULUM_PROPAGATION_NOTICE_DISMISSED_KEY);
    }
  } catch (e: unknown) {
    console.debug('[renderer/stores/reticulumPropagationStore] catch:', e);
  }
}

export interface PropagationNodeRow {
  id: string;
  name: string;
  hops?: number | null;
  enabled: boolean;
  status: string;
  preferred?: boolean;
  destination_hash?: string | null;
  message_count?: number;
  storage_bytes?: number;
}

export interface DiscoveredPropagationRow {
  destination_hash: string;
  identity_hash?: string | null;
  /** 128-char hex PN announce public key when known. */
  public_key?: string | null;
  display_name?: string | null;
  hops?: number | null;
  last_seen?: number | null;
  node_state: boolean;
  peering_cost: number;
  /**
   * Medium the path to this PN was learned over (`rf` for LoRa/BLE, `network` for IP),
   * or null/absent when no path is known. Auto ranking demotes multi-hop RF nodes.
   */
  medium?: 'rf' | 'network' | null;
}

export interface PropagationSyncState {
  active: boolean;
  progress: number;
  message?: string | null;
}

export interface ReticulumPropagationStoreState {
  nodes: PropagationNodeRow[];
  discovered: DiscoveredPropagationRow[];
  /** Destination hashes Auto must never sync or deposit on (sidecar-persisted). */
  autoBlacklist: string[];
  preferredId: string | null;
  autoSyncIntervalSec: number;
  hostingPolicy: PnHostingPolicy;
  sync: PropagationSyncState;
  lastSyncError: string | null;
  lastAddError: string | null;
  /** i18n key or mapped hosting-policy error for Advanced PN hosting save. */
  lastHostingPolicyError: string | null;
  lastRefreshedAt: number | null;
  lastPropagationSyncAt: number | null;
  /**
   * When the most recent sync attempt began. Kept after failures for auto-sync cooldown;
   * cleared on success only when that completion still owns this stamp.
   */
  lastPropagationSyncAttemptAt: number | null;
  /** Attempt timestamp for the in-flight sync run (WS complete scopes clear to this). */
  activePropagationSyncAttemptAt: number | null;
  /**
   * Target of the most recent sync attempt (row id, `local-prop`, or destination hash),
   * so progress and errors can name the node. Survives the sync going idle — the cascade
   * re-stamps it per attempt, and it is cleared only when no node was contacted at all.
   */
  syncTargetId: string | null;
  /** True while the user has dismissed the Chat "no propagation node" reminder. */
  chatNoticeDismissed: boolean;
  /** Network → Propagation mode (localStorage-backed; Off hides the Chat reminder). */
  propagationMode: ReticulumPropagationMode;
  replaceNodes: (nodes: PropagationNodeRow[]) => void;
  upsertDiscovered: (row: DiscoveredPropagationRow) => void;
  replaceDiscovered: (rows: DiscoveredPropagationRow[]) => void;
  setPreferredId: (id: string | null) => void;
  setSyncState: (patch: Partial<PropagationSyncState>) => void;
  setLastSyncError: (message: string | null) => void;
  setSyncTargetId: (id: string | null) => void;
  setChatNoticeDismissed: (dismissed: boolean) => void;
  setPropagationMode: (mode: ReticulumPropagationMode) => void;
  /**
   * Record last successful sync time. When `forAttemptAt` matches the current attempt stamp,
   * clear it (and the active run stamp); a mismatched/older completion leaves a newer attempt alone.
   */
  setLastPropagationSyncAt: (atMs: number | null, forAttemptAt?: number | null) => void;
  setLastPropagationSyncAttemptAt: (atMs: number | null) => void;
  refreshFromSidecar: () => Promise<void>;
  refreshDiscoveredFromSidecar: () => Promise<void>;
  setPreferredOnSidecar: (id: string) => Promise<boolean>;
  setAutoSyncIntervalOnSidecar: (sec: number) => Promise<boolean>;
  /** Push the renderer propagation mode so the sidecar gates its outbound PN cascade. */
  setModeOnSidecar: (mode: ReticulumPropagationMode) => Promise<boolean>;
  setHostingPolicyOnSidecar: (policy: PnHostingPolicy) => Promise<boolean>;
  startSync: (id?: string) => Promise<PropagationStartSyncResult>;
  cancelSync: (opts?: { reasonKey?: string }) => Promise<boolean>;
  addPropagationNode: (destinationHash: string, name?: string) => Promise<boolean>;
  addFromDiscovered: (destinationHash: string, opts?: { prefer?: boolean }) => Promise<boolean>;
  removePropagationNode: (id: string) => Promise<boolean>;
  renamePropagationNode: (id: string, name: string) => Promise<boolean>;
  addAutoBlacklist: (destinationHash: string) => Promise<boolean>;
  removeAutoBlacklist: (destinationHash: string) => Promise<boolean>;
}

export const useReticulumPropagationStore = create<ReticulumPropagationStoreState>((set, get) => ({
  nodes: [],
  discovered: [],
  autoBlacklist: [],
  preferredId: null,
  autoSyncIntervalSec: RETICULUM_PROPAGATION_AUTO_SYNC_DEFAULT_SEC,
  hostingPolicy: { ...DEFAULT_PN_HOSTING_POLICY },
  sync: { active: false, progress: 0, message: null },
  lastSyncError: null,
  lastAddError: null,
  lastHostingPolicyError: null,
  lastRefreshedAt: null,
  lastPropagationSyncAt: null,
  lastPropagationSyncAttemptAt: null,
  activePropagationSyncAttemptAt: null,
  syncTargetId: null,
  chatNoticeDismissed: readChatNoticeDismissed(),
  propagationMode: readReticulumPropagationMode(),

  replaceNodes: (nodes) => {
    set({ nodes });
  },

  upsertDiscovered: (row) => {
    set((s) => {
      const key = row.destination_hash.toLowerCase();
      const without = s.discovered.filter((d) => d.destination_hash.toLowerCase() !== key);
      return { discovered: [...without, row] };
    });
  },

  replaceDiscovered: (rows) => {
    set({ discovered: rows });
  },

  setPreferredId: (id) => {
    set({ preferredId: id });
  },

  setSyncState: (patch) => {
    set((s) => ({ sync: { ...s.sync, ...patch } }));
  },

  setLastSyncError: (message) => {
    set({ lastSyncError: message });
  },

  setSyncTargetId: (id) => {
    set({ syncTargetId: id });
  },

  setChatNoticeDismissed: (dismissed) => {
    writeChatNoticeDismissed(dismissed);
    set({ chatNoticeDismissed: dismissed });
  },

  setPropagationMode: (mode) => {
    writeReticulumPropagationMode(mode);
    set({ propagationMode: mode });
  },

  setLastPropagationSyncAt: (atMs, forAttemptAt) => {
    set((s) => {
      if (atMs == null) {
        return { lastPropagationSyncAt: null };
      }
      const clearAttempt = forAttemptAt != null && s.lastPropagationSyncAttemptAt === forAttemptAt;
      const clearActive = forAttemptAt != null && s.activePropagationSyncAttemptAt === forAttemptAt;
      return {
        lastPropagationSyncAt: atMs,
        ...(clearAttempt ? { lastPropagationSyncAttemptAt: null } : {}),
        ...(clearActive ? { activePropagationSyncAttemptAt: null } : {}),
      };
    });
  },

  setLastPropagationSyncAttemptAt: (atMs) => {
    set({ lastPropagationSyncAttemptAt: atMs });
  },

  refreshFromSidecar: async () => {
    const sidecarRunning = await isReticulumSidecarRunning();
    if (!sidecarRunning) return;
    try {
      const body = (await window.electronAPI.reticulum.proxyGet('/api/v1/propagation')) as {
        propagation?: PropagationNodeRow[];
        preferred_id?: string | null;
        auto_sync_interval_sec?: number;
        propagation_auto_blacklist?: string[];
        pn_hosting_policy?: unknown;
        last_propagation_sync_at?: number | null;
      };
      const nodes = body.propagation ?? [];
      const nowMs = Date.now();
      let lastPropagationSyncAt = get().lastPropagationSyncAt;
      if (typeof body.last_propagation_sync_at === 'number' && body.last_propagation_sync_at > 0) {
        const fromSidecarMs = body.last_propagation_sync_at * 1000;
        if (fromSidecarMs > nowMs) {
          console.debug(
            '[reticulumPropagationStore] clamping future last_propagation_sync_at from sidecar',
          );
          lastPropagationSyncAt = nowMs;
        } else {
          lastPropagationSyncAt = fromSidecarMs;
        }
      }
      const syncActive = get().sync.active;
      const autoBlacklist = (body.propagation_auto_blacklist ?? [])
        .filter(
          (h): h is string =>
            typeof h === 'string' && /^[0-9a-fA-F]{32}$/.test(h.replace(/[^0-9a-fA-F]/g, '')),
        )
        .map((h) =>
          h
            .replace(/[^0-9a-fA-F]/g, '')
            .toLowerCase()
            .slice(0, 32),
        )
        .filter((h, i, arr) => h.length === 32 && arr.indexOf(h) === i)
        .slice(0, 256);
      set({
        nodes,
        preferredId: body.preferred_id ?? null,
        autoSyncIntervalSec:
          body.auto_sync_interval_sec ?? RETICULUM_PROPAGATION_AUTO_SYNC_DEFAULT_SEC,
        autoBlacklist,
        hostingPolicy: parsePnHostingPolicy(body.pn_hosting_policy),
        lastRefreshedAt: nowMs,
        lastPropagationSyncAt,
        // Clear phantom in-flight stamps only when sync is idle — mid-sync refresh
        // must keep the attempt stamp for WS completion correlation.
        ...(syncActive ? {} : { activePropagationSyncAttemptAt: null }),
      });
      await get().refreshDiscoveredFromSidecar();
    } catch (e) {
      if (!isReticulumSidecarExpectedProxyError(e)) {
        console.warn('mcL1454 [reticulumPropagationStore] refresh ' + errLikeToLogString(e));
      }
    }
  },

  refreshDiscoveredFromSidecar: async () => {
    const sidecarRunning = await isReticulumSidecarRunning();
    if (!sidecarRunning) return;
    try {
      const body = (await window.electronAPI.reticulum.proxyGet(
        '/api/v1/propagation/discovered',
      )) as {
        discovered?: DiscoveredPropagationRow[];
      };
      set({ discovered: body.discovered ?? [] });
    } catch (e) {
      if (!isReticulumSidecarExpectedProxyError(e)) {
        console.warn('mcL1455 [reticulumPropagationStore] discovered ' + errLikeToLogString(e));
      }
    }
  },

  setPreferredOnSidecar: async (id) => {
    try {
      const res = (await window.electronAPI.reticulum.proxyPost(
        `/api/v1/propagation/${id}/preferred`,
        {},
      )) as { ok?: boolean };
      if (res.ok) {
        set({ preferredId: id });
        return true;
      }
    } catch (e) {
      console.warn('mcL1456 [reticulumPropagationStore] preferred ' + errLikeToLogString(e));
    }
    return false;
  },

  setAutoSyncIntervalOnSidecar: async (sec) => {
    try {
      const res = (await window.electronAPI.reticulum.proxyPost(
        '/api/v1/propagation/auto-sync-interval',
        { interval_sec: sec },
      )) as { ok?: boolean };
      if (res.ok) {
        set({ autoSyncIntervalSec: sec });
        return true;
      }
    } catch (e) {
      console.warn(
        'mcL1457 [reticulumPropagationStore] auto-sync interval ' + errLikeToLogString(e),
      );
    }
    return false;
  },

  setModeOnSidecar: async (mode) => {
    try {
      const res = (await window.electronAPI.reticulum.proxyPost('/api/v1/propagation/mode', {
        mode,
      })) as { ok?: boolean };
      return res.ok === true;
    } catch (e) {
      console.warn(
        'mcL1458 [reticulumPropagationStore] set propagation mode ' + errLikeToLogString(e),
      );
      return false;
    }
  },

  setHostingPolicyOnSidecar: async (policy) => {
    const sanitized = sanitizePnHostingPolicy(policy);
    if (!sanitized.ok) {
      set({ lastHostingPolicyError: mapPnHostingPolicyError(sanitized.error) });
      return false;
    }
    try {
      const res = (await window.electronAPI.reticulum.proxyPost(
        '/api/v1/propagation/hosting-policy',
        sanitized.policy,
      )) as { ok?: boolean; error?: string };
      if (res.ok) {
        set({ hostingPolicy: sanitized.policy, lastHostingPolicyError: null });
        return true;
      }
      set({
        lastHostingPolicyError: res.error
          ? mapPnHostingPolicyError(res.error) ||
            mapPropagationSyncError(res.error) ||
            'networkPanel.reticulumPnHosting.saveFailed'
          : 'networkPanel.reticulumPnHosting.saveFailed',
      });
    } catch (e) {
      console.warn('mcL1459 [reticulumPropagationStore] hosting policy ' + errLikeToLogString(e));
      set({ lastHostingPolicyError: 'networkPanel.reticulumPnHosting.saveFailed' });
    }
    return false;
  },

  startSync: async (id) => {
    const propId = id ?? get().preferredId;
    if (!propId) return 'failed';
    const isDestHash = RETICULUM_PROPAGATION_DESTINATION_HASH_RE.test(propId);
    // Avoid overlapping renderer starts so a late success cannot clear a newer attempt.
    if (get().sync.active) {
      await get().cancelSync();
    }
    // Wall-clock for Auto interval/cooldown, but never reuse a stamp from a prior
    // attempt in the same millisecond (late HTTP could otherwise clobber a newer sync).
    let attemptAt = Date.now();
    const priorStamp = Math.max(
      get().activePropagationSyncAttemptAt ?? 0,
      get().lastPropagationSyncAttemptAt ?? 0,
    );
    if (attemptAt <= priorStamp) {
      attemptAt = priorStamp + 1;
    }
    clearPropagationSyncStallWatchdog();
    set({
      sync: { active: true, progress: 0, message: null },
      lastSyncError: null,
      lastPropagationSyncAttemptAt: attemptAt,
      activePropagationSyncAttemptAt: attemptAt,
      syncTargetId: propId,
    });
    // Local inbox settles in-process (no Establishing stall); remotes need the watchdog.
    if (propId !== 'local-prop') {
      schedulePropagationSyncStallWatchdog();
    }
    try {
      const body = isDestHash
        ? { destination_hash: propId.toLowerCase() }
        : { propagation_id: propId };
      const res = (await window.electronAPI.reticulum.proxyPost(
        '/api/v1/propagation/sync',
        body,
      )) as { ok?: boolean; error?: string };
      // A newer startSync/cancel may have superseded this attempt while we awaited.
      const stillCurrent = () => get().activePropagationSyncAttemptAt === attemptAt;
      // Stale responses must not clear the newer attempt's stall watchdog.
      if (!stillCurrent()) return 'deferred';
      if (!res.ok) {
        clearPropagationSyncStallWatchdog();
        // Soft defer: outbound LXMF deposit owns the PN Link — retry without backoff.
        // Do not invent an error; leave lastSyncError as-is for cascade preserve.
        if (isPropagationSyncSoftDeferError(res.error)) {
          set({
            sync: { ...RETICULUM_PROPAGATION_SYNC_IDLE },
            lastSyncError: null,
            activePropagationSyncAttemptAt: null,
            // The sidecar knows the local messagestore is still loading before the next
            // list refresh does; show it now so the cascade reports loading, not busy.
            ...(res.error === PROPAGATION_LOCAL_STORE_LOADING
              ? {
                  nodes: get().nodes.map((n) =>
                    n.id === 'local-prop' ? { ...n, status: 'loading' } : n,
                  ),
                }
              : {}),
          });
          return 'deferred';
        }
        set({
          sync: { ...RETICULUM_PROPAGATION_SYNC_IDLE },
          lastSyncError: mapPropagationSyncError(res.error),
          activePropagationSyncAttemptAt: null,
        });
        return 'failed';
      }
      // Local settle has no WS progress stream if the emitter races; mark success here.
      if (propId === 'local-prop') {
        set({
          sync: { ...RETICULUM_PROPAGATION_SYNC_IDLE },
          lastSyncError: null,
        });
        get().setLastPropagationSyncAt(Date.now(), attemptAt);
      }
      return 'accepted';
    } catch (e) {
      if (get().activePropagationSyncAttemptAt !== attemptAt) return 'deferred';
      clearPropagationSyncStallWatchdog();
      console.warn('mcL1460 [reticulumPropagationStore] sync ' + errLikeToLogString(e));
      set({
        sync: { ...RETICULUM_PROPAGATION_SYNC_IDLE },
        lastSyncError: mapPropagationSyncError(null),
        activePropagationSyncAttemptAt: null,
      });
      return 'failed';
    }
  },

  cancelSync: async (opts) => {
    const applyCancelIdle = (lastSyncError: string) => {
      set({
        sync: { ...RETICULUM_PROPAGATION_SYNC_IDLE },
        lastSyncError,
        activePropagationSyncAttemptAt: null,
      });
    };
    const resolveCancelError = (existing: string | null, fallback: string): string => {
      // Prefer a sidecar WS failure already applied while cancel awaited; do not let
      // a generic cancel overwrite establish/offer keys (dual 60s watchdog race).
      const keepSidecar =
        existing != null &&
        existing !== PROPAGATION_SYNC_USER_CANCEL_KEY &&
        existing !== 'reticulumPropagation.syncTimedOut';
      return keepSidecar && existing != null ? existing : fallback;
    };
    try {
      clearPropagationSyncStallWatchdog();
      const res = (await window.electronAPI.reticulum.proxyPost(
        '/api/v1/propagation/sync/cancel',
        {},
      )) as { ok?: boolean; error?: string };
      const fallback = opts?.reasonKey ?? PROPAGATION_SYNC_USER_CANCEL_KEY;
      if (res.ok === false || res.error) {
        const mapped = mapPropagationSyncError(res.error);
        applyCancelIdle(
          resolveCancelError(get().lastSyncError, mapped ?? PROPAGATION_SYNC_USER_CANCEL_KEY),
        );
        return false;
      }
      applyCancelIdle(resolveCancelError(get().lastSyncError, fallback));
      return true;
    } catch (e) {
      console.warn('mcL1461 [reticulumPropagationStore] cancel ' + errLikeToLogString(e));
      // Proxy failure must not leave sync.active stuck true.
      const fallback = opts?.reasonKey ?? PROPAGATION_SYNC_USER_CANCEL_KEY;
      applyCancelIdle(resolveCancelError(get().lastSyncError, fallback));
      return false;
    }
  },

  addPropagationNode: async (destinationHash, name) => {
    set({ lastAddError: null });
    try {
      const res = (await window.electronAPI.reticulum.proxyPost('/api/v1/propagation/add', {
        destination_hash: destinationHash,
        name: name ?? undefined,
      })) as { ok?: boolean; error?: string };
      if (res.ok) {
        await get().refreshFromSidecar();
        return true;
      }
      if (res.error) {
        set({
          lastAddError: mapPropagationSyncError(res.error) ?? 'reticulumPropagation.addFailed',
        });
      }
    } catch (e) {
      console.warn('mcL1462 [reticulumPropagationStore] add node ' + errLikeToLogString(e));
      set({ lastAddError: 'reticulumPropagation.addFailed' });
    }
    return false;
  },

  addFromDiscovered: async (destinationHash, opts) => {
    const row = get().discovered.find(
      (d) => d.destination_hash.toLowerCase() === destinationHash.toLowerCase(),
    );
    const name = row?.display_name?.trim() || undefined;
    const ok = await get().addPropagationNode(destinationHash, name);
    if (!ok) return false;
    if (opts?.prefer) {
      const id = `pn-${destinationHash.toLowerCase().slice(0, 8)}`;
      const preferredOk = await get().setPreferredOnSidecar(id);
      await get().refreshFromSidecar();
      if (!preferredOk) return false;
    }
    return true;
  },

  removePropagationNode: async (id) => {
    try {
      const encodedId = encodeURIComponent(id);
      const res = (await window.electronAPI.reticulum.proxyDelete(
        `/api/v1/propagation/${encodedId}`,
      )) as {
        ok?: boolean;
      };
      if (res.ok) {
        await get().refreshFromSidecar();
        return true;
      }
    } catch (e) {
      console.warn('mcL1463 [reticulumPropagationStore] remove node ' + errLikeToLogString(e));
    }
    return false;
  },

  renamePropagationNode: async (id, name) => {
    try {
      const encodedId = encodeURIComponent(id);
      const res = (await window.electronAPI.reticulum.proxyPut(`/api/v1/propagation/${encodedId}`, {
        name,
      })) as { ok?: boolean };
      if (res.ok) {
        await get().refreshFromSidecar();
        return true;
      }
    } catch (e) {
      console.warn('mcL1464 [reticulumPropagationStore] rename node ' + errLikeToLogString(e));
    }
    return false;
  },

  addAutoBlacklist: async (destinationHash) => {
    try {
      const res = (await window.electronAPI.reticulum.proxyPost(
        '/api/v1/propagation/auto-blacklist',
        { destination_hash: destinationHash },
      )) as { ok?: boolean; error?: string };
      if (res.ok) {
        await get().refreshFromSidecar();
        return true;
      }
      if (res.error) {
        console.warn('mcL1465 [reticulumPropagationStore] auto-blacklist add: ' + res.error);
      }
    } catch (e) {
      console.warn(
        'mcL1466 [reticulumPropagationStore] auto-blacklist add ' + errLikeToLogString(e),
      );
    }
    return false;
  },

  removeAutoBlacklist: async (destinationHash) => {
    try {
      const encoded = encodeURIComponent(destinationHash.toLowerCase());
      const res = (await window.electronAPI.reticulum.proxyDelete(
        `/api/v1/propagation/auto-blacklist/${encoded}`,
      )) as { ok?: boolean; error?: string };
      if (res.ok) {
        await get().refreshFromSidecar();
        return true;
      }
      if (res.error) {
        console.warn('mcL1467 [reticulumPropagationStore] auto-blacklist remove: ' + res.error);
      }
    } catch (e) {
      console.warn(
        'mcL1468 [reticulumPropagationStore] auto-blacklist remove ' + errLikeToLogString(e),
      );
    }
    return false;
  },
}));

let syncStallTimer: ReturnType<typeof setTimeout> | null = null;
let syncCeilingTimer: ReturnType<typeof setTimeout> | null = null;

export function clearPropagationSyncStallWatchdog(): void {
  if (syncStallTimer) {
    clearTimeout(syncStallTimer);
    syncStallTimer = null;
  }
  if (syncCeilingTimer) {
    clearTimeout(syncCeilingTimer);
    syncCeilingTimer = null;
  }
}

export function schedulePropagationSyncStallWatchdog(): void {
  clearPropagationSyncStallWatchdog();
  syncStallTimer = setTimeout(() => {
    syncStallTimer = null;
    const { sync } = useReticulumPropagationStore.getState();
    if (!sync.active) return;
    // Progress past Establishing means link+offer are in flight; lxmf-core owns the
    // remaining timeout (120s). Canceling here aborts healthy multi-hop syncs.
    if (!isPropagationSyncStillEstablishing(sync.progress)) {
      return;
    }
    void useReticulumPropagationStore.getState().cancelSync({ reasonKey: SYNC_TIMED_OUT_KEY });
  }, RETICULUM_PROPAGATION_SYNC_STALL_MS);

  syncCeilingTimer = setTimeout(() => {
    syncCeilingTimer = null;
    const { sync } = useReticulumPropagationStore.getState();
    if (!sync.active) return;
    void useReticulumPropagationStore.getState().cancelSync({ reasonKey: SYNC_TIMED_OUT_KEY });
  }, RETICULUM_PROPAGATION_SYNC_CEILING_MS);
}
