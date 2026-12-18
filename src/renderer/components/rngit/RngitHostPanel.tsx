import { Copy, FolderOpen, RefreshCw, Trash2 } from 'lucide-react-motion';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  rngitApi,
  type RngitHostRepo,
  type RngitHostServing,
  type RngitRulesParsed,
} from '@/renderer/lib/rngit/rngitApi';
import { humanizeRngitError } from '@/renderer/lib/rngit/rngitErrors';
import { useRngitUiError } from '@/renderer/lib/rngit/useRngitUiError';
import { writeClipboardText } from '@/renderer/lib/writeClipboardText';
import { useRngitStore } from '@/renderer/stores/rngitStore';
import { RETICULUM_RNGIT_HOSTING_DOCS_URL } from '@/shared/docsSite';

import { DocsSiteLink } from '../ui/DocsSiteLink';
import {
  CHECKBOX_CLASS,
  FIELD_LABEL_CLASS,
  INPUT_BOX_CLASS,
  INPUT_CLASS,
  SELECT_CLASS,
  TEXTAREA_CLASS,
} from '../ui/formClasses';

const BTN =
  'border-ink-600 text-ink-200 hover:bg-ink-700 rounded border px-2.5 py-1 text-xs disabled:opacity-50';
const BTN_PRIMARY =
  'bg-brand-green text-app-bg hover:brightness-110 rounded px-2.5 py-1 text-xs font-medium disabled:opacity-50';
const PANEL = 'border-ink-700 bg-ink-850 rounded-lg border p-3';

interface RulesTarget {
  group: string;
  name?: string;
}

/** rngit repository/group names allow only letters, digits, dot, dash and underscore. Spaces become hyphens. */
export function sanitizeRngitNameInput(raw: string): string {
  return raw
    .replace(/\s+/g, '-')
    .replace(/[^A-Za-z0-9._-]/g, '')
    .slice(0, 100);
}

interface ParsedRuleLine {
  perms: string[];
  who: string;
}

function parseRuleLine(line: string): ParsedRuleLine | null {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('#') || trimmed.includes(',')) return null;
  const idx = trimmed.indexOf(':');
  if (idx <= 0) return null;
  const perms = trimmed.slice(0, idx).trim().toLowerCase().split(/\s+/).filter(Boolean);
  const who = trimmed
    .slice(idx + 1)
    .trim()
    .toLowerCase();
  if (perms.length === 0 || !who) return null;
  return { perms, who };
}

function hasReadPermission(perms: string[]): boolean {
  return perms.some(
    (word) => word === 'r' || word === 'rw' || word === 'read' || word === 'readwrite',
  );
}

function ruleLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

/** Grant public read by adding r:all and removing a conflicting r:none at the same level. */
export function rewriteRulesPublicRead(text: string): string {
  const lines = ruleLines(text).filter((line) => {
    const parsed = parseRuleLine(line);
    if (!parsed) return true;
    return !(hasReadPermission(parsed.perms) && parsed.who === 'none');
  });
  const alreadyPublic = lines.some((line) => {
    const parsed = parseRuleLine(line);
    return (
      parsed != null &&
      hasReadPermission(parsed.perms) &&
      (parsed.who === 'all' || parsed.who === 'a' || parsed.who === 'everyone')
    );
  });
  if (!alreadyPublic) lines.push('r:all');
  return lines.join('\n');
}

/** Restrict read access: drop r:all grants, keep admins readable, fall back to r:none if no admin exists. */
export function rewriteRulesPrivate(text: string): string {
  const lines = ruleLines(text).filter((line) => {
    const parsed = parseRuleLine(line);
    if (!parsed) return true;
    const publicRead =
      hasReadPermission(parsed.perms) &&
      (parsed.who === 'all' || parsed.who === 'a' || parsed.who === 'everyone');
    return !publicRead;
  });
  const admins: string[] = [];
  for (const line of lines) {
    const parsed = parseRuleLine(line);
    if (!parsed?.perms.some((w) => w === 'adm' || w === 'admin')) continue;
    if (/^[0-9a-f]{32}$/.test(parsed.who) && !admins.includes(parsed.who)) admins.push(parsed.who);
  }
  for (const admin of admins) {
    const hasAdminRead = lines.some((line) => {
      const parsed = parseRuleLine(line);
      return parsed != null && hasReadPermission(parsed.perms) && parsed.who === admin;
    });
    if (!hasAdminRead) lines.push(`r:${admin}`);
  }
  if (admins.length === 0) {
    const hasReadNone = lines.some((line) => {
      const parsed = parseRuleLine(line);
      return parsed != null && hasReadPermission(parsed.perms) && parsed.who === 'none';
    });
    if (!hasReadNone) lines.push('r:none');
  }
  return lines.join('\n');
}

