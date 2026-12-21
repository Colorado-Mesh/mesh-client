import { create } from 'zustand';

import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import {
  rngitApi,
  type RngitJob,
  type RngitLocalRepo,
  type RngitNode,
  type RngitRecentRepo,
  type RngitStatus,
} from '@/renderer/lib/rngit/rngitApi';

function logRngitStoreError(scope: string, code: string): void {
  console.debug(`[rngitStore] ${scope}: ${code}`);
}

let discoverRefreshTimer: ReturnType<typeof setTimeout> | null = null;
let statusRefreshGen = 0;
let nodesRefreshGen = 0;
let reposRefreshGen = 0;
let jobsRefreshGen = 0;

export interface RngitStoreState {
  status: RngitStatus | null;
  nodes: RngitNode[];
  localRepos: RngitLocalRepo[];
  recentRepos: RngitRecentRepo[];
  jobs: RngitJob[];
  lastError: string | null;
  statusError: string | null;
  operationError: string | null;
  completedJobIds: Record<string, true>;
  refreshStatus: () => Promise<void>;
  refreshNodes: () => Promise<void>;
  refreshRepos: () => Promise<void>;
  refreshJobs: () => Promise<void>;
  refreshAll: () => Promise<void>;
  startDiscover: (seconds?: number) => Promise<void>;
  stopDiscover: () => Promise<void>;
  saveNode: (hash: string, name?: string) => Promise<void>;
  deleteNode: (hash: string) => Promise<void>;
  startClone: (url: string, parentDir: string, name?: string) => Promise<RngitJob | null>;
  updateRepo: (repoId: string) => Promise<void>;
  pushRepo: (repoId: string, url?: string, force?: boolean, prune?: boolean) => Promise<void>;
  downloadRelease: (
    url: string,
    tag: string,
    artifact: string,
    destDir: string,
    expectedSigner?: string,
  ) => Promise<void>;
  applyJobEvent: (job: unknown) => void;
  applyNodesUpdated: () => void;
}

function isJob(value: unknown): value is RngitJob {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return typeof v.id === 'string' && typeof v.state === 'string';
}

function isTerminalJob(job: RngitJob): boolean {
  return job.state === 'succeeded' || job.state === 'failed' || job.state === 'cancelled';
}

function jobStateRank(job: RngitJob): number {
  if (isTerminalJob(job)) return 3;
  if (job.state === 'running') return 2;
  if (job.state === 'queued') return 1;
  return 0;
}

function jobPhaseRank(job: RngitJob): number {
  switch (job.phase) {
    case 'queued':
      return 0;
    case 'connecting':
      return 1;
    case 'fetching':
      return 2;
    case 'writing':
      return 3;
    case 'done':
    case 'failed':
    case 'cancelled':
      return 4;
    default:
      return 0;
  }
}

function shouldReplaceJob(existing: RngitJob, incoming: RngitJob): boolean {
  const existingTerminal = isTerminalJob(existing);
  const incomingTerminal = isTerminalJob(incoming);
  // A job ID never restarts; once terminal, stale queued/running snapshots
  // cannot replace it even when clock values are noisy or equal.
  if (existingTerminal !== incomingTerminal) return incomingTerminal;
  if (incoming.updated_at_ms !== existing.updated_at_ms) {
    return incoming.updated_at_ms > existing.updated_at_ms;
  }
  const stateDelta = jobStateRank(incoming) - jobStateRank(existing);
  if (stateDelta !== 0) return stateDelta > 0;
  const phaseDelta = jobPhaseRank(incoming) - jobPhaseRank(existing);
  return phaseDelta > 0;
}

function mergeIncomingJobs(
  currentJobs: RngitJob[],
  incoming: RngitJob[],
  prependUnknown: boolean,
): RngitJob[] {
  const next = currentJobs.slice();
  for (const job of incoming) {
    const idx = next.findIndex((existing) => existing.id === job.id);
    if (idx === -1) {
      if (prependUnknown) next.unshift(job);
      else next.push(job);
    } else if (shouldReplaceJob(next[idx], job)) {
      next[idx] = job;
    }
  }
  if (!prependUnknown) {
    next.sort((a, b) => b.created_at_ms - a.created_at_ms);
  }
  return next.slice(0, 50);
}

