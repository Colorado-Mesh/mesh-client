/** Sidecar `/api/v1/rngit/*` response types + typed wrappers. */

export interface RngitNode {
  destination_hash: string;
  display_name?: string | null;
  last_seen_ms?: number;
  saved?: boolean;
  source?: string;
}

export interface RngitLocalRepo {
  id: string;
  url: string;
  label?: string;
  path?: string;
  kind?: string;
  created_at_ms?: number;
  last_fetched_at_ms?: number | null;
  head?: string | null;
}

export interface RngitRecentRepo {
  url: string;
  last_opened_ms?: number;
}

export interface RngitJob {
  id: string;
  kind: string;
  state: string;
  phase: string;
  label: string;
  created_at_ms: number;
  updated_at_ms: number;
  error?: string | null;
  result?: Record<string, unknown> | null;
}

export interface RngitHostServing {
  enabled: boolean;
  running: boolean;
  content_source?: string | null;
  display_name?: string | null;
  default_rules?: string;
  prune_synced?: boolean;
  autostart?: boolean;
  destination_hash?: string | null;
  started_at_ms?: number | null;
  last_error?: string | null;
  identity_hash?: string | null;
}

export interface RngitHostRepo {
  group: string;
  name: string;
  bytes: number;
  open: boolean;
  following?: { kind: string; source: string; synced: number } | null;
}

export interface RngitStatus {
  ok: boolean;
  available?: boolean;
  live?: boolean;
  identity_hash?: string | null;
  discovering?: boolean;
  active_jobs?: number;
  host?: RngitHostServing;
  error?: string;
}

export interface RngitRef {
  name: string;
  target: string;
}

export interface RngitRefs {
  ok: boolean;
  head?: string | null;
  refs?: RngitRef[];
  error?: string;
}

export interface RngitReleaseSummary {
  tag: string;
  hash?: string;
  created?: number;
  status?: string;
  created_by?: string;
  preview?: string;
  format?: string;
  artifacts?: number;
}

export interface RngitReleaseDetail {
  tag: string;
  status?: string;
  notes?: string;
  notes_format?: string;
  created_by?: string;
  created?: number;
  artifacts?: { name: string; size: number }[];
}

export interface RngitWorkSummary {
  id: number;
  title: string;
  author?: string;
  created?: number;
  edited?: number;
  format?: string;
  comments?: number;
}

export interface RngitWorkDoc {
  id: number;
  scope: string;
  title: string;
  content: string;
  format?: string;
  author?: string;
  created?: number;
  edited?: number;
  verified?: boolean;
  comments?: unknown[];
}

export interface RngitRulesParsed {
  perms: string[];
  who: string;
}

// Narrow wrappers over electronAPI.reticulum proxy methods.
function rngitPost<T>(path: string, body: Record<string, unknown>): Promise<T> {
  return window.electronAPI.reticulum.proxyPost(path, body) as Promise<T>;
}

function rngitGet<T>(path: string): Promise<T> {
  return window.electronAPI.reticulum.proxyGet(path) as Promise<T>;
}

function rngitPut<T>(path: string, body: Record<string, unknown>): Promise<T> {
  return window.electronAPI.reticulum.proxyPut(path, body) as Promise<T>;
}

function rngitDelete<T>(path: string): Promise<T> {
  return window.electronAPI.reticulum.proxyDelete(path) as Promise<T>;
}

