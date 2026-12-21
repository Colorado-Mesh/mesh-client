import {
  Copy,
  FolderOpen,
  PanelLeftClose,
  PanelLeftOpen,
  PanelTopClose,
  PanelTopOpen,
  RefreshCw,
} from 'lucide-react-motion';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  rngitApi,
  type RngitJob,
  type RngitReleaseDetail,
  type RngitReleaseSummary,
  type RngitRulesParsed,
  type RngitWorkDoc,
  type RngitWorkSummary,
} from '@/renderer/lib/rngit/rngitApi';
import { analyzeRngitAddress, humanizeRngitError } from '@/renderer/lib/rngit/rngitErrors';
import { canonicalizeRngitRules } from '@/renderer/lib/rngit/rngitPermissions';
import {
  resolveRngitLocalRef,
  resolveRngitRefAfterLoad,
  RNGIT_HEAD_REF,
} from '@/renderer/lib/rngit/rngitRefs';
import { useRngitUiError } from '@/renderer/lib/rngit/useRngitUiError';
import { writeClipboardText } from '@/renderer/lib/writeClipboardText';
import { useRngitStore } from '@/renderer/stores/rngitStore';
import { RETICULUM_RNGIT_REPOS_DOCS_URL } from '@/shared/docsSite';

import { asAppTranslationKey } from '../../lib/i18nKeys';
import { PromptModal } from '../PromptModal';
import { DocsSiteLink } from '../ui/DocsSiteLink';
import { INPUT_BOX_CLASS, INPUT_CLASS, TEXTAREA_CLASS } from '../ui/formClasses';
import RngitCodePreview from './RngitCodePreview';

const BTN =
  'border-ink-600 text-ink-200 hover:bg-ink-700 rounded border px-2.5 py-1 text-xs disabled:opacity-50';
const BTN_PRIMARY =
  'bg-brand-green text-app-bg hover:brightness-110 rounded px-2.5 py-1 text-xs font-medium disabled:opacity-50';
const PANEL = 'border-ink-700 bg-ink-850 rounded-lg border p-3';

type RepoTab = 'files' | 'releases' | 'work' | 'admin';

const RNGIT_CLIENT_JOB_KINDS = new Set(['clone', 'update', 'push_all', 'release_download']);
const RNGIT_SIDEBAR_COLLAPSED_KEY = 'mesh-client:rngit:sidebarCollapsed';
const RNGIT_REPO_TASKS_COLLAPSED_KEY = 'mesh-client:rngit:repoTasksCollapsed';
const RNGIT_HISTORY_OPEN_KEY = 'mesh-client:rngit:historyOpen';
const RNGIT_FILES_COLUMN_COLLAPSED_KEY = 'mesh-client:rngit:filesColumnCollapsed';

function readStoredFlag(key: string, fallback: boolean): boolean {
  try {
    const stored = localStorage.getItem(key);
    return stored === null ? fallback : stored === '1';
  } catch (e: unknown) {
    console.debug('[renderer/components/rngit/RngitPanel] catch:', e);
    return fallback;
  }
}

function persistStoredFlag(key: string, value: boolean): void {
  try {
    localStorage.setItem(key, value ? '1' : '0');
  } catch (e: unknown) {
    console.debug('[renderer/components/rngit/RngitPanel] catch:', e);
  }
}

function rngitRepoPublicLabel(url: string): string {
  const parsed = analyzeRngitAddress(url);
  if (parsed.kind === 'repo' && parsed.url && parsed.hash) {
    const prefix = `rns://${parsed.hash}/`;
    if (parsed.url.startsWith(prefix)) return parsed.url.slice(prefix.length);
  }
  return url;
}

function logRngitApiFailure(operation: string, code: string): void {
  const safeCode = /^[a-z][a-z0-9_]{0,63}$/.test(code) ? code : 'error';
  console.warn(`mcL1658 [RngitPanel] ${operation} failed: ${safeCode}`);
}

function fmtTime(sec?: number): string {
  if (!sec || !Number.isFinite(sec)) return '';
  try {
    return new Date(sec * 1000).toLocaleString();
  } catch {
    // catch-no-log-ok date formatting fallback
    return String(sec);
  }
}