function errorPatch(
  state: Pick<RngitStoreState, 'statusError' | 'operationError'>,
  patch: { statusError?: string | null; operationError?: string | null },
): Pick<RngitStoreState, 'statusError' | 'operationError' | 'lastError'> {
  const statusError = patch.statusError !== undefined ? patch.statusError : state.statusError;
  const operationError =
    patch.operationError !== undefined ? patch.operationError : state.operationError;
  return { statusError, operationError, lastError: operationError ?? statusError };
}

function omitRecordKey(record: Record<string, true>, key: string): Record<string, true> {
  if (!(key in record)) return record;
  const next: Record<string, true> = {};
  for (const [entryKey, value] of Object.entries(record)) {
    if (entryKey !== key) next[entryKey] = value;
  }
  return next;
}

function reconcileJobsState(
  state: RngitStoreState,
  incoming: RngitJob[],
  prependUnknown: boolean,
): {
  jobs: RngitJob[];
  completedJobIds: Record<string, true>;
  shouldComplete: boolean;
} {
  const previousById = new Map(state.jobs.map((job) => [job.id, job]));
  const jobs = mergeIncomingJobs(state.jobs, incoming, prependUnknown);
  let completedJobIds: Record<string, true> = { ...state.completedJobIds };
  let shouldComplete = false;
  for (const job of incoming) {
    const stored = jobs.find((candidate) => candidate.id === job.id);
    if (!stored) continue;
    const previous = previousById.get(job.id);
    if (!previous) {
      completedJobIds = omitRecordKey(completedJobIds, job.id);
    }
    if (isTerminalJob(stored) && !completedJobIds[stored.id]) {
      completedJobIds[stored.id] = true;
      shouldComplete = true;
    }
  }
  completedJobIds = Object.fromEntries(
    Object.entries(completedJobIds).filter(([id]) => jobs.some((job) => job.id === id)),
  );
  return { jobs, completedJobIds, shouldComplete };
}