export const rngitApi = {
  status: () => rngitGet<RngitStatus>('/api/v1/rngit/status'),
  startDiscover: (seconds = 30) =>
    rngitPost<{ ok: boolean; error?: string; discovering_until_ms?: number }>(
      '/api/v1/rngit/discover',
      { seconds },
    ),
  stopDiscover: () => rngitDelete<{ ok: boolean; error?: string }>('/api/v1/rngit/discover'),
  nodes: (savedOnly = false) =>
    rngitGet<{ ok: boolean; nodes: RngitNode[] }>(
      `/api/v1/rngit/nodes${savedOnly ? '?saved=1' : ''}`,
    ),
  saveNode: (destination_hash: string, display_name?: string) =>
    rngitPost<{ ok: boolean; node?: RngitNode; error?: string }>('/api/v1/rngit/nodes', {
      destination_hash,
      ...(display_name ? { display_name } : {}),
    }),
  deleteNode: (hash: string) =>
    rngitDelete<{ ok: boolean; error?: string }>(`/api/v1/rngit/nodes/${encodeURIComponent(hash)}`),
  refs: (url: string) => rngitPost<RngitRefs>('/api/v1/rngit/refs', { url }),
  releases: (url: string) =>
    rngitPost<{
      ok: boolean;
      latest?: string | null;
      releases?: RngitReleaseSummary[];
      error?: string;
    }>('/api/v1/rngit/releases/list', { url }),
  releaseDetail: (url: string, tag: string) =>
    rngitPost<{ ok: boolean; release?: RngitReleaseDetail; error?: string }>(
      '/api/v1/rngit/releases/detail',
      { url, tag },
    ),
  workList: (url: string, scope = 'all') =>
    rngitPost<{
      ok: boolean;
      active?: RngitWorkSummary[];
      completed?: RngitWorkSummary[];
      proposed?: RngitWorkSummary[];
      error?: string;
    }>('/api/v1/rngit/work/list', { url, scope }),
  workView: (url: string, id: number, scope: string) =>
    rngitPost<{ ok: boolean; doc?: RngitWorkDoc; error?: string }>('/api/v1/rngit/work/view', {
      url,
      id,
      scope,
    }),
  workCreate: (url: string, kind: 'new' | 'propose', title: string, text: string) =>
    rngitPost<{ ok: boolean; id?: number; scope?: string; error?: string }>(
      '/api/v1/rngit/work/create',
      { url, kind, title, text },
    ),
  workComment: (url: string, id: number, scope: string, text: string) =>
    rngitPost<{ ok: boolean; id?: number; error?: string }>('/api/v1/rngit/work/comment', {
      url,
      id,
      scope,
      text,
    }),
  workMove: (url: string, id: number, complete: boolean) =>
    rngitPost<{ ok: boolean; id?: number; scope?: string; error?: string }>(
      complete ? '/api/v1/rngit/work/complete' : '/api/v1/rngit/work/activate',
      { url, id },
    ),
  workDelete: (url: string, id: number, scope: string) =>
    rngitPost<{ ok: boolean; error?: string }>('/api/v1/rngit/work/delete', { url, id, scope }),
  perms: (url: string, groupLevel: boolean, content?: string) =>
    rngitPost<{
      ok: boolean;
      content?: string;
      parsed?: RngitRulesParsed[];
      error?: string;
    }>(groupLevel ? '/api/v1/rngit/perms/group' : '/api/v1/rngit/perms/repo', {
      url,
      ...(content != null ? { content } : {}),
    }),
  repoMutation: (
    operation: string,
    body: { url: string; source?: string; ref?: string; tag?: string },
  ) => rngitPost<{ ok: boolean; error?: string }>(`/api/v1/rngit/repo/${operation}`, body),
  repos: () =>
    rngitGet<{ ok: boolean; local: RngitLocalRepo[]; recent: RngitRecentRepo[] }>(
      '/api/v1/rngit/repos',
    ),
  jobs: (activeOnly = false) =>
    rngitGet<{ ok: boolean; jobs: RngitJob[] }>(
      `/api/v1/rngit/jobs${activeOnly ? '?active=1' : ''}`,
    ),
  job: (id: string) =>
    rngitGet<{ ok: boolean; job?: RngitJob }>(`/api/v1/rngit/jobs/${encodeURIComponent(id)}`),
  cancelJob: (id: string) =>
    rngitDelete<{ ok: boolean; error?: string }>(`/api/v1/rngit/jobs/${encodeURIComponent(id)}`),
  localLog: (repoId: string, ref: string, skip: number, limit: number) =>
    rngitGet<{
      ok: boolean;
      commits?: {
        id: string;
        short_id: string;
        author: string;
        time: number;
        subject: string;
      }[];
      has_more?: boolean;
      history_limit_reached?: boolean;
      error?: string;
    }>(
      `/api/v1/rngit/local/${encodeURIComponent(repoId)}/log?ref=${encodeURIComponent(ref)}&skip=${skip}&limit=${limit}`,
    ),
  localCommit: (repoId: string, sha: string) =>
    rngitGet<{
      ok: boolean;
      commit?: {
        id: string;
        subject: string;
        author: string;
        email: string;
        time: number;
        message: string;
        changes: { path: string; kind: string }[];
        more_changes?: boolean;
      };
      error?: string;
    }>(`/api/v1/rngit/local/${encodeURIComponent(repoId)}/commit/${encodeURIComponent(sha)}`),
  localTree: (repoId: string, ref: string, path: string) =>
    rngitGet<{
      ok: boolean;
      entries?: { name: string; kind: string; size?: number | null }[];
      error?: string;
    }>(
      `/api/v1/rngit/local/${encodeURIComponent(repoId)}/tree?ref=${encodeURIComponent(ref)}&path=${encodeURIComponent(path)}`,
    ),
  localFile: (repoId: string, ref: string, path: string) =>
    rngitGet<{
      ok: boolean;
      size?: number;
      text?: string | null;
      truncated?: boolean;
      kind?: string;
      error?: string;
    }>(
      `/api/v1/rngit/local/${encodeURIComponent(repoId)}/file?ref=${encodeURIComponent(ref)}&path=${encodeURIComponent(path)}`,
    ),
  hostStatus: () =>
    rngitGet<{ ok: boolean; serving?: RngitHostServing; error?: string }>(
      '/api/v1/rngit/host/status',
    ),
  setHostServing: (body: Record<string, unknown>) =>
    rngitPut<{ ok: boolean; serving?: RngitHostServing; error?: string }>(
      '/api/v1/rngit/host/serving',
      body,
    ),
  hostRepos: () =>
    rngitGet<{ ok: boolean; repos?: RngitHostRepo[]; error?: string }>('/api/v1/rngit/host/repos'),
  hostCreateRepo: (body: Record<string, unknown>) =>
    rngitPost<{ ok: boolean; error?: string }>('/api/v1/rngit/host/repos', body),
  hostFollow: (body: Record<string, unknown>) =>
    rngitPost<{ ok: boolean; job?: RngitJob; error?: string }>(
      '/api/v1/rngit/host/repos/follow',
      body,
    ),
  hostSync: (group: string, name: string) =>
    rngitPost<{ ok: boolean; job?: RngitJob; error?: string }>('/api/v1/rngit/host/repos/sync', {
      group,
      name,
    }),
  hostRename: (body: Record<string, unknown>) =>
    rngitPost<{ ok: boolean; error?: string }>('/api/v1/rngit/host/repos/rename', body),
  hostDeleteRepo: (group: string, name: string) =>
    rngitDelete<{ ok: boolean; error?: string }>(
      `/api/v1/rngit/host/repos/${encodeURIComponent(group)}/${encodeURIComponent(name)}`,
    ),
  hostRulesGet: (group: string, name?: string) =>
    rngitGet<{
      ok: boolean;
      content?: string;
      parsed?: RngitRulesParsed[];
      public_read?: boolean;
      group_public_read?: boolean;
      target_id?: string;
      error?: string;
    }>(
      `/api/v1/rngit/host/repos/rules?group=${encodeURIComponent(group)}${
        name ? `&name=${encodeURIComponent(name)}` : ''
      }`,
    ),
  hostRulesSet: (group: string, name: string | undefined, content: string, targetId: string) =>
    rngitPut<{ ok: boolean; parsed?: RngitRulesParsed[]; error?: string }>(
      '/api/v1/rngit/host/repos/rules',
      { group, ...(name ? { name } : {}), content, target_id: targetId },
    ),
  hostReadable: (peer: string) =>
    rngitGet<{ ok: boolean; repos?: { group: string; name: string }[]; error?: string }>(
      `/api/v1/rngit/host/readable?peer=${encodeURIComponent(peer)}`,
    ),
  hostAccessCheck: (group: string, name: string | undefined, peer: string) =>
    rngitGet<{
      ok: boolean;
      perms?: Record<string, boolean>;
      error?: string;
    }>(
      `/api/v1/rngit/host/access/check?group=${encodeURIComponent(group)}${
        name ? `&name=${encodeURIComponent(name)}` : ''
      }&peer=${encodeURIComponent(peer)}`,
    ),
  hostActivity: (limit = 50) =>
    rngitGet<{
      ok: boolean;
      activity?: { at_ms: number; path: string; peer_hash?: string | null; status: number }[];
      error?: string;
    }>(`/api/v1/rngit/host/activity?limit=${limit}`),
};