export default function RngitPanel({ isActive }: Readonly<{ isActive?: boolean }>) {
  const { t } = useTranslation();
  const status = useRngitStore((s) => s.status);
  const nodes = useRngitStore((s) => s.nodes);
  const localRepos = useRngitStore((s) => s.localRepos);
  const recentRepos = useRngitStore((s) => s.recentRepos);
  const jobs = useRngitStore((s) => s.jobs);
  const lastError = useRngitStore((s) => s.lastError);
  const refreshAll = useRngitStore((s) => s.refreshAll);
  const refreshRepos = useRngitStore((s) => s.refreshRepos);
  const startDiscover = useRngitStore((s) => s.startDiscover);
  const stopDiscover = useRngitStore((s) => s.stopDiscover);
  const saveNode = useRngitStore((s) => s.saveNode);
  const deleteNode = useRngitStore((s) => s.deleteNode);
  const startClone = useRngitStore((s) => s.startClone);
  const updateRepo = useRngitStore((s) => s.updateRepo);
  const downloadRelease = useRngitStore((s) => s.downloadRelease);

  const [urlInput, setUrlInput] = useState('');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() =>
    readStoredFlag(RNGIT_SIDEBAR_COLLAPSED_KEY, false),
  );
  const [repoTasksCollapsed, setRepoTasksCollapsed] = useState(() =>
    readStoredFlag(RNGIT_REPO_TASKS_COLLAPSED_KEY, false),
  );
  const [historyOpen, setHistoryOpen] = useState(() =>
    readStoredFlag(RNGIT_HISTORY_OPEN_KEY, false),
  );
  const [filesColumnCollapsed, setFilesColumnCollapsed] = useState(() =>
    readStoredFlag(RNGIT_FILES_COLUMN_COLLAPSED_KEY, false),
  );
  const [selectedUrl, setSelectedUrl] = useState<string | null>(null);
  const [selectedRepoId, setSelectedRepoId] = useState<string | null>(null);
  const selectionSeqRef = useRef(0);
  const refsRequestRef = useRef(0);
  const localRefRef = useRef<string | null>(null);
  const permsRequestRef = useRef(0);
  const commitRequestRef = useRef(0);
  const treeRequestRef = useRef(0);
  const fileRequestRef = useRef(0);
  const logMoreRequestRef = useRef(0);
  const releaseRequestRef = useRef(0);
  const workRequestRef = useRef(0);
  const identityHashRef = useRef<string | null>(null);
  const pendingCloneRef = useRef<{
    jobId: string;
    identity: string | null;
    selectionSeq: number;
    refreshRequested: boolean;
  } | null>(null);
  const [refs, setRefs] = useState<{ name: string; target: string }[]>([]);
  const [head, setHead] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useRngitUiError('RngitPanel');
  const [tab, setTab] = useState<RepoTab>('files');
  const [selectedRef, setSelectedRef] = useState('HEAD');
  const [ownRepos, setOwnRepos] = useState<{ group: string; name: string }[]>([]);

  // Files tab state
  const [commits, setCommits] = useState<
    { id: string; short_id: string; author: string; time: number; subject: string }[]
  >([]);
  const [commitsMore, setCommitsMore] = useState(false);
  const [commitDetail, setCommitDetail] = useState<{
    id: string;
    subject: string;
    author: string;
    email: string;
    time: number;
    message: string;
    changes: { path: string; kind: string }[];
  } | null>(null);
  const [treePath, setTreePath] = useState('');
  const [treeEntries, setTreeEntries] = useState<
    { name: string; kind: string; size?: number | null }[]
  >([]);
  const [fileView, setFileView] = useState<{
    path: string;
    text?: string | null;
    kind?: string;
    size?: number;
    truncated?: boolean;
  } | null>(null);

  // Releases tab state
  const [releases, setReleases] = useState<RngitReleaseSummary[]>([]);
  const [latestRelease, setLatestRelease] = useState<string | null>(null);
  const [releaseDetail, setReleaseDetail] = useState<RngitReleaseDetail | null>(null);
  const [releaseDetailUrl, setReleaseDetailUrl] = useState<string | null>(null);

  // Work tab state
  const [workActive, setWorkActive] = useState<RngitWorkSummary[]>([]);
  const [workCompleted, setWorkCompleted] = useState<RngitWorkSummary[]>([]);
  const [workProposed, setWorkProposed] = useState<RngitWorkSummary[]>([]);
  const [workDoc, setWorkDoc] = useState<RngitWorkDoc | null>(null);
  const [workDocUrl, setWorkDocUrl] = useState<string | null>(null);
  const [workTitle, setWorkTitle] = useState('');
  const [workText, setWorkText] = useState('');
  const [workComment, setWorkComment] = useState('');

  // Admin tab state
  const [adminSource, setAdminSource] = useState('');
  const [adminRef, setAdminRef] = useState('');
  const [permsText, setPermsText] = useState('');
  const [permsParsed, setPermsParsed] = useState<RngitRulesParsed[]>([]);
  const [permsGroup, setPermsGroup] = useState(false);
  const [permsLoaded, setPermsLoaded] = useState(false);
  const [permsError, setPermsError] = useState<string | null>(null);
  const [downloadPrompt, setDownloadPrompt] = useState<{
    url: string;
    tag: string;
    artifact: string;
    destDir: string;
  } | null>(null);

  const selectedRepo = useMemo(
    () => localRepos.find((r) => r.id === selectedRepoId) ?? null,
    [localRepos, selectedRepoId],
  );
  const localRef = useMemo(
    () => (selectedRepo ? resolveRngitLocalRef(selectedRef, selectedRepo.head) : null),
    [selectedRepo, selectedRef],
  );

  useEffect(() => {
    localRefRef.current = localRef;
  }, [localRef]);

  const failApi = useCallback(
    (e: unknown, fallback: string) => {
      console.debug(`[RngitPanel] ${fallback}: ${e instanceof Error ? e.message : String(e)}`);
      setError(e instanceof Error && e.message ? e.message : fallback);
    },
    [setError],
  );

  useEffect(() => {
    if (!isActive) return;
    void refreshAll();
  }, [isActive, refreshAll]);

  useEffect(() => {
    const next = status?.identity_hash ?? null;
    if (identityHashRef.current === null) {
      identityHashRef.current = next;
      return;
    }
    if (identityHashRef.current === next) return;
    identityHashRef.current = next;
    selectionSeqRef.current += 1;
    pendingCloneRef.current = null;
    setSelectedUrl(null);
    setSelectedRepoId(null);
    setRefs([]);
    setHead(null);
    setCommits([]);
    setCommitDetail(null);
    setTreeEntries([]);
    setFileView(null);
    setReleases([]);
    setReleaseDetail(null);
    setWorkDoc(null);
    setPermsText('');
    setOwnRepos([]);
    void refreshAll();
  }, [status?.identity_hash, refreshAll]);

  const ownDestination = status?.host?.destination_hash ?? null;
  useEffect(() => {
    if (!isActive || !ownDestination) return;
    let cancelled = false;
    void rngitApi
      .hostRepos()
      .then((res) => {
        if (!cancelled && res.ok) {
          setOwnRepos((res.repos ?? []).map((r) => ({ group: r.group, name: r.name })));
        }
      })
      .catch((e: unknown) => {
        console.debug(
          `[RngitPanel] own hosted repos load failed: ${e instanceof Error ? e.message : String(e)}`,
        );
      });
    return () => {
      cancelled = true;
    };
  }, [isActive, ownDestination]);

  const loadRefs = useCallback(
    async (url: string, preserveRef: string | null = null) => {
      const selection = selectionSeqRef.current;
      const request = ++refsRequestRef.current;
      setBusy(true);
      setError(null);
      try {
        const res = await rngitApi.refs(url);
        if (selection !== selectionSeqRef.current || request !== refsRequestRef.current) return;
        if (!res.ok) {
          const code = res.error ?? 'refs_failed';
          logRngitApiFailure('refs', code);
          setError(code);
          setRefs([]);
          setHead(null);
        } else {
          const loadedRefs = res.refs ?? [];
          setRefs(loadedRefs);
          setHead(res.head ?? null);
          setSelectedRef(resolveRngitRefAfterLoad(preserveRef, loadedRefs));
        }
      } catch (e) {
        // catch-no-log-ok failApi logs via console.debug
        if (selection !== selectionSeqRef.current || request !== refsRequestRef.current) return;
        failApi(e, 'refs_failed');
      } finally {
        if (request === refsRequestRef.current) {
          setBusy(false);
        }
      }
    },
    [failApi, setError],
  );

  const openUrl = useCallback(
    (raw: string) => {
      const check = analyzeRngitAddress(raw);
      if (check.kind !== 'repo' || !check.url) {
        const code =
          check.kind === 'node'
            ? 'node_address_not_repo'
            : check.kind === 'incomplete'
              ? 'address_needs_repo'
              : 'invalid_url';
        console.debug(`[RngitPanel] address validation failed (${check.kind})`);
        setError(code);
        return;
      }
      const url = check.url;
      selectionSeqRef.current += 1;
      setSelectedUrl(url);
      setSelectedRepoId(null);
      setRefs([]);
      setHead(null);
      setError(null);
      setTab('files');
      setReleases([]);
      setLatestRelease(null);
      setReleaseDetail(null);
      setReleaseDetailUrl(null);
      setWorkActive([]);
      setWorkCompleted([]);
      setWorkProposed([]);
      setWorkDoc(null);
      setWorkDocUrl(null);
      setCommits([]);
      setCommitDetail(null);
      setTreeEntries([]);
      setFileView(null);
      setPermsText('');
      setPermsParsed([]);
      setPermsLoaded(false);
      setPermsError(null);
      permsRequestRef.current += 1;
      setDownloadPrompt(null);
      void loadRefs(url);
    },
    [loadRefs, setError],
  );

  const selectLocalRepo = useCallback(
    (id: string) => {
      const repo = useRngitStore.getState().localRepos.find((r) => r.id === id);
      if (!repo) return false;
      selectionSeqRef.current += 1;
      setSelectedRepoId(id);
      setSelectedUrl(repo.url);
      setSelectedRef(RNGIT_HEAD_REF);
      setRefs([]);
      setHead(null);
      setError(null);
      setCommits([]);
      setCommitDetail(null);
      setTreeEntries([]);
      setFileView(null);
      setTreePath('');
      setReleases([]);
      setLatestRelease(null);
      setReleaseDetail(null);
      setReleaseDetailUrl(null);
      setWorkActive([]);
      setWorkCompleted([]);
      setWorkProposed([]);
      setWorkDoc(null);
      setWorkDocUrl(null);
      setWorkComment('');
      setPermsText('');
      setPermsParsed([]);
      setPermsLoaded(false);
      setPermsError(null);
      permsRequestRef.current += 1;
      setDownloadPrompt(null);
      setTab('files');
      void loadRefs(repo.url);
      return true;
    },
    [loadRefs, setError],
  );

  // Load tab data.
  useEffect(() => {
    if (tab !== 'files' || !selectedRepo || !selectedUrl || !isActive || !localRef) return;
    const seq = selectionSeqRef.current;
    let cancelled = false;
    const isCurrent = () => !cancelled && seq === selectionSeqRef.current;
    const loadLog = async (skip: number) => {
      try {
        const res = await rngitApi.localLog(selectedRepo.id, localRef, skip, 50);
        if (!isCurrent()) return;
        if (res.ok) {
          setCommits((prev) =>
            skip === 0 ? (res.commits ?? []) : [...prev, ...(res.commits ?? [])],
          );
          setCommitsMore(Boolean(res.has_more));
        } else {
          const code = res.error ?? 'log_failed';
          logRngitApiFailure('local log', code);
          setError(code);
          setCommits([]);
          setCommitsMore(false);
        }
      } catch (e) {
        // catch-no-log-ok failApi logs via console.debug
        if (isCurrent()) failApi(e, 'log_failed');
      }
    };
    void loadLog(0);
    void (async () => {
      try {
        const res = await rngitApi.localTree(selectedRepo.id, localRef, '');
        if (!isCurrent()) return;
        if (res.ok) {
          setTreeEntries(res.entries ?? []);
          setTreePath('');
          setFileView(null);
        } else {
          const code = res.error ?? 'tree_failed';
          logRngitApiFailure('local tree', code);
          setError(code);
        }
      } catch (e) {
        // catch-no-log-ok failApi logs via console.debug
        if (isCurrent()) failApi(e, 'tree_failed');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [tab, selectedRepo, selectedUrl, localRef, selectedRef, isActive, setError, failApi]);

  useEffect(() => {
    if (tab !== 'releases' || !selectedUrl || !isActive) return;
    const seq = selectionSeqRef.current;
    let cancelled = false;
    void (async () => {
      try {
        const res = await rngitApi.releases(selectedUrl);
        if (cancelled || seq !== selectionSeqRef.current) return;
        if (res.ok) {
          setReleases(res.releases ?? []);
          setLatestRelease(res.latest ?? null);
        } else setError(res.error ?? 'releases_failed');
      } catch (e) {
        // catch-no-log-ok failApi logs via console.debug
        if (!cancelled && seq === selectionSeqRef.current) failApi(e, 'releases_failed');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [tab, selectedUrl, isActive, setError, failApi]);

  const loadWork = useCallback(
    async (url: string) => {
      const seq = selectionSeqRef.current;
      try {
        const res = await rngitApi.workList(url, 'all');
        if (seq !== selectionSeqRef.current) return;
        if (!res.ok) {
          setError(res.error ?? 'work_list_failed');
          return;
        }
        setWorkActive(res.active ?? []);
        setWorkCompleted(res.completed ?? []);
        setWorkProposed(res.proposed ?? []);
      } catch (e) {
        // catch-no-log-ok failApi logs via console.debug
        if (seq === selectionSeqRef.current) failApi(e, 'work_list_failed');
      }
    },
    [setError, failApi],
  );

  useEffect(() => {
    if (tab !== 'work' || !selectedUrl || !isActive) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- load work list when tab/url changes
    void loadWork(selectedUrl);
  }, [tab, selectedUrl, isActive, loadWork]);

  useEffect(() => {
    if (tab !== 'admin' || !selectedUrl || !isActive) return;
    const seq = selectionSeqRef.current;
    const request = ++permsRequestRef.current;
    let cancelled = false;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- invalidate permission draft before loading the new selection
    setPermsLoaded(false);
    setPermsText('');
    setPermsParsed([]);
    setPermsError(null);
    void (async () => {
      try {
        const res = await rngitApi.perms(selectedUrl, permsGroup);
        if (cancelled || seq !== selectionSeqRef.current || request !== permsRequestRef.current) {
          return;
        }
        if (res.ok) {
          setPermsText(canonicalizeRngitRules(res.content ?? '', { allowCreate: permsGroup }));
          setPermsParsed(res.parsed ?? []);
          setPermsLoaded(true);
          setPermsError(null);
        } else {
          const code = res.error ?? 'perms_failed';
          if (
            code.startsWith('node_not allowed') ||
            code === 'not_allowed' ||
            code === 'Not allowed'
          ) {
            setPermsError('perms_admin_only');
          } else if (code.startsWith('node_not found')) {
            setPermsError('perms_group_not_found');
          } else {
            setPermsError(code);
          }
        }
      } catch (e) {
        // catch-no-log-ok failApi logs via console.debug
        if (!cancelled && seq === selectionSeqRef.current && request === permsRequestRef.current) {
          console.debug(`[RngitPanel] perms_failed: ${e instanceof Error ? e.message : String(e)}`);
          setPermsError(e instanceof Error && e.message ? e.message : 'perms_failed');
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [tab, selectedUrl, isActive, permsGroup]);

  const copy = (text: string) => {
    void writeClipboardText(text).catch(() => undefined);
  };

  const handleClone = async (url: string) => {
    const selectionSeq = selectionSeqRef.current;
    const identity = status?.identity_hash ?? null;
    setError(null);
    try {
      const picked = await window.electronAPI.reticulum.rngit.chooseCloneParent();
      if (picked.canceled || !picked.path) return;
      const job = await startClone(url, picked.path);
      if (!job) {
        setError(t('rngit.cloneFailed'));
        return;
      }
      pendingCloneRef.current = {
        jobId: job.id,
        identity,
        selectionSeq,
        refreshRequested: false,
      };
      await refreshAll();
    } catch (e) {
      // catch-no-log-ok failApi logs via console.debug
      failApi(e, 'clone_failed');
    }
  };

  useEffect(() => {
    const pending = pendingCloneRef.current;
    if (!pending) return;
    if (
      pending.identity !== (status?.identity_hash ?? null) ||
      pending.selectionSeq !== selectionSeqRef.current
    ) {
      pendingCloneRef.current = null;
      return;
    }
    const job = jobs.find((candidate) => candidate.id === pending.jobId);
    if (!job) return;
    if (job.state === 'failed' || job.state === 'cancelled') {
      pendingCloneRef.current = null;
      return;
    }
    if (job.state !== 'succeeded') return;
    const repoId = typeof job.result?.local_repo_id === 'string' ? job.result.local_repo_id : null;
    if (!repoId) {
      pendingCloneRef.current = null;
      return;
    }
    if (!localRepos.some((repo) => repo.id === repoId)) {
      if (!pending.refreshRequested) {
        pending.refreshRequested = true;
        void refreshRepos();
      }
      return;
    }
    if (selectLocalRepo(repoId)) pendingCloneRef.current = null;
  }, [jobs, localRepos, status?.identity_hash, refreshRepos, selectLocalRepo]);

  const handleDiscover = async () => {
    setError(null);
    if (status?.discovering) await stopDiscover();
    else await startDiscover(30);
  };

  const handleDownload = async (url: string, tag: string, artifact: string) => {
    try {
      const picked = await window.electronAPI.reticulum.rngit.chooseDownloadDir();
      if (picked.canceled || !picked.path) return;
      setDownloadPrompt({ url, tag, artifact, destDir: picked.path });
    } catch (e) {
      // catch-no-log-ok failApi logs via console.debug
      failApi(e, 'download_failed');
    }
  };

  const openCommit = async (sha: string) => {
    if (!selectedRepo) return;
    const seq = selectionSeqRef.current;
    const request = ++commitRequestRef.current;
    const repoId = selectedRepo.id;
    try {
      const res = await rngitApi.localCommit(repoId, sha);
      if (seq !== selectionSeqRef.current || request !== commitRequestRef.current) return;
      if (res.ok && res.commit) setCommitDetail(res.commit);
      else setError(res.error ?? 'commit_failed');
    } catch (e) {
      // catch-no-log-ok failApi logs via console.debug
      if (seq === selectionSeqRef.current && request === commitRequestRef.current) {
        failApi(e, 'commit_failed');
      }
    }
  };

  const openTree = async (path: string) => {
    if (!selectedRepo || !localRef) return;
    const seq = selectionSeqRef.current;
    const request = ++treeRequestRef.current;
    const repoId = selectedRepo.id;
    const refName = localRef;
    setTreePath(path);
    setFileView(null);
    try {
      const res = await rngitApi.localTree(repoId, refName, path);
      if (
        seq !== selectionSeqRef.current ||
        request !== treeRequestRef.current ||
        localRefRef.current !== refName
      ) {
        return;
      }
      if (res.ok) setTreeEntries(res.entries ?? []);
      else {
        const code = res.error ?? 'tree_failed';
        logRngitApiFailure('tree', code);
        setError(code);
      }
    } catch (e) {
      // catch-no-log-ok failApi logs via console.debug
      if (
        seq === selectionSeqRef.current &&
        request === treeRequestRef.current &&
        localRefRef.current === refName
      ) {
        failApi(e, 'tree_failed');
      }
    }
  };

  const openFile = async (path: string) => {
    if (!selectedRepo || !localRef) return;
    const seq = selectionSeqRef.current;
    const request = ++fileRequestRef.current;
    const repoId = selectedRepo.id;
    const refName = localRef;
    try {
      const res = await rngitApi.localFile(repoId, refName, path);
      if (
        seq !== selectionSeqRef.current ||
        request !== fileRequestRef.current ||
        localRefRef.current !== refName
      ) {
        return;
      }
      if (res.ok)
        setFileView({
          path,
          text: res.text,
          kind: res.kind,
          size: res.size,
          truncated: res.truncated,
        });
      else {
        const code = res.error ?? 'file_failed';
        logRngitApiFailure('file', code);
        setError(code);
      }
    } catch (e) {
      // catch-no-log-ok failApi logs via console.debug
      if (
        seq === selectionSeqRef.current &&
        request === fileRequestRef.current &&
        localRefRef.current === refName
      ) {
        failApi(e, 'file_failed');
      }
    }
  };

  const openRelease = async (tag: string) => {
    if (!selectedUrl) return;
    const url = selectedUrl;
    const seq = selectionSeqRef.current;
    const request = ++releaseRequestRef.current;
    try {
      const res = await rngitApi.releaseDetail(url, tag);
      if (seq !== selectionSeqRef.current || request !== releaseRequestRef.current) return;
      if (res.ok && res.release) {
        setReleaseDetail(res.release);
        setReleaseDetailUrl(url);
      } else setError(res.error ?? 'release_failed');
    } catch (e) {
      // catch-no-log-ok failApi logs via console.debug
      if (seq === selectionSeqRef.current && request === releaseRequestRef.current) {
        failApi(e, 'release_failed');
      }
    }
  };

  const openWork = async (doc: RngitWorkSummary, scope: string) => {
    if (!selectedUrl) return;
    const url = selectedUrl;
    const seq = selectionSeqRef.current;
    const request = ++workRequestRef.current;
    const docId = doc.id;
    try {
      const res = await rngitApi.workView(url, docId, scope);
      if (seq !== selectionSeqRef.current || request !== workRequestRef.current) return;
      if (res.ok && res.doc) {
        setWorkDoc(res.doc);
        setWorkDocUrl(url);
      } else setError(res.error ?? 'work_view_failed');
    } catch (e) {
      // catch-no-log-ok failApi logs via console.debug
      if (seq === selectionSeqRef.current && request === workRequestRef.current) {
        failApi(e, 'work_view_failed');
      }
    }
  };

  const submitWork = async (kind: 'new' | 'propose') => {
    if (!selectedUrl) return;
    const url = selectedUrl;
    const seq = selectionSeqRef.current;
    try {
      const res = await rngitApi.workCreate(url, kind, workTitle, workText);
      if (seq !== selectionSeqRef.current) return;
      if (!res.ok) setError(res.error ?? 'work_create_failed');
      else {
        setWorkTitle('');
        setWorkText('');
        await loadWork(url);
      }
    } catch (e) {
      // catch-no-log-ok failApi logs via console.debug
      if (seq === selectionSeqRef.current) failApi(e, 'work_create_failed');
    }
  };

  const submitComment = async () => {
    if (!selectedUrl || !workDoc || workDocUrl !== selectedUrl) return;
    const url = selectedUrl;
    const seq = selectionSeqRef.current;
    const doc = workDoc;
    try {
      const res = await rngitApi.workComment(url, doc.id, doc.scope, workComment);
      if (seq !== selectionSeqRef.current) return;
      if (!res.ok) setError(res.error ?? 'work_comment_failed');
      else {
        setWorkComment('');
        await openWork({ id: doc.id, title: doc.title }, doc.scope);
      }
    } catch (e) {
      // catch-no-log-ok failApi logs via console.debug
      if (seq === selectionSeqRef.current) failApi(e, 'work_comment_failed');
    }
  };

  const workMove = async (complete: boolean) => {
    if (!selectedUrl || !workDoc || workDocUrl !== selectedUrl) return;
    const url = selectedUrl;
    const seq = selectionSeqRef.current;
    const doc = workDoc;
    try {
      const res = await rngitApi.workMove(url, doc.id, complete);
      if (seq !== selectionSeqRef.current) return;
      if (!res.ok) setError(res.error ?? 'work_move_failed');
      else {
        setWorkDoc(null);
        setWorkDocUrl(null);
        await loadWork(url);
      }
    } catch (e) {
      // catch-no-log-ok failApi logs via console.debug
      if (seq === selectionSeqRef.current) failApi(e, 'work_move_failed');
    }
  };

  const workDelete = async () => {
    if (!selectedUrl || !workDoc || workDocUrl !== selectedUrl) return;
    if (!window.confirm(t('rngit.workDeleteConfirm'))) return;
    const url = selectedUrl;
    const seq = selectionSeqRef.current;
    const doc = workDoc;
    try {
      const res = await rngitApi.workDelete(url, doc.id, doc.scope);
      if (seq !== selectionSeqRef.current) return;
      if (!res.ok) setError(res.error ?? 'work_delete_failed');
      else {
        setWorkDoc(null);
        setWorkDocUrl(null);
        await loadWork(url);
      }
    } catch (e) {
      // catch-no-log-ok failApi logs via console.debug
      if (seq === selectionSeqRef.current) failApi(e, 'work_delete_failed');
    }
  };

  const repoMutation = async (operation: string, extra: Record<string, string> = {}) => {
    if (!selectedUrl) return;
    const url = selectedUrl;
    const seq = selectionSeqRef.current;
    try {
      const res = await rngitApi.repoMutation(operation, { url, ...extra });
      if (seq !== selectionSeqRef.current) return;
      if (!res.ok) setError(res.error ?? 'repo_mutation_failed');
      else await loadRefs(url, selectedRef);
    } catch (e) {
      // catch-no-log-ok failApi logs via console.debug
      if (seq === selectionSeqRef.current) failApi(e, 'repo_mutation_failed');
    }
  };

  const savePerms = async () => {
    if (!selectedUrl || !permsLoaded) return;
    const seq = selectionSeqRef.current;
    try {
      const res = await rngitApi.perms(selectedUrl, permsGroup, permsText);
      if (seq !== selectionSeqRef.current) return;
      if (!res.ok) setError(res.error ?? 'perms_set_failed');
      else setError(null);
    } catch (e) {
      // catch-no-log-ok failApi logs via console.debug
      if (seq === selectionSeqRef.current) failApi(e, 'perms_set_failed');
    }
  };

  const chooseRef = (name: string) => {
    if (name === selectedRef) return;
    selectionSeqRef.current += 1;
    setSelectedRef(name);
    setCommitDetail(null);
    setFileView(null);
    setTreePath('');
    setError(null);
  };

  const clientJobs = jobs.filter((j) => RNGIT_CLIENT_JOB_KINDS.has(j.kind));
  const activeJobs = clientJobs.filter((j) => j.state === 'running' || j.state === 'queued');
  const latestJob = clientJobs[0] ?? null;
  const recentFailed = latestJob?.state === 'failed' ? latestJob : null;
  const ownNodeDisplayName = status?.host?.display_name?.trim() || t('rngit.unnamedNode');
  const completedDownload =
    jobs.find(
      (j) =>
        j.kind === 'release_download' &&
        j.state === 'succeeded' &&
        j.result?.url === selectedUrl &&
        typeof j.result?.signer === 'string',
    ) ?? null;
  const downloadResult = completedDownload?.result ?? null;
  const downloadArtifact =
    typeof downloadResult?.artifact === 'string' ? downloadResult.artifact : '';
  const downloadTag = typeof downloadResult?.tag === 'string' ? downloadResult.tag : '';
  const downloadSigner = typeof downloadResult?.signer === 'string' ? downloadResult.signer : '';
  const downloadPath = typeof downloadResult?.path === 'string' ? downloadResult.path : '';
  const repoReady = Boolean(selectedRepo && selectedRepoId);
  const jobStatusContent =
    activeJobs.length > 0 || recentFailed ? (
      <>
        {activeJobs.map((job: RngitJob) => (
          <div key={job.id} className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-ink-200">{job.kind}</span>
            <span className="text-muted">{job.phase}</span>
            <span className="text-muted min-w-0 flex-1 truncate">{job.label}</span>
            <button
              type="button"
              className={BTN}
              onClick={() => {
                void rngitApi
                  .cancelJob(job.id)
                  .then((res) => {
                    if (!res.ok) setError(res.error ?? 'cancel_job_failed');
                  })
                  .catch((e: unknown) => {
                    failApi(e, 'cancel_job_failed');
                  });
              }}
            >
              {t('rngit.cancelJob')}
            </button>
          </div>
        ))}
        {recentFailed ? (
          <p className="text-xs text-red-300">
            {t('rngit.jobFailed', {
              error:
                humanizeRngitError(recentFailed.error, t) ??
                recentFailed.error ??
                recentFailed.kind,
            })}
          </p>
        ) : null}
      </>
    ) : null;

  return (
    <div
      className="flex h-full min-h-0 flex-col gap-3 overflow-y-auto p-3"
      data-testid="rngit-panel"
      data-panel-anchor="Rngit"
    >
      <div className={`${PANEL} flex flex-wrap items-center gap-2`}>
        <div className="min-w-0 flex-1">
          <p className="text-ink-100 text-sm font-semibold">{t('rngit.title')}</p>
          <p className="text-muted text-xs">
            {status?.live ? t('rngit.liveReady') : t('rngit.notLive')}
            {status?.identity_hash
              ? ` · ${t('rngit.identityHash', { hash: status.identity_hash })}`
              : ''}
          </p>
        </div>
        {status?.identity_hash ? (
          <button
            type="button"
            className={BTN}
            aria-label={t('rngit.copyIdentityAria')}
            onClick={() => {
              copy(status.identity_hash ?? '');
            }}
          >
            <Copy size={14} aria-hidden />
          </button>
        ) : null}
        <button
          type="button"
          className={BTN}
          aria-label={t('rngit.refresh')}
          onClick={() => void refreshAll()}
        >
          <RefreshCw size={14} aria-hidden />
        </button>
        <button
          type="button"
          className={status?.discovering ? BTN : BTN_PRIMARY}
          disabled={!status?.live}
          onClick={() => void handleDiscover()}
        >
          {status?.discovering ? t('rngit.stopDiscover') : t('rngit.discover')}
        </button>
        <DocsSiteLink href={RETICULUM_RNGIT_REPOS_DOCS_URL} />
      </div>

      {lastError ? (
        <p role="alert" className="text-xs text-red-300">
          {humanizeRngitError(lastError, t)}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-red-300">
          {humanizeRngitError(error, t)}
        </p>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <input
          className={`${INPUT_BOX_CLASS} min-w-64 flex-1`}
          aria-label={t('rngit.urlAria')}
          placeholder={t('rngit.urlPlaceholder')}
          value={urlInput}
          onChange={(e) => {
            setUrlInput(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && urlInput.trim()) {
              openUrl(urlInput);
              if (selectedRepoId) setSelectedRepoId(null);
            }
          }}
        />
        <button
          type="button"
          className={BTN_PRIMARY}
          disabled={!urlInput.trim() || !status?.live}
          onClick={() => {
            openUrl(urlInput);
          }}
        >
          {t('rngit.open')}
        </button>
      </div>
      <p className="text-muted text-xs">{t('rngit.urlHint')}</p>

      <div
        className={`grid min-h-0 flex-1 grid-cols-1 gap-3 ${
          sidebarCollapsed ? '' : 'lg:grid-cols-[320px_minmax(0,1fr)]'
        }`}
      >
        {!sidebarCollapsed ? (
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-muted text-xs font-semibold">{t('tabs.rngit')}</span>
              <button
                type="button"
                className={BTN}
                aria-label={t('rngit.collapseSidebar')}
                title={t('rngit.collapseSidebar')}
                onClick={() => {
                  setSidebarCollapsed(true);
                  persistStoredFlag(RNGIT_SIDEBAR_COLLAPSED_KEY, true);
                }}
              >
                <PanelLeftClose size={14} aria-hidden />
              </button>
            </div>
            <div className={PANEL}>
              <p className="text-ink-200 mb-2 text-xs font-semibold">{t('rngit.localCopies')}</p>
              {localRepos.length === 0 ? (
                <p className="text-muted text-xs">{t('rngit.noLocalCopies')}</p>
              ) : (
                <ul className="space-y-1">
                  {localRepos.map((repo) => (
                    <li key={repo.id}>
                      <button
                        type="button"
                        className="hover:bg-ink-700 w-full rounded px-2 py-1 text-left text-xs"
                        aria-label={t('rngit.openLocalRepoAria', {
                          label: repo.label ?? repo.url,
                        })}
                        title={repo.url}
                        onClick={() => {
                          selectLocalRepo(repo.id);
                        }}
                      >
                        <span className="text-ink-100 block truncate">
                          {repo.label ?? rngitRepoPublicLabel(repo.url)}
                        </span>
                        <span className="text-muted block truncate">{repo.url}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className={PANEL}>
              <p className="text-ink-200 mb-2 text-xs font-semibold">{t('rngit.recent')}</p>
              {recentRepos.length === 0 ? (
                <p className="text-muted text-xs">{t('rngit.noRecent')}</p>
              ) : (
                <ul className="space-y-1">
                  {recentRepos.slice(0, 10).map((r) => {
                    const parsed = analyzeRngitAddress(r.url);
                    const node =
                      parsed.kind === 'repo' && parsed.hash
                        ? nodes.find((n) => n.destination_hash === parsed.hash)
                        : undefined;
                    const nodeName =
                      node?.display_name?.trim() ||
                      (parsed.kind === 'repo' && parsed.hash === ownDestination
                        ? status?.host?.display_name?.trim()
                        : '') ||
                      '';
                    return (
                      <li key={r.url}>
                        <button
                          type="button"
                          className="hover:bg-ink-700 w-full rounded px-2 py-1 text-left text-xs"
                          aria-label={t('rngit.openRecentAria', { url: r.url })}
                          title={r.url}
                          onClick={() => {
                            openUrl(r.url);
                          }}
                        >
                          <span className="text-ink-100 block truncate">
                            {rngitRepoPublicLabel(r.url)}
                          </span>
                          {nodeName ? (
                            <span className="text-muted block truncate">{nodeName}</span>
                          ) : null}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            <div className={PANEL}>
              <p className="text-ink-200 mb-1 text-xs font-semibold">{t('rngit.nodes')}</p>
              <p className="text-muted mb-2 text-xs">{t('rngit.nodesHint')}</p>
              {ownDestination ? (
                <div className="border-ink-700 mb-3 space-y-2 border-b pb-3">
                  <p className="text-muted text-xs">{t('rngit.ownNode')}</p>
                  <span
                    className="text-ink-100 block truncate text-xs font-semibold"
                    title={`rns://${ownDestination}`}
                  >
                    {ownNodeDisplayName}
                  </span>
                  {ownRepos.length === 0 ? (
                    <p className="text-muted text-xs">{t('rngit.ownNodeNoRepos')}</p>
                  ) : (
                    <div className="space-y-1">
                      <p className="text-muted text-xs">{t('rngit.ownNodeRepos')}</p>
                      <ul className="space-y-1">
                        {ownRepos.map((repo) => {
                          const shortName = repo.name.replace(/\.git$/i, '');
                          const fullUrl = `rns://${ownDestination}/${repo.group}/${shortName}`;
                          return (
                            <li key={`${repo.group}/${repo.name}`} className="space-y-1">
                              <button
                                type="button"
                                className="hover:bg-ink-700 text-ink-100 w-full rounded px-2 py-1 text-left font-mono text-xs break-all"
                                aria-label={t('rngit.openOwnRepoAria', {
                                  repo: `${repo.group}/${shortName}`,
                                })}
                                title={fullUrl}
                                onClick={() => {
                                  setUrlInput(fullUrl);
                                  openUrl(fullUrl);
                                }}
                              >
                                {fullUrl}
                              </button>
                              <button
                                type="button"
                                className={BTN}
                                aria-label={t('rngit.copyRepoUrlAria', {
                                  repo: `${repo.group}/${shortName}`,
                                })}
                                onClick={() => {
                                  copy(fullUrl);
                                }}
                              >
                                <Copy size={12} aria-hidden /> {t('rngit.copyRepoUrl')}
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  )}
                </div>
              ) : null}
              {(() => {
                const displayNodes = ownDestination
                  ? nodes.filter((n) => n.destination_hash !== ownDestination)
                  : nodes;
                if (displayNodes.length === 0) {
                  return <p className="text-muted text-xs">{t('rngit.noNodesHint')}</p>;
                }
                return (
                  <ul className="space-y-2">
                    {displayNodes.map((n) => (
                      <li
                        key={n.destination_hash}
                        className="border-ink-700 space-y-1 border-b pb-2 text-xs last:border-b-0"
                      >
                        <span
                          className="text-ink-100 block truncate font-medium"
                          title={`rns://${n.destination_hash}`}
                        >
                          {n.display_name || t('rngit.unnamedNode')}
                        </span>
                        <div className="flex flex-wrap gap-1">
                          <button
                            type="button"
                            className={BTN}
                            onClick={() =>
                              void (n.saved
                                ? deleteNode(n.destination_hash)
                                : saveNode(n.destination_hash, n.display_name ?? undefined))
                            }
                          >
                            {n.saved ? t('rngit.forget') : t('rngit.save')}
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                );
              })()}
            </div>
          </div>
        ) : null}

        <div className="flex min-h-0 min-w-0 flex-col gap-3">
          {!selectedUrl ? (
            <>
              <div className={PANEL}>
                <div className="flex items-center gap-2">
                  {sidebarCollapsed ? (
                    <button
                      type="button"
                      className={BTN}
                      aria-label={t('rngit.expandSidebar')}
                      title={t('rngit.expandSidebar')}
                      onClick={() => {
                        setSidebarCollapsed(false);
                        persistStoredFlag(RNGIT_SIDEBAR_COLLAPSED_KEY, false);
                      }}
                    >
                      <PanelLeftOpen size={14} aria-hidden />
                    </button>
                  ) : null}
                  <p className="text-ink-200 text-sm font-medium">{t('rngit.emptyTitle')}</p>
                </div>
                <p className="text-muted mt-1 text-xs">{t('rngit.emptyHint')}</p>
              </div>
              {jobStatusContent ? (
                <div className={`${PANEL} space-y-1`} data-testid="rngit-job-status">
                  {jobStatusContent}
                </div>
              ) : null}
            </>
          ) : (
            <>
              <div className={PANEL}>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex min-w-0 flex-1 items-start gap-2">
                    {sidebarCollapsed ? (
                      <button
                        type="button"
                        className={BTN}
                        aria-label={t('rngit.expandSidebar')}
                        title={t('rngit.expandSidebar')}
                        onClick={() => {
                          setSidebarCollapsed(false);
                          persistStoredFlag(RNGIT_SIDEBAR_COLLAPSED_KEY, false);
                        }}
                      >
                        <PanelLeftOpen size={14} aria-hidden />
                      </button>
                    ) : null}
                    <div className="min-w-0">
                      <p className="text-ink-100 truncate text-sm font-semibold">{selectedUrl}</p>
                      <p className="text-muted text-xs">
                        {selectedRepo?.path
                          ? t('rngit.localPath', { path: selectedRepo.path })
                          : t('rngit.remoteRepo')}
                      </p>
                      {head ? (
                        <p className="text-muted font-mono text-xs">{t('rngit.head', { head })}</p>
                      ) : null}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1">
                    {!repoTasksCollapsed ? (
                      <>
                        <button
                          type="button"
                          className={BTN}
                          onClick={() => {
                            copy(selectedUrl);
                          }}
                        >
                          {t('rngit.copyUrl')}
                        </button>
                        <button
                          type="button"
                          className={BTN}
                          onClick={() => {
                            copy(`git clone ${selectedUrl}`);
                          }}
                        >
                          {t('rngit.copyGitClone')}
                        </button>
                        <button
                          type="button"
                          className={BTN}
                          disabled={busy || !status?.live}
                          onClick={() => void loadRefs(selectedUrl, selectedRef)}
                        >
                          {t('rngit.refreshRefs')}
                        </button>
                        <button
                          type="button"
                          className={BTN_PRIMARY}
                          disabled={!status?.live}
                          onClick={() => void handleClone(selectedUrl)}
                        >
                          {t('rngit.cloneLocal')}
                        </button>
                        {selectedRepo ? (
                          <>
                            <button
                              type="button"
                              className={BTN}
                              disabled={!status?.live}
                              onClick={() => void updateRepo(selectedRepo.id)}
                            >
                              {t('rngit.update')}
                            </button>
                            <button
                              type="button"
                              className={BTN}
                              aria-label={t('rngit.revealFolder')}
                              onClick={() => {
                                if (selectedRepo.path) {
                                  void window.electronAPI.reticulum.rngit
                                    .revealPath(selectedRepo.path)
                                    .catch((e: unknown) => {
                                      failApi(e, 'reveal_failed');
                                    });
                                }
                              }}
                            >
                              <FolderOpen size={14} aria-hidden />
                            </button>
                          </>
                        ) : null}
                      </>
                    ) : null}
                    <button
                      type="button"
                      className={BTN}
                      aria-label={t(
                        repoTasksCollapsed ? 'rngit.expandRepoTasks' : 'rngit.collapseRepoTasks',
                      )}
                      title={t(
                        repoTasksCollapsed ? 'rngit.expandRepoTasks' : 'rngit.collapseRepoTasks',
                      )}
                      onClick={() => {
                        setRepoTasksCollapsed((prev) => {
                          const next = !prev;
                          persistStoredFlag(RNGIT_REPO_TASKS_COLLAPSED_KEY, next);
                          return next;
                        });
                      }}
                    >
                      {repoTasksCollapsed ? (
                        <PanelTopOpen size={14} aria-hidden />
                      ) : (
                        <PanelTopClose size={14} aria-hidden />
                      )}
                    </button>
                  </div>
                </div>

                {jobStatusContent ? (
                  <div
                    className="border-ink-700 mt-2 space-y-1 border-t pt-2"
                    data-testid="rngit-job-status"
                  >
                    {jobStatusContent}
                  </div>
                ) : null}

                {!repoTasksCollapsed && (refs.length > 0 || head) ? (
                  <div className="mt-2 flex flex-wrap gap-1">
                    <button
                      type="button"
                      className={`${BTN} ${selectedRef === RNGIT_HEAD_REF ? 'bg-ink-700' : ''}`}
                      aria-pressed={selectedRef === RNGIT_HEAD_REF}
                      onClick={() => {
                        chooseRef(RNGIT_HEAD_REF);
                      }}
                    >
                      {t('rngit.defaultRef')}
                    </button>
                    {refs.slice(0, 40).map((r) => (
                      <button
                        key={r.name}
                        type="button"
                        className={`${BTN} ${selectedRef === r.name ? 'bg-ink-700' : ''}`}
                        aria-pressed={selectedRef === r.name}
                        onClick={() => {
                          chooseRef(r.name);
                        }}
                      >
                        {r.name}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>

              <div className="flex gap-1">
                {(['files', 'releases', 'work', 'admin'] as RepoTab[]).map((id) => (
                  <button
                    key={id}
                    type="button"
                    className={tab === id ? BTN_PRIMARY : BTN}
                    aria-label={t(`rngit.tab.${id}`)}
                    onClick={() => {
                      setTab(id);
                      setError(null);
                    }}
                  >
                    {t(`rngit.tab.${id}`)}
                  </button>
                ))}
              </div>

              {tab === 'files' ? (
                <div className="flex min-h-0 flex-1 gap-3 overflow-hidden">
                  {historyOpen ? (
                    <section
                      className={`${PANEL} flex min-h-0 w-72 shrink-0 flex-col overflow-hidden`}
                    >
                      <div className="mb-2 flex shrink-0 items-center justify-between gap-2">
                        <p className="text-ink-200 text-xs font-semibold">{t('rngit.history')}</p>
                        <button
                          type="button"
                          className={BTN}
                          aria-label={t('rngit.collapseHistory')}
                          title={t('rngit.collapseHistory')}
                          onClick={() => {
                            setHistoryOpen(false);
                            persistStoredFlag(RNGIT_HISTORY_OPEN_KEY, false);
                          }}
                        >
                          <PanelLeftClose size={14} aria-hidden />
                        </button>
                      </div>
                      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto pr-1">
                        {!repoReady ? (
                          <p className="text-muted text-xs">{t('rngit.cloneToBrowse')}</p>
                        ) : commits.length === 0 ? (
                          <p className="text-muted text-xs">{t('rngit.noCommits')}</p>
                        ) : (
                          <ul className="space-y-1">
                            {commits.map((c) => (
                              <li key={c.id}>
                                <button
                                  type="button"
                                  className="hover:bg-ink-700 w-full rounded px-2 py-1 text-left text-xs"
                                  aria-label={t('rngit.openCommitAria', { subject: c.subject })}
                                  onClick={() => void openCommit(c.id)}
                                >
                                  <span className="text-ink-100 block truncate">{c.subject}</span>
                                  <span className="text-muted block truncate font-mono">
                                    {c.short_id} {c.author} {fmtTime(c.time)}
                                  </span>
                                </button>
                              </li>
                            ))}
                          </ul>
                        )}
                        {commitsMore && repoReady ? (
                          <button
                            type="button"
                            className={BTN}
                            onClick={() => {
                              if (!selectedRepo || !localRef) return;
                              const seq = selectionSeqRef.current;
                              const request = ++logMoreRequestRef.current;
                              const repoId = selectedRepo.id;
                              const refName = localRef;
                              void rngitApi
                                .localLog(repoId, refName, commits.length, 50)
                                .then((res) => {
                                  if (
                                    seq !== selectionSeqRef.current ||
                                    request !== logMoreRequestRef.current ||
                                    localRefRef.current !== refName
                                  ) {
                                    return;
                                  }
                                  if (res.ok) {
                                    setCommits((prev) => [...prev, ...(res.commits ?? [])]);
                                    setCommitsMore(Boolean(res.has_more));
                                  } else {
                                    setError(res.error ?? 'log_failed');
                                  }
                                })
                                .catch((e: unknown) => {
                                  if (
                                    seq === selectionSeqRef.current &&
                                    request === logMoreRequestRef.current &&
                                    localRefRef.current === refName
                                  ) {
                                    failApi(e, 'log_failed');
                                  }
                                });
                            }}
                          >
                            {t('rngit.loadMore')}
                          </button>
                        ) : null}
                        {commitDetail ? (
                          <div className="border-ink-700 space-y-1 border-t pt-2 text-xs">
                            <p className="text-ink-100 font-mono">{commitDetail.id}</p>
                            <p className="text-ink-200">{commitDetail.subject}</p>
                            <p className="text-muted">
                              {commitDetail.author} &lt;{commitDetail.email}&gt; ·{' '}
                              {fmtTime(commitDetail.time)}
                            </p>
                            <pre className="text-ink-200 max-h-40 overflow-auto whitespace-pre-wrap">
                              {commitDetail.message}
                            </pre>
                            <ul className="space-y-1">
                              {commitDetail.changes.slice(0, 50).map((ch) => (
                                <li key={`${ch.kind}-${ch.path}`} className="font-mono">
                                  <span className="text-muted">{ch.kind} </span>
                                  {ch.path}
                                </li>
                              ))}
                            </ul>
                          </div>
                        ) : null}
                      </div>
                    </section>
                  ) : null}

                  {!filesColumnCollapsed ? (
                    <section
                      className={`${PANEL} flex min-h-0 w-72 shrink-0 flex-col overflow-hidden`}
                    >
                      <div className="mb-2 flex shrink-0 items-center justify-between gap-2">
                        <p className="text-ink-200 text-xs font-semibold">{t('rngit.files')}</p>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            className={`${BTN} ${historyOpen ? 'bg-ink-700' : ''}`}
                            aria-pressed={historyOpen}
                            onClick={() => {
                              const next = !historyOpen;
                              setHistoryOpen(next);
                              persistStoredFlag(RNGIT_HISTORY_OPEN_KEY, next);
                            }}
                          >
                            {t('rngit.history')}
                          </button>
                          <button
                            type="button"
                            className={BTN}
                            aria-label={t('rngit.collapseFiles')}
                            title={t('rngit.collapseFiles')}
                            onClick={() => {
                              setFilesColumnCollapsed(true);
                              persistStoredFlag(RNGIT_FILES_COLUMN_COLLAPSED_KEY, true);
                            }}
                          >
                            <PanelLeftClose size={14} aria-hidden />
                          </button>
                        </div>
                      </div>
                      {!repoReady ? (
                        <p className="text-muted text-xs">{t('rngit.cloneToBrowse')}</p>
                      ) : (
                        <>
                          <div className="mb-2 flex shrink-0 items-center gap-1 text-xs">
                            <button type="button" className={BTN} onClick={() => void openTree('')}>
                              /
                            </button>
                            <span className="text-muted truncate">/{treePath}</span>
                          </div>
                          <ul className="min-h-0 flex-1 space-y-1 overflow-y-auto text-xs">
                            {treeEntries.map((entry) => (
                              <li key={entry.name}>
                                <button
                                  type="button"
                                  className="hover:bg-ink-700 w-full rounded px-2 py-1 text-left"
                                  aria-label={t('rngit.openEntryAria', { name: entry.name })}
                                  onClick={() => {
                                    const next = treePath
                                      ? `${treePath}/${entry.name}`
                                      : entry.name;
                                    if (entry.kind === 'dir') void openTree(next);
                                    else void openFile(next);
                                  }}
                                >
                                  <span className="font-mono">{entry.name}</span>
                                  <span className="text-muted"> {entry.kind}</span>
                                  {entry.size != null ? (
                                    <span className="text-muted"> {entry.size} B</span>
                                  ) : null}
                                </button>
                              </li>
                            ))}
                          </ul>
                        </>
                      )}
                    </section>
                  ) : null}

                  <section
                    className={`${PANEL} flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden`}
                  >
                    <div className="mb-2 flex shrink-0 items-center gap-2">
                      {filesColumnCollapsed ? (
                        <button
                          type="button"
                          className={BTN}
                          aria-label={t('rngit.expandFiles')}
                          title={t('rngit.expandFiles')}
                          onClick={() => {
                            setFilesColumnCollapsed(false);
                            persistStoredFlag(RNGIT_FILES_COLUMN_COLLAPSED_KEY, false);
                          }}
                        >
                          <PanelLeftOpen size={14} aria-hidden />
                        </button>
                      ) : null}
                      {filesColumnCollapsed && !historyOpen ? (
                        <button
                          type="button"
                          className={BTN}
                          aria-pressed={false}
                          onClick={() => {
                            setHistoryOpen(true);
                            persistStoredFlag(RNGIT_HISTORY_OPEN_KEY, true);
                          }}
                        >
                          {t('rngit.history')}
                        </button>
                      ) : null}
                      <p className="text-ink-200 min-w-0 flex-1 truncate text-xs font-semibold">
                        {fileView ? fileView.path : t('rngit.fileContents')}
                      </p>
                    </div>
                    {!repoReady ? (
                      <p className="text-muted text-xs">{t('rngit.cloneToBrowse')}</p>
                    ) : fileView ? (
                      fileView.text != null ? (
                        <div className="flex min-h-0 flex-1 flex-col">
                          <RngitCodePreview
                            path={fileView.path}
                            text={fileView.text}
                            truncated={fileView.truncated}
                          />
                        </div>
                      ) : (
                        <p className="text-muted text-xs">
                          {t('rngit.binaryFile', { size: fileView.size ?? 0 })}
                        </p>
                      )
                    ) : (
                      <p className="text-muted text-xs">{t('rngit.selectFile')}</p>
                    )}
                  </section>
                </div>
              ) : null}

              {tab === 'releases' ? (
                <div className="grid gap-3 lg:grid-cols-2">
                  <div className={PANEL}>
                    <p className="text-ink-200 mb-2 text-xs font-semibold">{t('rngit.releases')}</p>
                    {releases.length === 0 ? (
                      <p className="text-muted text-xs">{t('rngit.noReleases')}</p>
                    ) : (
                      <ul className="space-y-1">
                        {releases.map((r) => (
                          <li key={r.tag}>
                            <button
                              type="button"
                              className="hover:bg-ink-700 w-full rounded px-2 py-1 text-left text-xs"
                              aria-label={t('rngit.openReleaseAria', { tag: r.tag })}
                              onClick={() => void openRelease(r.tag)}
                            >
                              <span className="text-ink-100 font-mono">{r.tag}</span>
                              {latestRelease === r.tag ? (
                                <span className="text-bright-green"> ({t('rngit.latest')})</span>
                              ) : null}
                              <span className="text-muted block truncate">{r.preview}</span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                  <div className={`${PANEL} space-y-3`}>
                    {releaseDetail && releaseDetailUrl === selectedUrl ? (
                      <div className="space-y-2 text-xs">
                        <p className="text-ink-100 font-mono text-sm">{releaseDetail.tag}</p>
                        <p className="text-muted">
                          {releaseDetail.status} · {releaseDetail.created_by}
                        </p>
                        <pre className="text-ink-200 whitespace-pre-wrap">
                          {releaseDetail.notes}
                        </pre>
                        <p className="text-muted">{t('rngit.signatureNotice')}</p>
                        <ul className="space-y-1">
                          {(releaseDetail.artifacts ?? []).map((a) => (
                            <li key={a.name} className="flex items-center gap-2">
                              <span className="min-w-0 flex-1 truncate font-mono">{a.name}</span>
                              <span className="text-muted">{a.size} B</span>
                              <button
                                type="button"
                                className={BTN}
                                disabled={!status?.live}
                                onClick={() =>
                                  void handleDownload(selectedUrl, releaseDetail.tag, a.name)
                                }
                              >
                                {t('rngit.downloadVerify')}
                              </button>
                            </li>
                          ))}
                        </ul>
                      </div>
                    ) : (
                      <p className="text-muted text-xs">{t('rngit.selectRelease')}</p>
                    )}
                    {downloadResult ? (
                      <div className="border-ink-700 space-y-1 border-t pt-2 text-xs">
                        <p className="text-ink-200 font-semibold">
                          {t('rngit.downloadResultTitle')}
                        </p>
                        <p className="text-ink-100 font-mono break-all">
                          {downloadArtifact} {downloadTag}
                        </p>
                        <p className="text-muted break-all">
                          {t('rngit.downloadSigner', { signer: downloadSigner })}
                        </p>
                        <p className="text-bright-green">{t('rngit.downloadVerified')}</p>
                        <p className="text-muted break-all">
                          {t('rngit.downloadPath', { path: downloadPath })}
                        </p>
                      </div>
                    ) : null}
                  </div>
                </div>
              ) : null}

              {tab === 'work' ? (
                <div className="grid min-w-0 gap-3 lg:grid-cols-2">
                  <div className={`${PANEL} min-w-0`}>
                    <p className="text-ink-200 mb-2 text-xs font-semibold">{t('rngit.work')}</p>
                    {(
                      [
                        ['active', workActive],
                        ['completed', workCompleted],
                        ['proposed', workProposed],
                      ] as [string, RngitWorkSummary[]][]
                    ).map(([scope, rows]) => (
                      <div key={scope} className="mb-3">
                        <p className="text-muted mb-1 text-xs font-semibold">
                          {t(asAppTranslationKey(`rngit.scope.${scope}`))}
                        </p>
                        {rows.length === 0 ? (
                          <p className="text-muted text-xs">{t('rngit.noWorkDocs')}</p>
                        ) : (
                          <ul className="space-y-1">
                            {rows.map((doc) => (
                              <li key={`${scope}-${doc.id}`}>
                                <button
                                  type="button"
                                  className="hover:bg-ink-700 w-full rounded px-2 py-1 text-left text-xs"
                                  aria-label={t('rngit.openWorkAria', { title: doc.title })}
                                  onClick={() => void openWork(doc, scope)}
                                >
                                  <span className="text-ink-100">
                                    #{doc.id} {doc.title}
                                  </span>
                                  <span className="text-muted"> ({doc.comments ?? 0})</span>
                                </button>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    ))}
                    <div className="border-ink-700 mt-2 space-y-2 border-t pt-2">
                      <input
                        className={INPUT_CLASS}
                        aria-label={t('rngit.workTitleAria')}
                        placeholder={t('rngit.workTitlePlaceholder')}
                        value={workTitle}
                        onChange={(e) => {
                          setWorkTitle(e.target.value);
                        }}
                      />
                      <textarea
                        className={`${TEXTAREA_CLASS} min-h-24`}
                        aria-label={t('rngit.workTextAria')}
                        placeholder={t('rngit.workTextPlaceholder')}
                        value={workText}
                        onChange={(e) => {
                          setWorkText(e.target.value);
                        }}
                      />
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          className={BTN_PRIMARY}
                          disabled={!status?.live || !workTitle.trim()}
                          onClick={() => void submitWork('new')}
                        >
                          {t('rngit.workNew')}
                        </button>
                        <button
                          type="button"
                          className={BTN}
                          disabled={!status?.live || !workTitle.trim()}
                          onClick={() => void submitWork('propose')}
                        >
                          {t('rngit.workPropose')}
                        </button>
                      </div>
                    </div>
                  </div>
                  <div className={`${PANEL} min-w-0`}>
                    {workDoc && workDocUrl === selectedUrl ? (
                      <div className="space-y-2 text-xs">
                        <p className="text-ink-100 text-sm font-semibold">
                          #{workDoc.id} {workDoc.title}
                        </p>
                        <p className="text-muted">
                          {workDoc.author} · {workDoc.scope} ·{' '}
                          {workDoc.verified ? (
                            <span className="text-bright-green">{t('rngit.verified')}</span>
                          ) : (
                            <span className="text-orange-300">{t('rngit.unverified')}</span>
                          )}
                        </p>
                        <pre className="text-ink-200 max-h-64 overflow-auto whitespace-pre-wrap">
                          {workDoc.content}
                        </pre>
                        {workDoc.comments && workDoc.comments.length > 0 ? (
                          <pre className="text-muted max-h-32 overflow-auto whitespace-pre-wrap">
                            {workDoc.comments
                              .map((c) => (typeof c === 'string' ? c : JSON.stringify(c)))
                              .join('\n')}
                          </pre>
                        ) : null}
                        <textarea
                          className={`${TEXTAREA_CLASS} min-h-16`}
                          aria-label={t('rngit.workCommentAria')}
                          placeholder={t('rngit.workCommentPlaceholder')}
                          value={workComment}
                          onChange={(e) => {
                            setWorkComment(e.target.value);
                          }}
                        />
                        <div className="flex flex-wrap gap-1">
                          <button
                            type="button"
                            className={BTN}
                            disabled={!status?.live || !workComment.trim()}
                            onClick={() => void submitComment()}
                          >
                            {t('rngit.workComment')}
                          </button>
                          <button
                            type="button"
                            className={BTN}
                            disabled={!status?.live}
                            onClick={() => void workMove(true)}
                          >
                            {t('rngit.workComplete')}
                          </button>
                          <button
                            type="button"
                            className={BTN}
                            disabled={!status?.live}
                            onClick={() => void workMove(false)}
                          >
                            {t('rngit.workActivate')}
                          </button>
                          <button
                            type="button"
                            className={BTN}
                            disabled={!status?.live}
                            onClick={() => void workDelete()}
                          >
                            {t('rngit.workDelete')}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <p className="text-muted text-xs">{t('rngit.selectWorkDoc')}</p>
                    )}
                  </div>
                </div>
              ) : null}

              {tab === 'admin' ? (
                <div className="grid gap-3 lg:grid-cols-2">
                  <div className={`${PANEL} space-y-2`}>
                    <p className="text-ink-200 text-xs font-semibold">{t('rngit.repoAdmin')}</p>
                    <div className="flex flex-wrap gap-1">
                      <button
                        type="button"
                        className={BTN}
                        disabled={!status?.live}
                        onClick={() => void repoMutation('create')}
                      >
                        {t('rngit.createRepo')}
                      </button>
                      <button
                        type="button"
                        className={BTN}
                        disabled={!status?.live}
                        onClick={() => void repoMutation('sync')}
                      >
                        {t('rngit.syncRepo')}
                      </button>
                    </div>
                    <input
                      className={INPUT_BOX_CLASS}
                      aria-label={t('rngit.sourceUrlAria')}
                      placeholder={t('rngit.sourceUrlPlaceholder')}
                      value={adminSource}
                      onChange={(e) => {
                        setAdminSource(e.target.value);
                      }}
                    />
                    <div className="flex gap-2">
                      <button
                        type="button"
                        className={BTN}
                        disabled={!status?.live || !adminSource.trim()}
                        onClick={() => void repoMutation('fork', { source: adminSource })}
                      >
                        {t('rngit.fork')}
                      </button>
                      <button
                        type="button"
                        className={BTN}
                        disabled={!status?.live || !adminSource.trim()}
                        onClick={() => void repoMutation('mirror', { source: adminSource })}
                      >
                        {t('rngit.mirror')}
                      </button>
                    </div>
                    <input
                      className={INPUT_BOX_CLASS}
                      aria-label={t('rngit.refNameAria')}
                      placeholder={t('rngit.refNamePlaceholder')}
                      value={adminRef}
                      onChange={(e) => {
                        setAdminRef(e.target.value);
                      }}
                    />
                    <button
                      type="button"
                      className={BTN}
                      disabled={!status?.live || !adminRef.trim()}
                      onClick={() => {
                        if (window.confirm(t('rngit.deleteRefConfirm', { ref: adminRef.trim() }))) {
                          void repoMutation('delete-ref', { ref: adminRef.trim() });
                        }
                      }}
                    >
                      {t('rngit.deleteRef')}
                    </button>
                  </div>
                  <div className={`${PANEL} space-y-2`}>
                    <p className="text-ink-200 text-xs font-semibold">{t('rngit.permissions')}</p>
                    {permsError ? (
                      <p className="text-muted text-xs">{humanizeRngitError(permsError, t)}</p>
                    ) : null}
                    <div className="flex gap-1">
                      <button
                        type="button"
                        className={!permsGroup ? BTN_PRIMARY : BTN}
                        onClick={() => {
                          setPermsGroup(false);
                        }}
                      >
                        {t('rngit.repoPerms')}
                      </button>
                      <button
                        type="button"
                        className={permsGroup ? BTN_PRIMARY : BTN}
                        onClick={() => {
                          setPermsGroup(true);
                        }}
                      >
                        {t('rngit.groupPerms')}
                      </button>
                    </div>
                    <textarea
                      className={`${INPUT_BOX_CLASS} min-h-24 w-full font-mono`}
                      aria-label={t('rngit.permsTextAria')}
                      disabled={Boolean(permsError)}
                      value={permsText}
                      onChange={(e) => {
                        setPermsText(e.target.value);
                      }}
                    />
                    {permsParsed.length > 0 ? (
                      <ul className="text-muted space-y-0.5 text-xs">
                        {permsParsed.map((r, i) => (
                          <li key={i} className="font-mono">
                            {r.perms.join(',')}: {r.who}
                          </li>
                        ))}
                      </ul>
                    ) : null}
                    <button
                      type="button"
                      className={BTN}
                      disabled={!status?.live || !permsLoaded}
                      onClick={() => void savePerms()}
                    >
                      {t('rngit.savePerms')}
                    </button>
                  </div>
                </div>
              ) : null}
            </>
          )}
        </div>
      </div>
      {downloadPrompt ? (
        <PromptModal
          title={t('rngit.signerTitle')}
          label={t('rngit.signerLabel')}
          hint={t('rngit.signerPrompt')}
          confirmLabel={t('rngit.signerConfirm')}
          onCancel={() => {
            setDownloadPrompt(null);
          }}
          onSubmit={async (value) => {
            const target = downloadPrompt;
            setDownloadPrompt(null);
            await downloadRelease(
              target.url,
              target.tag,
              target.artifact,
              target.destDir,
              value.trim() || undefined,
            );
            return null;
          }}
        />
      ) : null}
    </div>
  );
}
