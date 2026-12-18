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

export interface RngitStoreState {
  status: RngitStatus | null;
  nodes: RngitNode[];
  localRepos: RngitLocalRepo[];
  recentRepos: RngitRecentRepo[];
  jobs: RngitJob[];
  lastError: string | null;
  refreshStatus: () => Promise<void>;
  refreshNodes: () => Promise<void>;
  refreshRepos: () => Promise<void>;
  refreshJobs: () => Promise<void>;
  refreshAll: () => Promise<void>;
  startDiscover: (seconds?: number) => Promise<void>;
  stopDiscover: () => Promise<void>;
  saveNode: (hash: string, name?: string) => Promise<void>;
  deleteNode: (hash: string) => Promise<void>;
  startClone: (url: string, parentDir: string, name?: string) => Promise<boolean>;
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

function mergeJob(jobs: RngitJob[], next: RngitJob): RngitJob[] {
  const idx = jobs.findIndex((j) => j.id === next.id);
  if (idx === -1) return [next, ...jobs].slice(0, 50);
  const copy = jobs.slice();
  copy[idx] = next;
  return copy;
}

export const useRngitStore = create<RngitStoreState>((set, get) => ({
  status: null,
  nodes: [],
  localRepos: [],
  recentRepos: [],
  jobs: [],
  lastError: null,

  refreshStatus: async () => {
    try {
      const status = await rngitApi.status();
      if (!status.ok) {
        const code = status.error ?? 'status_failed';
        logRngitStoreError('status', code);
        set({ status, lastError: code });
      } else {
        set({ status, lastError: null });
      }
    } catch (e) {
      console.debug(`[rngitStore] ${errLikeToLogString(e)}`);
      set({ lastError: e instanceof Error ? e.message : String(e) });
    }
  },

  refreshNodes: async () => {
    try {
      const res = await rngitApi.nodes();
      if (res.ok) set({ nodes: res.nodes ?? [] });
    } catch (e) {
      console.debug(`[rngitStore] ${errLikeToLogString(e)}`);
      set({ lastError: e instanceof Error ? e.message : String(e) });
    }
  },

  refreshRepos: async () => {
    try {
      const res = await rngitApi.repos();
      if (res.ok) set({ localRepos: res.local ?? [], recentRepos: res.recent ?? [] });
    } catch (e) {
      console.debug(`[rngitStore] ${errLikeToLogString(e)}`);
      set({ lastError: e instanceof Error ? e.message : String(e) });
    }
  },

  refreshJobs: async () => {
    try {
      const res = await rngitApi.jobs();
      if (res.ok) set({ jobs: res.jobs ?? [] });
    } catch (e) {
      console.debug(`[rngitStore] ${errLikeToLogString(e)}`);
      set({ lastError: e instanceof Error ? e.message : String(e) });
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
        set({ lastError: code });
      }
      await get().refreshStatus();
    } catch (e) {
      console.debug(`[rngitStore] ${errLikeToLogString(e)}`);
      set({ lastError: e instanceof Error ? e.message : String(e) });
    }
  },

  stopDiscover: async () => {
    try {
      await rngitApi.stopDiscover();
      await get().refreshStatus();
    } catch (e) {
      console.debug(`[rngitStore] ${errLikeToLogString(e)}`);
      set({ lastError: e instanceof Error ? e.message : String(e) });
    }
  },

  saveNode: async (hash, name) => {
    try {
      const res = await rngitApi.saveNode(hash, name);
      if (!res.ok) {
        const code = res.error ?? 'save_node_failed';
        logRngitStoreError('save_node', code);
        set({ lastError: code });
      }
      await get().refreshNodes();
    } catch (e) {
      console.debug(`[rngitStore] ${errLikeToLogString(e)}`);
      set({ lastError: e instanceof Error ? e.message : String(e) });
    }
  },

  deleteNode: async (hash) => {
    try {
      await rngitApi.deleteNode(hash);
      await get().refreshNodes();
    } catch (e) {
      console.debug(`[rngitStore] ${errLikeToLogString(e)}`);
      set({ lastError: e instanceof Error ? e.message : String(e) });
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
        set({ lastError: code });
        return false;
      }
      if (res.job) set({ jobs: mergeJob(get().jobs, res.job) });
      return true;
    } catch (e) {
      console.debug(`[rngitStore] ${errLikeToLogString(e)}`);
      set({ lastError: e instanceof Error ? e.message : String(e) });
      return false;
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
        set({ lastError: code });
      } else if (res.job) set({ jobs: mergeJob(get().jobs, res.job) });
    } catch (e) {
      console.debug(`[rngitStore] ${errLikeToLogString(e)}`);
      set({ lastError: e instanceof Error ? e.message : String(e) });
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
        set({ lastError: code });
      } else if (res.job) set({ jobs: mergeJob(get().jobs, res.job) });
    } catch (e) {
      console.debug(`[rngitStore] ${errLikeToLogString(e)}`);
      set({ lastError: e instanceof Error ? e.message : String(e) });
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
        set({ lastError: code });
      } else if (res.job) set({ jobs: mergeJob(get().jobs, res.job) });
    } catch (e) {
      console.debug(`[rngitStore] ${errLikeToLogString(e)}`);
      set({ lastError: e instanceof Error ? e.message : String(e) });
    }
  },

  applyJobEvent: (payload) => {
    const job =
      payload && typeof payload === 'object' && 'job' in payload
        ? (payload as { job?: unknown }).job
        : payload;
    if (!isJob(job)) return;
    const prev = get().jobs.find((j) => j.id === job.id);
    set({ jobs: mergeJob(get().jobs, job) });
    const terminal =
      job.state === 'succeeded' || job.state === 'failed' || job.state === 'cancelled';
    const wasTerminal = prev ? prev.state !== 'running' && prev.state !== 'queued' : false;
    if (terminal && !wasTerminal) {
      void get().refreshRepos();
      void get().refreshStatus();
    }
  },

  applyNodesUpdated: () => {
    void get().refreshNodes();
  },
}));