export default function RngitHostPanel({ isActive }: Readonly<{ isActive?: boolean }>) {
  const { t } = useTranslation();
  const jobs = useRngitStore((s) => s.jobs);
  const status = useRngitStore((s) => s.status);
  const refreshStatus = useRngitStore((s) => s.refreshStatus);
  const refreshJobs = useRngitStore((s) => s.refreshJobs);

  const [serving, setServing] = useState<RngitHostServing | null>(null);
  const [repos, setRepos] = useState<RngitHostRepo[]>([]);
  const [activity, setActivity] = useState<
    { at_ms: number; path: string; peer_hash?: string | null; status: number }[]
  >([]);
  const [rulesText, setRulesText] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [pruneSynced, setPruneSynced] = useState(false);
  const [autostart, setAutostart] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useRngitUiError('RngitHostPanel');
  const [rulesTarget, setRulesTarget] = useState<RulesTarget | null>(null);
  const [rulesDraft, setRulesDraft] = useState('');
  const [rulesParsed, setRulesParsed] = useState<RngitRulesParsed[]>([]);
  const [newGroup, setNewGroup] = useState('');
  const [newName, setNewName] = useState('');
  const [newAdmin, setNewAdmin] = useState(true);
  const [newPublicRead, setNewPublicRead] = useState(false);
  const [followSource, setFollowSource] = useState('');
  const [followKind, setFollowKind] = useState<'fork' | 'mirror'>('fork');
  const [peerPreview, setPeerPreview] = useState('');
  const [peerResult, setPeerResult] = useState<string[] | null>(null);
  const [peerPerms, setPeerPerms] = useState<Record<string, boolean> | null>(null);
  const [renameTo, setRenameTo] = useState<{
    fromGroup: string;
    fromName: string;
    toGroup: string;
    toRepo: string;
  } | null>(null);

  const activeHostJobs = useMemo(
    () =>
      jobs.filter(
        (j) =>
          (j.kind === 'host_follow' || j.kind === 'host_sync') &&
          (j.state === 'running' || j.state === 'queued'),
      ),
    [jobs],
  );
  const terminalHostEventRef = useRef('');
  const settingsDirtyRef = useRef(false);

  const refreshHost = useCallback(async () => {
    try {
      const [statusRes, reposRes, activityRes] = await Promise.all([
        rngitApi.hostStatus(),
        rngitApi.hostRepos(),
        rngitApi.hostActivity(50),
      ]);
      if (statusRes.ok && statusRes.serving) {
        setServing(statusRes.serving);
        if (!settingsDirtyRef.current) {
          setRulesText(statusRes.serving.default_rules ?? '');
          setDisplayName(statusRes.serving.display_name ?? '');
          setPruneSynced(Boolean(statusRes.serving.prune_synced));
          setAutostart(Boolean(statusRes.serving.autostart));
        }
        if (statusRes.serving.last_error) setError(statusRes.serving.last_error);
      } else if (statusRes.error) setError(statusRes.error);
      if (reposRes.ok) setRepos(reposRes.repos ?? []);
      else if (reposRes.error) setError(reposRes.error);
      if (activityRes.ok) setActivity(activityRes.activity ?? []);
    } catch (e) {
      console.debug(`[RngitHostPanel] ${e instanceof Error ? e.message : String(e)}`);
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [setError]);

  useEffect(() => {
    if (!isActive) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- load hosting status when page becomes active
    void refreshHost();
    void refreshStatus();
    void refreshJobs();
  }, [isActive, refreshHost, refreshStatus, refreshJobs, setError]);

  useEffect(() => {
    if (!isActive) return;
    const timer = window.setInterval(() => {
      void refreshHost();
    }, 5000);
    return () => {
      window.clearInterval(timer);
    };
  }, [isActive, refreshHost, setError]);

  useEffect(() => {
    const latest = jobs[0];
    if (!latest) return;
    if (latest.kind !== 'host_follow' && latest.kind !== 'host_sync') return;
    if (latest.state !== 'succeeded' && latest.state !== 'failed') return;
    const marker = `${latest.id}:${latest.state}`;
    if (terminalHostEventRef.current === marker) return;
    terminalHostEventRef.current = marker;
    void refreshHost();
    if (latest.state === 'failed' && latest.error) setError(latest.error);
  }, [jobs, refreshHost, setError]);

  const copy = (text: string) => {
    void writeClipboardText(text).catch(() => undefined);
  };

  const chooseSource = async () => {
    const picked = await window.electronAPI.reticulum.rngit.chooseHostContentSource();
    if (picked.canceled || !picked.path) return;
    setBusy(true);
    setError(null);
    try {
      const res = (await window.electronAPI.reticulum.rngit.setHostContentSource(picked.path)) as {
        ok?: boolean;
        serving?: RngitHostServing;
        error?: string;
      };
      if (res.ok === false) setError(res.error ?? 'content_source_failed');
      else if (res.serving) setServing(res.serving);
      await refreshHost();
    } catch (e) {
      console.debug(`[RngitHostPanel] ${e instanceof Error ? e.message : String(e)}`);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const toggleServing = async () => {
    if (!serving) return;
    setBusy(true);
    setError(null);
    try {
      const res = await rngitApi.setHostServing({ enabled: !serving.enabled });
      if (!res.ok) setError(res.error ?? 'host_toggle_failed');
      else if (res.serving) {
        setServing(res.serving);
        if (res.serving.last_error) setError(res.serving.last_error);
      }
      await refreshHost();
    } catch (e) {
      console.debug(`[RngitHostPanel] ${e instanceof Error ? e.message : String(e)}`);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const saveSettings = async () => {
    if (!serving) return;
    setBusy(true);
    setError(null);
    try {
      const res = await rngitApi.setHostServing({
        enabled: serving.enabled,
        display_name: displayName,
        default_rules: rulesText,
        prune_synced: pruneSynced,
        autostart,
      });
      if (!res.ok) setError(res.error ?? 'host_settings_failed');
      else {
        settingsDirtyRef.current = false;
        if (res.serving) setServing(res.serving);
      }
      await refreshHost();
    } catch (e) {
      console.debug(`[RngitHostPanel] ${e instanceof Error ? e.message : String(e)}`);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const applyRepoVisibility = async (group: string, name: string, makePublic: boolean) => {
    const rules = await rngitApi.hostRulesGet(group, name);
    if (!rules.ok) {
      setError(rules.error ?? 'rules_load_failed');
      return false;
    }
    const next = makePublic
      ? rewriteRulesPublicRead(rules.content ?? '')
      : rewriteRulesPrivate(rules.content ?? '');
    const saved = await rngitApi.hostRulesSet(group, name, next);
    if (!saved.ok) {
      setError(saved.error ?? 'rules_save_failed');
      return false;
    }
    return true;
  };

  const setRepoVisibility = async (repo: RngitHostRepo, makePublic: boolean) => {
    setBusy(true);
    setError(null);
    try {
      if (await applyRepoVisibility(repo.group, repo.name, makePublic)) {
        await refreshHost();
      }
    } catch (e) {
      console.debug(`[RngitHostPanel] ${e instanceof Error ? e.message : String(e)}`);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const createRepo = async () => {
    if (!newGroup.trim() || !newName.trim()) return;
    if (!serving?.content_source) {
      setError('content_source_required');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await rngitApi.hostCreateRepo({
        group: newGroup.trim(),
        name: newName.trim(),
        admin: newAdmin,
        ...(status?.identity_hash ? { admin_identity: status.identity_hash } : {}),
      });
      if (!res.ok) setError(res.error ?? 'create_repo_failed');
      else {
        const group = newGroup.trim();
        const name = newName.trim();
        if (newPublicRead) {
          await applyRepoVisibility(group, name, true);
        }
        setNewGroup('');
        setNewName('');
        await refreshHost();
      }
    } catch (e) {
      console.debug(`[RngitHostPanel] ${e instanceof Error ? e.message : String(e)}`);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const followRepo = async (group: string, name: string) => {
    if (!followSource.trim()) {
      setError('invalid_source');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await rngitApi.hostFollow({
        group,
        name,
        source: followSource.trim(),
        kind: followKind,
        admin: newAdmin,
        ...(status?.identity_hash ? { admin_identity: status.identity_hash } : {}),
      });
      if (!res.ok) setError(res.error ?? 'follow_failed');
      else {
        setFollowSource('');
        await refreshHost();
      }
    } catch (e) {
      console.debug(`[RngitHostPanel] ${e instanceof Error ? e.message : String(e)}`);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const syncRepo = async (repo: RngitHostRepo) => {
    setBusy(true);
    setError(null);
    try {
      const res = await rngitApi.hostSync(repo.group, repo.name);
      if (!res.ok) setError(res.error ?? 'sync_failed');
      else await refreshHost();
    } catch (e) {
      console.debug(`[RngitHostPanel] ${e instanceof Error ? e.message : String(e)}`);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const deleteRepo = async (repo: RngitHostRepo) => {
    if (!window.confirm(t('rngitHost.deleteConfirm', { repo: `${repo.group}/${repo.name}` }))) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await rngitApi.hostDeleteRepo(repo.group, repo.name);
      if (!res.ok) setError(res.error ?? 'delete_failed');
      else await refreshHost();
    } catch (e) {
      console.debug(`[RngitHostPanel] ${e instanceof Error ? e.message : String(e)}`);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const openRules = async (target: RulesTarget) => {
    setRulesTarget(target);
    setError(null);
    try {
      const res = await rngitApi.hostRulesGet(target.group, target.name);
      if (res.ok) {
        setRulesDraft(res.content ?? '');
        setRulesParsed(res.parsed ?? []);
      } else setError(res.error ?? 'rules_load_failed');
    } catch (e) {
      console.debug(`[RngitHostPanel] ${e instanceof Error ? e.message : String(e)}`);
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const saveRules = async () => {
    if (!rulesTarget) return;
    setBusy(true);
    setError(null);
    try {
      const res = await rngitApi.hostRulesSet(rulesTarget.group, rulesTarget.name, rulesDraft);
      if (!res.ok) setError(res.error ?? 'rules_save_failed');
      else {
        setRulesParsed(res.parsed ?? []);
        setRulesTarget(null);
        await refreshHost();
      }
    } catch (e) {
      console.debug(`[RngitHostPanel] ${e instanceof Error ? e.message : String(e)}`);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const checkPeer = async () => {
    if (!peerPreview.trim()) return;
    setError(null);
    try {
      const readRes = await rngitApi.hostReadable(peerPreview.trim());
      if (!readRes.ok) {
        setError(readRes.error ?? 'readable_failed');
        return;
      }
      setPeerResult((readRes.repos ?? []).map((r) => `${r.group}/${r.name}`));
      const group = repos[0]?.group;
      if (group) {
        const checkRes = await rngitApi.hostAccessCheck(group, undefined, peerPreview.trim());
        if (checkRes.ok && checkRes.perms) setPeerPerms(checkRes.perms);
      }
    } catch (e) {
      console.debug(`[RngitHostPanel] ${e instanceof Error ? e.message : String(e)}`);
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const renameRepo = async () => {
    if (!renameTo?.toGroup.trim() || !renameTo.toRepo.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await rngitApi.hostRename({
        group: renameTo.fromGroup,
        name: renameTo.fromName,
        to_group: renameTo.toGroup.trim(),
        to_repo: renameTo.toRepo.trim(),
      });
      if (!res.ok) setError(res.error ?? 'rename_failed');
      else {
        setRenameTo(null);
        await refreshHost();
      }
    } catch (e) {
      console.debug(`[RngitHostPanel] ${e instanceof Error ? e.message : String(e)}`);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const destination = serving?.destination_hash ?? null;
  const displayError = humanizeRngitError(error, t);
  const displayLastError = humanizeRngitError(serving?.last_error, t);

  return (
    <div
      className="flex h-full min-h-0 flex-col gap-3 overflow-y-auto p-3"
      data-testid="rngit-host-panel"
    >
      <div className={`${PANEL} space-y-2`}>
        <div className="flex flex-wrap items-center gap-2">
          <div className="min-w-0 flex-1">
            <p className="text-ink-100 text-sm font-semibold">{t('rngitHost.title')}</p>
            <p className="text-muted text-xs">
              {serving?.running ? t('rngitHost.running') : t('rngitHost.stopped')}
            </p>
          </div>
          <DocsSiteLink href={RETICULUM_RNGIT_HOSTING_DOCS_URL} />
          <button
            type="button"
            className={serving?.enabled ? BTN : BTN_PRIMARY}
            disabled={busy || !status?.live || !serving?.content_source}
            onClick={() => void toggleServing()}
          >
            {serving?.enabled ? t('rngitHost.stop') : t('rngitHost.start')}
          </button>
          <button
            type="button"
            className={BTN}
            aria-label={t('rngitHost.refresh')}
            onClick={() => void refreshHost()}
          >
            <RefreshCw size={14} aria-hidden />
          </button>
        </div>
        {destination ? (
          <div className="flex items-center gap-2 text-xs">
            <span className="text-muted">{t('rngitHost.address')}</span>
            <span className="text-ink-100 min-w-0 flex-1 font-mono break-all">
              rns://{destination}
            </span>
            <button
              type="button"
              className={BTN}
              aria-label={t('rngitHost.copyAddressAria')}
              onClick={() => {
                copy(`rns://${destination}`);
              }}
            >
              <Copy size={14} aria-hidden />
            </button>
          </div>
        ) : null}
        {serving?.identity_hash ? (
          <p className="text-muted text-xs">
            {t('rngitHost.identity', { hash: serving.identity_hash })}
          </p>
        ) : null}
        {displayError || displayLastError ? (
          <p role="alert" className="text-xs text-red-300">
            {displayError ?? displayLastError}
          </p>
        ) : null}
      </div>

      <div className={`${PANEL} space-y-2`}>
        <div className="flex items-center gap-2">
          <p className="text-ink-200 text-xs font-semibold">{t('rngitHost.guideTitle')}</p>
          <DocsSiteLink href={RETICULUM_RNGIT_HOSTING_DOCS_URL} />
        </div>
        <ol className="text-muted list-decimal space-y-1 pl-5 text-xs">
          <li>{t('rngitHost.guideStep1')}</li>
          <li>{t('rngitHost.guideStep2')}</li>
          <li>{t('rngitHost.guideStep3')}</li>
          <li>{t('rngitHost.guideStep4')}</li>
        </ol>
      </div>

      <div className={`${PANEL} space-y-2`}>
        <p className="text-ink-200 text-xs font-semibold">{t('rngitHost.folderTitle')}</p>
        <p className="text-muted text-xs">{t('rngitHost.folderHint')}</p>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-ink-100 min-w-0 flex-1 font-mono text-xs break-all">
            {serving?.content_source ?? t('rngitHost.noFolder')}
          </span>
          <button type="button" className={BTN} disabled={busy} onClick={() => void chooseSource()}>
            {t('rngitHost.chooseFolder')}
          </button>
          {serving?.content_source ? (
            <button
              type="button"
              className={BTN}
              aria-label={t('rngitHost.revealFolder')}
              onClick={() => {
                if (serving.content_source) {
                  void window.electronAPI.reticulum.rngit.revealPath(serving.content_source);
                }
              }}
            >
              <FolderOpen size={14} aria-hidden />
            </button>
          ) : null}
        </div>
      </div>

      <div className={`${PANEL} space-y-2`}>
        <p className="text-ink-200 text-xs font-semibold">{t('rngitHost.settingsTitle')}</p>
        <label className={`${FIELD_LABEL_CLASS} flex flex-col gap-1`}>
          {t('rngitHost.displayName')}
          <input
            className={INPUT_CLASS}
            aria-label={t('rngitHost.displayNameAria')}
            placeholder={t('rngitHost.displayNamePlaceholder')}
            value={displayName}
            onChange={(e) => {
              settingsDirtyRef.current = true;
              setDisplayName(e.target.value);
            }}
          />
        </label>
        <label className={`${FIELD_LABEL_CLASS} flex flex-col gap-1`}>
          {t('rngitHost.defaultRules')}
          <textarea
            className={`${TEXTAREA_CLASS} min-h-24 font-mono`}
            aria-label={t('rngitHost.defaultRulesAria')}
            placeholder={t('rngitHost.defaultRulesPlaceholder')}
            value={rulesText}
            onChange={(e) => {
              settingsDirtyRef.current = true;
              setRulesText(e.target.value);
            }}
          />
        </label>
        <p className="text-muted text-xs">{t('rngitHost.rulesGrammarHint')}</p>
        <label className="text-ink-200 flex items-center gap-2 text-xs">
          <input
            type="checkbox"
            className={CHECKBOX_CLASS}
            checked={pruneSynced}
            onChange={(e) => {
              settingsDirtyRef.current = true;
              setPruneSynced(e.target.checked);
            }}
          />
          {t('rngitHost.pruneSynced')}
        </label>
        <label className="text-ink-200 flex items-center gap-2 text-xs">
          <input
            type="checkbox"
            className={CHECKBOX_CLASS}
            checked={autostart}
            onChange={(e) => {
              settingsDirtyRef.current = true;
              setAutostart(e.target.checked);
            }}
          />
          {t('rngitHost.autostart')}
        </label>
        <p className="text-muted text-xs">{t('rngitHost.autostartHint')}</p>
        <button
          type="button"
          className={BTN_PRIMARY}
          disabled={busy || !status?.live}
          onClick={() => void saveSettings()}
        >
          {t('rngitHost.saveSettings')}
        </button>
      </div>

      <div className={`${PANEL} space-y-2`}>
        <p className="text-ink-200 text-xs font-semibold">{t('rngitHost.reposTitle')}</p>
        <p className="text-muted text-xs">{t('rngitHost.permissionsNote')}</p>
        <div className="grid gap-2 md:grid-cols-2">
          <div className="space-y-1">
            <input
              className={INPUT_CLASS}
              aria-label={t('rngitHost.groupAria')}
              placeholder={t('rngitHost.groupPlaceholder')}
              maxLength={100}
              value={newGroup}
              onChange={(e) => {
                setNewGroup(sanitizeRngitNameInput(e.target.value));
              }}
            />
            <input
              className={INPUT_CLASS}
              aria-label={t('rngitHost.repoNameAria')}
              placeholder={t('rngitHost.repoNamePlaceholder')}
              maxLength={100}
              value={newName}
              onChange={(e) => {
                setNewName(sanitizeRngitNameInput(e.target.value));
              }}
            />
            <label className="text-ink-200 flex items-center gap-2 text-xs">
              <input
                type="checkbox"
                checked={newAdmin}
                onChange={(e) => {
                  setNewAdmin(e.target.checked);
                }}
              />
              {t('rngitHost.makeAdmin')}
            </label>
            <label className="text-ink-200 flex items-center gap-2 text-xs">
              <input
                type="checkbox"
                checked={newPublicRead}
                onChange={(e) => {
                  setNewPublicRead(e.target.checked);
                }}
              />
              {t('rngitHost.publicRead')}
            </label>
            <div className="flex flex-wrap gap-1">
              <button
                type="button"
                className={BTN_PRIMARY}
                disabled={busy || !newGroup.trim() || !newName.trim()}
                onClick={() => void createRepo()}
              >
                {t('rngitHost.createRepo')}
              </button>
              <button
                type="button"
                className={BTN}
                disabled={busy || !newGroup.trim() || !newName.trim() || !followSource.trim()}
                onClick={() => void followRepo(newGroup.trim(), newName.trim())}
              >
                {t('rngitHost.followRepo')}
              </button>
            </div>
          </div>
          <div className="space-y-1">
            <input
              className={INPUT_CLASS}
              aria-label={t('rngitHost.sourceAria')}
              placeholder={t('rngitHost.sourcePlaceholder')}
              value={followSource}
              onChange={(e) => {
                setFollowSource(e.target.value);
              }}
            />
            <select
              className={SELECT_CLASS}
              aria-label={t('rngitHost.followKindAria')}
              value={followKind}
              onChange={(e) => {
                setFollowKind(e.target.value === 'mirror' ? 'mirror' : 'fork');
              }}
            >
              <option value="fork">{t('rngitHost.fork')}</option>
              <option value="mirror">{t('rngitHost.mirror')}</option>
            </select>
            <p className="text-muted text-xs">{t('rngitHost.sourceHint')}</p>
          </div>
        </div>

        {!serving?.content_source ? (
          <p className="text-xs text-orange-200">{t('rngitHost.createNoFolder')}</p>
        ) : (
          <p className="text-muted text-xs">{t('rngitHost.createHint')}</p>
        )}
        {displayError || displayLastError ? (
          <p role="alert" className="text-xs text-red-300">
            {displayError ?? displayLastError}
          </p>
        ) : null}

        {activeHostJobs.length > 0 ? (
          <ul className="space-y-1 text-xs">
            {activeHostJobs.map((j) => (
              <li key={j.id} className="text-muted">
                {j.kind}: {j.phase} — {j.label}
              </li>
            ))}
          </ul>
        ) : null}

        {repos.length === 0 ? (
          <p className="text-muted text-xs">{t('rngitHost.noRepos')}</p>
        ) : (
          <ul className="space-y-2">
            {repos.map((repo) => (
              <li key={`${repo.group}/${repo.name}`} className={`${PANEL} space-y-1`}>
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="text-ink-100 min-w-0 flex-1 font-mono break-all">
                    {repo.group}/{repo.name}
                  </span>
                  <span className="text-muted">{Math.round(repo.bytes / 1024)} KiB</span>
                  <span
                    className={repo.open ? 'text-bright-green text-xs' : 'text-xs text-orange-300'}
                  >
                    {repo.open ? t('rngitHost.public') : t('rngitHost.private')}
                  </span>
                  {repo.following ? (
                    <span className="text-muted text-xs">
                      {repo.following.kind}: {repo.following.source}
                    </span>
                  ) : null}
                </div>
                <div className="flex flex-wrap gap-1">
                  {destination ? (
                    <button
                      type="button"
                      className={BTN}
                      onClick={() => {
                        copy(
                          `rns://${destination}/${repo.group}/${repo.name.replace(/\.git$/i, '')}`,
                        );
                      }}
                    >
                      <Copy size={12} aria-hidden /> {t('rngitHost.copyRepoUrl')}
                    </button>
                  ) : null}
                  {repo.following ? (
                    <button
                      type="button"
                      className={BTN}
                      disabled={busy || !status?.live}
                      onClick={() => void syncRepo(repo)}
                    >
                      {t('rngitHost.sync')}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className={BTN}
                    disabled={busy}
                    onClick={() => void setRepoVisibility(repo, !repo.open)}
                  >
                    {repo.open ? t('rngitHost.makePrivate') : t('rngitHost.makePublic')}
                  </button>
                  <button
                    type="button"
                    className={BTN}
                    onClick={() => void openRules({ group: repo.group, name: repo.name })}
                  >
                    {t('rngitHost.rules')}
                  </button>
                  <button
                    type="button"
                    className={BTN}
                    onClick={() => {
                      setRenameTo({
                        fromGroup: repo.group,
                        fromName: repo.name,
                        toGroup: repo.group,
                        toRepo: repo.name,
                      });
                    }}
                  >
                    {t('rngitHost.rename')}
                  </button>
                  <button
                    type="button"
                    className={BTN}
                    disabled={busy}
                    onClick={() => void deleteRepo(repo)}
                  >
                    <Trash2 size={12} aria-hidden /> {t('rngitHost.delete')}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}

        {repos.length > 0 ? (
          <button
            type="button"
            className={BTN}
            onClick={() => {
              const first = repos[0];
              if (first) void openRules({ group: first.group });
            }}
          >
            {t('rngitHost.groupRules')}
          </button>
        ) : null}

        {renameTo ? (
          <div className={`${PANEL} space-y-1`}>
            <p className="text-ink-200 text-xs">{t('rngitHost.rename')}</p>
            <input
              className={INPUT_CLASS}
              aria-label={t('rngitHost.groupAria')}
              placeholder={t('rngitHost.groupPlaceholder')}
              maxLength={100}
              value={renameTo.toGroup}
              onChange={(e) => {
                setRenameTo({ ...renameTo, toGroup: sanitizeRngitNameInput(e.target.value) });
              }}
            />
            <input
              className={INPUT_CLASS}
              aria-label={t('rngitHost.newNameAria')}
              placeholder={t('rngitHost.newRepoPathPlaceholder')}
              maxLength={100}
              value={renameTo.toRepo}
              onChange={(e) => {
                setRenameTo({ ...renameTo, toRepo: sanitizeRngitNameInput(e.target.value) });
              }}
            />
            <div className="flex gap-1">
              <button
                type="button"
                className={BTN_PRIMARY}
                disabled={busy || !renameTo.toGroup.trim() || !renameTo.toRepo.trim()}
                onClick={() => void renameRepo()}
              >
                {t('rngitHost.saveRename')}
              </button>
              <button
                type="button"
                className={BTN}
                onClick={() => {
                  setRenameTo(null);
                }}
              >
                {t('rngitHost.cancel')}
              </button>
            </div>
          </div>
        ) : null}
      </div>

      {rulesTarget ? (
        <div className={`${PANEL} space-y-2`}>
          <p className="text-ink-200 text-xs font-semibold">
            {t('rngitHost.rulesFor', {
              target: rulesTarget.name
                ? `${rulesTarget.group}/${rulesTarget.name}`
                : rulesTarget.group,
            })}
          </p>
          <p className="text-muted text-xs">{t('rngitHost.rulesHint')}</p>
          <div className="flex flex-wrap gap-1">
            <button
              type="button"
              className={BTN}
              onClick={() => {
                setRulesDraft((prev) => rewriteRulesPublicRead(prev));
              }}
            >
              {t('rngitHost.presetPublic')}
            </button>
            <button
              type="button"
              className={BTN}
              onClick={() => {
                setRulesDraft((prev) => rewriteRulesPrivate(prev));
              }}
            >
              {t('rngitHost.presetPrivate')}
            </button>
          </div>
          <textarea
            className={`${TEXTAREA_CLASS} min-h-24 font-mono`}
            aria-label={t('rngitHost.rulesTextAria')}
            value={rulesDraft}
            onChange={(e) => {
              setRulesDraft(e.target.value);
            }}
          />
          {rulesParsed.length > 0 ? (
            <ul className="text-muted space-y-0.5 text-xs">
              {rulesParsed.map((r, i) => (
                <li key={i} className="font-mono">
                  {r.perms.join(',')}: {r.who}
                </li>
              ))}
            </ul>
          ) : null}
          <div className="flex gap-1">
            <button
              type="button"
              className={BTN_PRIMARY}
              disabled={busy}
              onClick={() => void saveRules()}
            >
              {t('rngitHost.saveRules')}
            </button>
            <button
              type="button"
              className={BTN}
              onClick={() => {
                setRulesTarget(null);
              }}
            >
              {t('rngitHost.cancel')}
            </button>
          </div>
        </div>
      ) : null}

      <div className={`${PANEL} space-y-2`}>
        <p className="text-ink-200 text-xs font-semibold">{t('rngitHost.previewTitle')}</p>
        <div className="flex gap-1">
          <input
            className={`${INPUT_BOX_CLASS} min-w-0 flex-1 font-mono`}
            aria-label={t('rngitHost.peerHashAria')}
            placeholder={t('rngitHost.peerHashPlaceholder')}
            value={peerPreview}
            onChange={(e) => {
              setPeerPreview(e.target.value);
            }}
          />
          <button
            type="button"
            className={BTN}
            disabled={!peerPreview.trim()}
            onClick={() => void checkPeer()}
          >
            {t('rngitHost.checkPeer')}
          </button>
        </div>
        {peerResult ? (
          <div className="text-xs">
            <p className="text-muted">{t('rngitHost.readableRepos')}</p>
            {peerResult.length === 0 ? (
              <p className="text-muted">{t('rngitHost.noReadableRepos')}</p>
            ) : (
              <ul className="text-ink-200 font-mono">
                {peerResult.map((r) => (
                  <li key={r}>{r}</li>
                ))}
              </ul>
            )}
            {peerPerms ? (
              <p className="text-muted mt-1 font-mono">
                {Object.entries(peerPerms)
                  .map(([k, v]) => `${k}:${v ? 'yes' : 'no'}`)
                  .join(' ')}
              </p>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className={`${PANEL} space-y-2`}>
        <p className="text-ink-200 text-xs font-semibold">{t('rngitHost.activityTitle')}</p>
        {activity.length === 0 ? (
          <p className="text-muted text-xs">{t('rngitHost.noActivity')}</p>
        ) : (
          <div className="max-h-56 overflow-auto">
            <table className="w-full text-left text-xs">
              <thead className="text-muted">
                <tr>
                  <th>{t('rngitHost.colTime')}</th>
                  <th>{t('rngitHost.colPath')}</th>
                  <th>{t('rngitHost.colPeer')}</th>
                  <th>{t('rngitHost.colStatus')}</th>
                </tr>
              </thead>
              <tbody>
                {activity.map((a, i) => (
                  <tr key={`${a.at_ms}-${i}`} className="text-ink-200">
                    <td>{new Date(a.at_ms).toLocaleTimeString()}</td>
                    <td className="font-mono">{a.path}</td>
                    <td className="font-mono">{a.peer_hash?.slice(0, 12) ?? '—'}</td>
                    <td>{a.status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