export const useRngitStore = create<RngitStoreState>((set, get) => ({
  status: null,
  nodes: [],
  localRepos: [],
  recentRepos: [],
  jobs: [],
  lastError: null,
  statusError: null,
  operationError: null,
  completedJobIds: {},

  refreshStatus: async () => {
    const gen = ++statusRefreshGen;
    try {
      const status = await rngitApi.status();
      if (gen !== statusRefreshGen) return;
      if (!status.ok) {
        const code = status.error ?? 'status_failed';
        logRngitStoreError('status', code);
        set((state) => ({ ...errorPatch(state, { statusError: code }), status }));
      } else {
        set((state) => ({ ...errorPatch(state, { statusError: null }), status }));
      }
    } catch (e) {
      if (gen !== statusRefreshGen) return;
      console.debug(`[rngitStore] ${errLikeToLogString(e)}`);
      const message = e instanceof Error ? e.message : String(e);
      set((state) => errorPatch(state, { statusError: message }));
    }
  },

  refreshNodes: async () => {
    const gen = ++nodesRefreshGen;
    try {
      const res = await rngitApi.nodes();
      if (gen !== nodesRefreshGen) return;
      if (res.ok)
        set((state) => ({ ...errorPatch(state, { statusError: null }), nodes: res.nodes ?? [] }));
    } catch (e) {
      if (gen !== nodesRefreshGen) return;
      console.debug(`[rngitStore] ${errLikeToLogString(e)}`);
      const message = e instanceof Error ? e.message : String(e);
      set((state) => errorPatch(state, { statusError: message }));
    }
  },

  refreshRepos: async () => {
    const gen = ++reposRefreshGen;
    try {
      const res = await rngitApi.repos();
      if (gen !== reposRefreshGen) return;
      if (res.ok) {
        set((state) => ({
          ...errorPatch(state, { statusError: null }),
          localRepos: res.local ?? [],
          recentRepos: res.recent ?? [],
        }));
      }
    } catch (e) {
      if (gen !== reposRefreshGen) return;
      console.debug(`[rngitStore] ${errLikeToLogString(e)}`);
      const message = e instanceof Error ? e.message : String(e);
      set((state) => errorPatch(state, { statusError: message }));
    }
  },

  refreshJobs: async () => {
    const gen = ++jobsRefreshGen;
    try {
      const res = await rngitApi.jobs();
      if (gen !== jobsRefreshGen) return;
      if (res.ok) {
        let shouldComplete = false;
        set((state) => {
          const reconciled = reconcileJobsState(state, res.jobs ?? [], false);
          shouldComplete = reconciled.shouldComplete;
          return {
            ...errorPatch(state, { statusError: null }),
            jobs: reconciled.jobs,
            completedJobIds: reconciled.completedJobIds,
          };
        });
        if (shouldComplete) {
          void get().refreshRepos();
          void get().refreshStatus();
        }
      }
    } catch (e) {
      if (gen !== jobsRefreshGen) return;
      console.debug(`[rngitStore] ${errLikeToLogString(e)}`);
      const message = e instanceof Error ? e.message : String(e);
      set((state) => errorPatch(state, { statusError: message }));
    }
  },

  refreshAll: async () => {
    await Promise.all([
      get().refreshStatus(),
      get().refreshNodes(),
      get().refreshRepos(),
      get().refreshJobs(),
    ]);
  },

  startDiscover: async (seconds = 30) => {
    try {
      const res = await rngitApi.startDiscover(seconds);
      if (!res.ok) {
        const code = res.error ?? 'discover_failed';
        logRngitStoreError('discover', code);
        set((state) => errorPatch(state, { operationError: code }));
      } else {
        set((state) => errorPatch(state, { operationError: null }));
        if (typeof res.discovering_until_ms === 'number' && res.discovering_until_ms > 0) {
          if (discoverRefreshTimer) clearTimeout(discoverRefreshTimer);
          const delay = Math.max(0, res.discovering_until_ms - Date.now()) + 500;
          discoverRefreshTimer = setTimeout(() => {
            discoverRefreshTimer = null;
            void get().refreshStatus();
            void get().refreshNodes();
          }, delay);
        }
      }
      await get().refreshStatus();
    } catch (e) {
      console.debug(`[rngitStore] ${errLikeToLogString(e)}`);
      const message = e instanceof Error ? e.message : String(e);
      set((state) => errorPatch(state, { operationError: message }));
    }
  },

  stopDiscover: async () => {
    if (discoverRefreshTimer) {
      clearTimeout(discoverRefreshTimer);
      discoverRefreshTimer = null;
    }
    try {
      const res = await rngitApi.stopDiscover();
      if (!res.ok) {
        const code = res.error ?? 'stop_discover_failed';
        logRngitStoreError('stop_discover', code);
        set((state) => errorPatch(state, { operationError: code }));
      } else {
        set((state) => errorPatch(state, { operationError: null }));
      }
      await get().refreshStatus();
    } catch (e) {
      console.debug(`[rngitStore] ${errLikeToLogString(e)}`);
      const message = e instanceof Error ? e.message : String(e);
      set((state) => errorPatch(state, { operationError: message }));
    }
  },

  saveNode: async (hash, name) => {
    try {
      const res = await rngitApi.saveNode(hash, name);
      if (!res.ok) {
        const code = res.error ?? 'save_node_failed';
        logRngitStoreError('save_node', code);
        set((state) => errorPatch(state, { operationError: code }));
      } else {
        set((state) => errorPatch(state, { operationError: null }));
      }
      await get().refreshNodes();
    } catch (e) {
      console.debug(`[rngitStore] ${errLikeToLogString(e)}`);
      const message = e instanceof Error ? e.message : String(e);
      set((state) => errorPatch(state, { operationError: message }));
    }
  },

  deleteNode: async (hash) => {
    try {
      const res = await rngitApi.deleteNode(hash);
      if (!res.ok) {
        const code = res.error ?? 'delete_node_failed';
        logRngitStoreError('delete_node', code);
        set((state) => errorPatch(state, { operationError: code }));
      } else {
        set((state) => errorPatch(state, { operationError: null }));
      }
      await get().refreshNodes();
    } catch (e) {
      console.debug(`[rngitStore] ${errLikeToLogString(e)}`);
      const message = e instanceof Error ? e.message : String(e);
      set((state) => errorPatch(state, { operationError: message }));
    }
  },

  startClone: async (url, parentDir, name) => {
    try {
      const res = (await window.electronAPI.reticulum.rngit.clone({
        url,
        parent_dir: parentDir,
        ...(name ? { name } : {}),
      })) as { ok?: boolean; job?: RngitJob; error?: string };
      if (res.ok === false) {
        const code = res.error ?? 'clone_failed';
        logRngitStoreError('clone', code);
        set((state) => errorPatch(state, { operationError: code }));
        return null;
      }
      set((state) => errorPatch(state, { operationError: null }));
      if (res.job) get().applyJobEvent(res.job);
      return res.job ?? null;
    } catch (e) {
      console.debug(`[rngitStore] ${errLikeToLogString(e)}`);
      const message = e instanceof Error ? e.message : String(e);
      set((state) => errorPatch(state, { operationError: message }));
      return null;
    }
  },

  updateRepo: async (repoId) => {
    try {
      const res = (await window.electronAPI.reticulum.rngit.startJob({
        kind: 'update',
        repo_id: repoId,
      })) as { ok?: boolean; job?: RngitJob; error?: string };
      if (res.ok === false) {
        const code = res.error ?? 'update_failed';
        logRngitStoreError('update', code);
        set((state) => errorPatch(state, { operationError: code }));
      } else {
        set((state) => errorPatch(state, { operationError: null }));
        if (res.job) get().applyJobEvent(res.job);
      }
    } catch (e) {
      console.debug(`[rngitStore] ${errLikeToLogString(e)}`);
      const message = e instanceof Error ? e.message : String(e);
      set((state) => errorPatch(state, { operationError: message }));
    }
  },

  pushRepo: async (repoId, url, force = false, prune = false) => {
    try {
      const res = (await window.electronAPI.reticulum.rngit.startJob({
        kind: 'push_all',
        repo_id: repoId,
        ...(url ? { url } : {}),
        force,
        prune,
      })) as { ok?: boolean; job?: RngitJob; error?: string };
      if (res.ok === false) {
        const code = res.error ?? 'push_failed';
        logRngitStoreError('push', code);
        set((state) => errorPatch(state, { operationError: code }));
      } else {
        set((state) => errorPatch(state, { operationError: null }));
        if (res.job) get().applyJobEvent(res.job);
      }
    } catch (e) {
      console.debug(`[rngitStore] ${errLikeToLogString(e)}`);
      const message = e instanceof Error ? e.message : String(e);
      set((state) => errorPatch(state, { operationError: message }));
    }
  },

  downloadRelease: async (url, tag, artifact, destDir, expectedSigner) => {
    try {
      const res = (await window.electronAPI.reticulum.rngit.downloadRelease({
        url,
        tag,
        artifact,
        dest_dir: destDir,
        ...(expectedSigner ? { expected_signer: expectedSigner } : {}),
      })) as { ok?: boolean; job?: RngitJob; error?: string };
      if (res.ok === false) {
        const code = res.error ?? 'download_failed';
        logRngitStoreError('download', code);
        set((state) => errorPatch(state, { operationError: code }));
      } else {
        set((state) => errorPatch(state, { operationError: null }));
        if (res.job) get().applyJobEvent(res.job);
      }
    } catch (e) {
      console.debug(`[rngitStore] ${errLikeToLogString(e)}`);
      const message = e instanceof Error ? e.message : String(e);
      set((state) => errorPatch(state, { operationError: message }));
    }
  },

  applyJobEvent: (payload) => {
    const job =
      payload && typeof payload === 'object' && 'job' in payload
        ? (payload as { job?: unknown }).job
        : payload;
    if (!isJob(job)) return;
    let shouldComplete = false;
    set((state) => {
      const reconciled = reconcileJobsState(state, [job], true);
      shouldComplete = reconciled.shouldComplete;
      return {
        jobs: reconciled.jobs,
        completedJobIds: reconciled.completedJobIds,
      };
    });
    if (shouldComplete) {
      void get().refreshRepos();
      void get().refreshStatus();
    }
  },

  applyNodesUpdated: () => {
    void get().refreshNodes();
    void get().refreshStatus();
  },
}));
