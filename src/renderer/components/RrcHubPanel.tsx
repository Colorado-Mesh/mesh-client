import { Pencil, Plus, RefreshCw, Server, Trash2, Users } from 'lucide-react-motion';
import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  announceRrcHubNow,
  deleteRrcHubRoom,
  listRrcHubRooms,
  regenerateRrcHubIdentity,
  rrcHubErrorKey,
  setRrcHubEnabled,
  updateRrcHubConfig,
  upsertRrcHubRoom,
} from '@/renderer/lib/rrc/rrcHubHostApi';
import type { Translate } from '@/renderer/lib/translateTypes';
import { useRrcHubHostStore } from '@/renderer/stores/rrcHubHostStore';
import { RETICULUM_RRC_HUB_DOCS_URL } from '@/shared/docsSite';
import type { RrcHubConfig, RrcHubRoomRow, RrcHubStatus } from '@/shared/rrcHub-types';

import { asAppTranslationKey } from '../lib/i18nKeys';
import { ConfirmModal } from './ConfirmModal';
import { RrcHubHashListEditor } from './rrc/RrcHubHashListEditor';
import { RrcHubModerationSection } from './rrc/RrcHubModerationSection';
import { emptyRrcHubRoomRow, RrcHubRoomDialog, type RrcHubRoomPatch } from './rrc/RrcHubRoomDialog';
import { Button, IconButton } from './ui/Button';
import { CopyField } from './ui/CopyField';
import { DocsSiteLink } from './ui/DocsSiteLink';
import { INPUT_BOX_SM_CLASS, NOTICE_CLASS, TEXTAREA_CLASS } from './ui/formClasses';
import { SettingsSection } from './ui/SettingsSection';
import { StatusDot } from './ui/StatusDot';
import { Switch } from './ui/Switch';

interface NumberFieldProps {
  label: string;
  value: number;
  onChange: (value: number) => void;
  min: number;
  max: number;
  step?: number;
  disabled?: boolean;
  anchorId?: string;
  error?: string;
}

function NumberField({
  label,
  value,
  onChange,
  min,
  max,
  step = 1,
  disabled = false,
  anchorId,
  error,
}: NumberFieldProps) {
  const id = useId();
  return (
    <div data-setting-anchor={anchorId} className="flex flex-col gap-1">
      <label htmlFor={id} className="text-muted text-xs">
        {label}
      </label>
      <input
        id={id}
        type="number"
        min={min}
        max={max}
        step={step}
        value={Number.isFinite(value) ? value : min}
        disabled={disabled}
        aria-label={label}
        aria-invalid={error ? true : undefined}
        onChange={(e) => {
          const next = Number(e.target.value);
          onChange(Number.isFinite(next) ? next : min);
        }}
        className={`${INPUT_BOX_SM_CLASS} w-full`}
      />
      {error ? <span className="text-xs text-red-400">{error}</span> : null}
    </div>
  );
}

function configFromStatus(status: RrcHubStatus): RrcHubConfig {
  return {
    ...status.config,
    trusted_identities: [...status.config.trusted_identities],
    banned_identities: [...status.config.banned_identities],
  };
}

function sameStringList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function modeSummary(room: RrcHubRoomRow, t: Translate): string {
  const flags: string[] = [];
  if (room.invite_only) flags.push('i');
  if (room.key) flags.push('k');
  if (room.moderated) flags.push('m');
  if (room.no_outside_msgs) flags.push('n');
  if (room.private) flags.push('p');
  if (room.topic_ops_only) flags.push('t');
  return flags.length > 0 ? `+${flags.join('')}` : t('rrcHub.rooms.noModes');
}

function formatUptime(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${secs}s`;
  return `${secs}s`;
}

function errorTextKey(error: string | null | undefined, fallbackKey: string): string | null {
  if (!error) return null;
  return rrcHubErrorKey(error, fallbackKey);
}

function RrcHubPanel({ isActive }: Readonly<{ isActive: boolean }>) {
  const { t } = useTranslation();
  const status = useRrcHubHostStore((s) => s.status);
  const rooms = useRrcHubHostStore((s) => s.rooms);
  const storeLoading = useRrcHubHostStore((s) => s.loading);
  const storeError = useRrcHubHostStore((s) => s.error);
  const refresh = useRrcHubHostStore((s) => s.refresh);
  const applyStatus = useRrcHubHostStore((s) => s.applyStatus);
  const applyRooms = useRrcHubHostStore((s) => s.applyRooms);
  const [draftOverride, setDraftOverride] = useState<RrcHubConfig | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmRegenerate, setConfirmRegenerate] = useState(false);
  const [roomEditor, setRoomEditor] = useState<{
    row: RrcHubRoomRow;
    existing: boolean;
  } | null>(null);
  const [roomEditorError, setRoomEditorError] = useState<string | null>(null);
  const [deleteRoomName, setDeleteRoomName] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(0);

  useEffect(() => {
    if (!isActive) return;
    void refresh();
    const nowTimer = window.setTimeout(() => {
      setNowMs(Date.now());
    }, 0);
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
      void refresh();
    }, 5000);
    return () => {
      window.clearTimeout(nowTimer);
      window.clearInterval(timer);
    };
  }, [isActive, refresh]);

  const draft = draftOverride ?? (status?.config ? configFromStatus(status) : null);
  const dirty = draftOverride !== null;

  const updateDraft = useCallback(
    (patch: Partial<RrcHubConfig>) => {
      setDraftOverride((prev) => {
        const base = prev ?? (status?.config ? configFromStatus(status) : null);
        return base ? { ...base, ...patch } : prev;
      });
      setActionError(null);
    },
    [status],
  );

  const runStatusAction = useCallback(
    async (
      fn: () => Promise<{
        ok: boolean;
        error?: string;
        hub?: RrcHubStatus;
        rooms?: RrcHubRoomRow[];
      }>,
      fallbackKey: string,
      onOk?: () => void,
    ) => {
      setBusy(true);
      setActionError(null);
      try {
        const result = await fn();
        if (!result.ok) {
          setActionError(rrcHubErrorKey(result.error, fallbackKey));
          return false;
        }
        if (result.hub) applyStatus(result.hub);
        if (result.rooms) applyRooms(result.rooms);
        onOk?.();
        await refresh();
        return true;
      } finally {
        setBusy(false);
      }
    },
    [applyRooms, applyStatus, refresh],
  );

  const saveConfig = () => {
    if (!draft) return;
    void runStatusAction(
      () => updateRrcHubConfig(draft),
      'rrcHub.errors.saveFailed',
      () => {
        setDraftOverride(null);
      },
    );
  };

  const syncModerationPolicyIntoDraft = useCallback(async () => {
    const previousServerConfig = useRrcHubHostStore.getState().status?.config;
    await refresh();
    const latest = useRrcHubHostStore.getState().status;
    setDraftOverride((prev) => {
      if (!prev || !latest) return prev;
      const trustedEdited =
        previousServerConfig != null &&
        !sameStringList(prev.trusted_identities, previousServerConfig.trusted_identities);
      const bannedEdited =
        previousServerConfig != null &&
        !sameStringList(prev.banned_identities, previousServerConfig.banned_identities);
      return {
        ...prev,
        trusted_identities: trustedEdited
          ? prev.trusted_identities
          : [...latest.config.trusted_identities],
        banned_identities: bannedEdited
          ? prev.banned_identities
          : [...latest.config.banned_identities],
      };
    });
  }, [refresh]);

  const toggleEnabled = (enabled: boolean) => {
    void runStatusAction(() => setRrcHubEnabled(enabled), 'rrcHub.errors.toggleFailed');
  };

  const announceNow = () => {
    void runStatusAction(announceRrcHubNow, 'rrcHub.errors.announceFailed');
  };

  const regenerateIdentity = () => {
    setConfirmRegenerate(false);
    void runStatusAction(regenerateRrcHubIdentity, 'rrcHub.errors.regenerateFailed');
  };

  const saveRoom = (patch: RrcHubRoomPatch) => {
    const editor = roomEditor;
    if (!editor) return;
    setBusy(true);
    setActionError(null);
    setRoomEditorError(null);
    void (async () => {
      let base: RrcHubRoomRow;
      if (editor.existing) {
        const latestRes = await listRrcHubRooms();
        if (!latestRes.ok || !latestRes.rooms) {
          setRoomEditorError(rrcHubErrorKey(latestRes.error, 'rrcHub.errors.roomSaveFailed'));
          return;
        }
        const latest = latestRes.rooms.find((row) => row.name === editor.row.name);
        if (!latest) {
          setRoomEditorError(rrcHubErrorKey('room_not_found', 'rrcHub.errors.roomSaveFailed'));
          return;
        }
        base = latest;
      } else {
        base = emptyRrcHubRoomRow();
      }
      const merged: RrcHubRoomRow & { create_only?: boolean } = {
        ...base,
        ...patch,
        name: editor.existing ? base.name : patch.name,
        ...(editor.existing ? {} : { create_only: true }),
      };
      const result = await upsertRrcHubRoom(merged);
      if (!result.ok) {
        setRoomEditorError(rrcHubErrorKey(result.error, 'rrcHub.errors.roomSaveFailed'));
        return;
      }
      if (result.rooms) applyRooms(result.rooms);
      setRoomEditor(null);
      await refresh();
    })()
      .catch((e: unknown) => {
        console.debug('[renderer/components/RrcHubPanel] room save catch:', e);
        setRoomEditorError('rrcHub.errors.roomSaveFailed');
      })
      .finally(() => {
        setBusy(false);
      });
  };

  const deleteRoom = (name: string) => {
    setDeleteRoomName(null);
    setBusy(true);
    setActionError(null);
    void deleteRrcHubRoom(name)
      .then((result) => {
        if (!result.ok) {
          setActionError(rrcHubErrorKey(result.error, 'rrcHub.errors.roomDeleteFailed'));
          return;
        }
        if (result.rooms) applyRooms(result.rooms);
        return refresh();
      })
      .finally(() => {
        setBusy(false);
      });
  };

  const running = status?.running === true;
  const configDisabled = busy || !draft;
  const startedAtMs = status?.started_at_ms ?? null;
  const uptimeSeconds = startedAtMs && nowMs > 0 ? Math.max(0, nowMs - startedAtMs) / 1000 : 0;
  const stats = status?.stats;
  const activeRooms = status?.rooms.active ?? [];
  const loadErrorKey = storeError;
  const actionErrorKey = actionError;
  const lastErrorKey = errorTextKey(status?.last_error, 'rrcHub.errors.startFailed');

  const statRows = useMemo(
    () => [
      { key: 'clients', value: status?.clients.total ?? 0, label: t('rrcHub.stats.clients') },
      {
        key: 'welcomed',
        value: status?.clients.welcomed ?? 0,
        label: t('rrcHub.stats.welcomed'),
      },
      {
        key: 'rooms',
        value: status?.rooms.total ?? 0,
        label: t('rrcHub.stats.rooms'),
      },
      {
        key: 'memberships',
        value: status?.rooms.memberships ?? 0,
        label: t('rrcHub.stats.memberships'),
      },
      {
        key: 'msgs',
        value: stats?.msgs_forwarded ?? 0,
        label: t('rrcHub.stats.msgsForwarded'),
      },
      {
        key: 'notices',
        value: stats?.notices_forwarded ?? 0,
        label: t('rrcHub.stats.noticesForwarded'),
      },
      {
        key: 'actions',
        value: stats?.actions_forwarded ?? 0,
        label: t('rrcHub.stats.actionsForwarded'),
      },
      {
        key: 'pkts',
        value: stats?.pkts_in ?? 0,
        label: t('rrcHub.stats.packetsIn'),
      },
      {
        key: 'rateLimited',
        value: stats?.rate_limited ?? 0,
        label: t('rrcHub.stats.rateLimited'),
      },
      {
        key: 'errors',
        value: stats?.errors_sent ?? 0,
        label: t('rrcHub.stats.errorsSent'),
      },
      {
        key: 'resources',
        value: stats?.resources_sent ?? 0,
        label: t('rrcHub.stats.resourcesSent'),
      },
      {
        key: 'resourcesReceived',
        value: stats?.resources_received ?? 0,
        label: t('rrcHub.stats.resourcesReceived'),
      },
      {
        key: 'bytes',
        value: stats?.bytes_out ?? 0,
        label: t('rrcHub.stats.bytesOut'),
      },
      {
        key: 'announces',
        value: stats?.announces ?? 0,
        label: t('rrcHub.stats.announces'),
      },
    ],
    [stats, status, t],
  );

  return (
    <div data-panel-anchor="RrcHub" className="flex h-full min-h-0 flex-col overflow-y-auto p-3">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
        <header className="flex flex-wrap items-center gap-2">
          <Server aria-hidden size={16} className="text-muted" />
          <h2 className="text-ink-100 text-base font-semibold">{t('rrcHub.title')}</h2>
          <span className="text-xs">
            {status?.running === true ? (
              <span className="inline-flex items-center gap-1.5 text-green-400">
                <StatusDot tone="ok" />
                {t('rrcHub.status.running')}
              </span>
            ) : status?.enabled ? (
              <span className="inline-flex items-center gap-1.5 text-orange-400">
                <StatusDot tone="warn" />
                {t('rrcHub.status.stopped')}
              </span>
            ) : (
              <span className="text-muted inline-flex items-center gap-1.5">
                <StatusDot tone="idle" />
                {t('rrcHub.status.disabled')}
              </span>
            )}
          </span>
          <div className="ms-auto flex items-center gap-2">
            <IconButton
              aria-label={t('rrcHub.refresh')}
              icon={<RefreshCw aria-hidden size={14} />}
              disabled={storeLoading}
              onClick={() => {
                void refresh();
              }}
            />
            <DocsSiteLink href={RETICULUM_RRC_HUB_DOCS_URL} aria-label={t('rrcHub.docsAria')} />
          </div>
        </header>

        {loadErrorKey ? (
          <p className={NOTICE_CLASS.error}>{t(asAppTranslationKey(loadErrorKey))}</p>
        ) : null}
        {lastErrorKey ? (
          <p className={NOTICE_CLASS.warn}>
            {t('rrcHub.lastError', { error: t(asAppTranslationKey(lastErrorKey)) })}
          </p>
        ) : null}
        {actionErrorKey ? (
          <p className={NOTICE_CLASS.error}>{t(asAppTranslationKey(actionErrorKey))}</p>
        ) : null}

        <SettingsSection
          title={t('rrcHub.hosting.title')}
          description={t('rrcHub.hosting.description')}
        >
          <div className="space-y-3">
            <div
              data-setting-anchor="rrcHub.hosting.enable"
              className="flex flex-wrap items-center gap-2"
            >
              <Switch
                checked={status?.enabled === true}
                disabled={busy}
                busy={busy}
                onChange={toggleEnabled}
                label={t('rrcHub.hosting.enable')}
                description={t('rrcHub.hosting.enableHint')}
              />
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="secondary"
                size="sm"
                icon={<RefreshCw aria-hidden size={14} />}
                disabled={busy || !running}
                onClick={announceNow}
              >
                {t('rrcHub.hosting.announceNow')}
              </Button>
              <Button
                variant="danger"
                size="sm"
                disabled={busy || !running}
                onClick={() => {
                  setConfirmRegenerate(true);
                }}
              >
                {t('rrcHub.identity.regenerate')}
              </Button>
            </div>
            <div className="space-y-2">
              <label className="text-muted text-xs">{t('rrcHub.hosting.destinationHash')}</label>
              <CopyField
                value={status?.destination_hash ?? ''}
                display={status?.destination_hash ?? t('rrcHub.hosting.notStarted')}
                copyLabel={t('rrcHub.hosting.copyDestinationHash')}
              />
              <label className="text-muted text-xs">{t('rrcHub.hosting.identityHash')}</label>
              <CopyField
                value={status?.identity_hash ?? ''}
                display={status?.identity_hash ?? t('rrcHub.hosting.notStarted')}
                copyLabel={t('rrcHub.hosting.copyIdentityHash')}
              />
              <p className="text-muted text-xs">{t('rrcHub.hosting.identityHint')}</p>
            </div>
          </div>
        </SettingsSection>

        {running && stats ? (
          <SettingsSection title={t('rrcHub.stats.title')}>
            <div className="space-y-3">
              <p className="text-muted text-xs">
                {t('rrcHub.stats.uptime', { uptime: formatUptime(uptimeSeconds) })}
              </p>
              <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {statRows.map((row) => (
                  <div
                    key={row.key}
                    className="bg-app-bg border-ink-800 rounded border px-2.5 py-1.5"
                  >
                    <dt className="text-muted text-2xs">{row.label}</dt>
                    <dd className="text-ink-100 font-mono text-sm">{row.value}</dd>
                  </div>
                ))}
              </dl>
            </div>
          </SettingsSection>
        ) : null}

        <SettingsSection title={t('rrcHub.general.title')}>
          {draft ? (
            <div className="space-y-4">
              <div className="space-y-1">
                <label htmlFor="rrc-hub-hub-name" className="text-muted text-xs">
                  {t('rrcHub.general.hubName')}
                </label>
                <input
                  id="rrc-hub-hub-name"
                  data-setting-anchor="rrcHub.general.hubName"
                  type="text"
                  value={draft.hub_name}
                  disabled={configDisabled}
                  onChange={(e) => {
                    updateDraft({ hub_name: e.target.value });
                  }}
                  aria-label={t('rrcHub.general.hubName')}
                  className={`${INPUT_BOX_SM_CLASS} w-full`}
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="rrc-hub-greeting" className="text-muted text-xs">
                  {t('rrcHub.general.greeting')}
                </label>
                <textarea
                  id="rrc-hub-greeting"
                  data-setting-anchor="rrcHub.general.greeting"
                  value={draft.greeting ?? ''}
                  rows={3}
                  disabled={configDisabled}
                  onChange={(e) => {
                    updateDraft({
                      greeting: e.target.value.trim() ? e.target.value : null,
                    });
                  }}
                  aria-label={t('rrcHub.general.greeting')}
                  className={TEXTAREA_CLASS}
                />
                <p className="text-muted text-xs">{t('rrcHub.general.greetingHint')}</p>
              </div>
              <div data-setting-anchor="rrcHub.general.announceOnStart">
                <Switch
                  checked={draft.announce_on_start}
                  disabled={configDisabled}
                  onChange={(checked) => {
                    updateDraft({ announce_on_start: checked });
                  }}
                  label={t('rrcHub.general.announceOnStart')}
                />
              </div>
              <div data-setting-anchor="rrcHub.general.includeJoinedMemberList">
                <Switch
                  checked={draft.include_joined_member_list}
                  disabled={configDisabled}
                  onChange={(checked) => {
                    updateDraft({ include_joined_member_list: checked });
                  }}
                  label={t('rrcHub.general.includeJoinedMemberList')}
                  description={t('rrcHub.general.includeJoinedMemberListHint')}
                />
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <NumberField
                  label={t('rrcHub.general.announcePeriod')}
                  anchorId="rrcHub.general.announcePeriod"
                  value={draft.announce_period_s}
                  min={0}
                  max={86400}
                  step={1}
                  disabled={configDisabled}
                  onChange={(value) => {
                    updateDraft({ announce_period_s: value });
                  }}
                />
                <NumberField
                  label={t('rrcHub.general.inviteTimeout')}
                  anchorId="rrcHub.general.inviteTimeout"
                  value={draft.room_invite_timeout_s}
                  min={1}
                  max={86400}
                  step={1}
                  disabled={configDisabled}
                  onChange={(value) => {
                    updateDraft({ room_invite_timeout_s: value });
                  }}
                />
                <NumberField
                  label={t('rrcHub.general.pingInterval')}
                  anchorId="rrcHub.general.pingInterval"
                  value={draft.ping_interval_s}
                  min={0}
                  max={86400}
                  step={1}
                  disabled={configDisabled}
                  onChange={(value) => {
                    updateDraft({ ping_interval_s: value });
                  }}
                />
                <NumberField
                  label={t('rrcHub.general.pingTimeout')}
                  anchorId="rrcHub.general.pingTimeout"
                  value={draft.ping_timeout_s}
                  min={0}
                  max={86400}
                  step={1}
                  disabled={configDisabled}
                  onChange={(value) => {
                    updateDraft({ ping_timeout_s: value });
                  }}
                />
                <NumberField
                  label={t('rrcHub.general.pruneAfter')}
                  anchorId="rrcHub.general.pruneAfter"
                  value={draft.room_registry_prune_after_s}
                  min={0}
                  max={86400 * 3650}
                  step={60}
                  disabled={configDisabled}
                  onChange={(value) => {
                    updateDraft({ room_registry_prune_after_s: value });
                  }}
                />
                <NumberField
                  label={t('rrcHub.general.pruneInterval')}
                  anchorId="rrcHub.general.pruneInterval"
                  value={draft.room_registry_prune_interval_s}
                  min={0}
                  max={86400}
                  step={60}
                  disabled={configDisabled}
                  onChange={(value) => {
                    updateDraft({ room_registry_prune_interval_s: value });
                  }}
                />
              </div>
            </div>
          ) : (
            <p className="text-muted text-sm">{t('rrcHub.loading')}</p>
          )}
        </SettingsSection>

        {draft ? (
          <SettingsSection title={t('rrcHub.limits.title')}>
            <div className="grid gap-3 sm:grid-cols-2">
              <NumberField
                label={t('rrcHub.limits.maxNickBytes')}
                anchorId="rrcHub.limits.maxNickBytes"
                value={draft.max_nick_bytes}
                min={1}
                max={256}
                disabled={configDisabled}
                onChange={(value) => {
                  updateDraft({ max_nick_bytes: value });
                }}
              />
              <NumberField
                label={t('rrcHub.limits.maxRoomNameBytes')}
                anchorId="rrcHub.limits.maxRoomNameBytes"
                value={draft.max_room_name_bytes}
                min={1}
                max={256}
                disabled={configDisabled}
                onChange={(value) => {
                  updateDraft({ max_room_name_bytes: value });
                }}
              />
              <NumberField
                label={t('rrcHub.limits.maxMsgBodyBytes')}
                anchorId="rrcHub.limits.maxMsgBodyBytes"
                value={draft.max_msg_body_bytes}
                min={1}
                max={65536}
                disabled={configDisabled}
                onChange={(value) => {
                  updateDraft({ max_msg_body_bytes: value });
                }}
              />
              <NumberField
                label={t('rrcHub.limits.maxRoomsPerSession')}
                anchorId="rrcHub.limits.maxRoomsPerSession"
                value={draft.max_rooms_per_session}
                min={1}
                max={512}
                disabled={configDisabled}
                onChange={(value) => {
                  updateDraft({ max_rooms_per_session: value });
                }}
              />
              <NumberField
                label={t('rrcHub.limits.rateLimit')}
                anchorId="rrcHub.limits.rateLimit"
                value={draft.rate_limit_msgs_per_minute}
                min={1}
                max={10000}
                disabled={configDisabled}
                onChange={(value) => {
                  updateDraft({ rate_limit_msgs_per_minute: value });
                }}
              />
            </div>
          </SettingsSection>
        ) : null}

        {draft ? (
          <SettingsSection title={t('rrcHub.resources.title')}>
            <div className="space-y-3">
              <div data-setting-anchor="rrcHub.resources.enable">
                <Switch
                  checked={draft.enable_resource_transfer}
                  disabled={configDisabled}
                  onChange={(checked) => {
                    updateDraft({ enable_resource_transfer: checked });
                  }}
                  label={t('rrcHub.resources.enable')}
                  description={t('rrcHub.resources.enableHint')}
                />
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <NumberField
                  label={t('rrcHub.resources.maxResourceBytes')}
                  anchorId="rrcHub.resources.maxResourceBytes"
                  value={draft.max_resource_bytes}
                  min={1}
                  max={262144}
                  disabled={configDisabled}
                  onChange={(value) => {
                    updateDraft({ max_resource_bytes: value });
                  }}
                />
                <NumberField
                  label={t('rrcHub.resources.maxPending')}
                  anchorId="rrcHub.resources.maxPending"
                  value={draft.max_pending_resource_expectations}
                  min={1}
                  max={64}
                  disabled={configDisabled}
                  onChange={(value) => {
                    updateDraft({ max_pending_resource_expectations: value });
                  }}
                />
                <NumberField
                  label={t('rrcHub.resources.ttlSeconds')}
                  anchorId="rrcHub.resources.ttlSeconds"
                  value={draft.resource_expectation_ttl_s}
                  min={1}
                  max={3600}
                  disabled={configDisabled}
                  onChange={(value) => {
                    updateDraft({ resource_expectation_ttl_s: value });
                  }}
                />
              </div>
            </div>
          </SettingsSection>
        ) : null}

        {draft ? (
          <SettingsSection title={t('rrcHub.access.title')}>
            <div className="space-y-4">
              <RrcHubHashListEditor
                label={t('rrcHub.access.trusted')}
                description={t('rrcHub.access.trustedHint')}
                values={draft.trusted_identities}
                onChange={(values) => {
                  updateDraft({ trusted_identities: values });
                }}
                anchorId="rrcHub.access.trusted"
                inputId="rrc-hub-trusted-input"
                disabled={configDisabled}
              />
              <RrcHubHashListEditor
                label={t('rrcHub.access.banned')}
                description={t('rrcHub.access.bannedHint')}
                values={draft.banned_identities}
                onChange={(values) => {
                  updateDraft({ banned_identities: values });
                }}
                anchorId="rrcHub.access.banned"
                inputId="rrc-hub-banned-input"
                disabled={configDisabled}
              />
            </div>
          </SettingsSection>
        ) : null}

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="primary"
            size="sm"
            disabled={configDisabled || !dirty}
            onClick={saveConfig}
          >
            {t('rrcHub.saveConfig')}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            disabled={configDisabled || !dirty || !status?.config}
            onClick={() => {
              setDraftOverride(null);
              setActionError(null);
            }}
          >
            {t('rrcHub.resetConfig')}
          </Button>
          {dirty ? (
            <span className="text-xs text-orange-300">{t('rrcHub.unsavedChanges')}</span>
          ) : null}
        </div>

        <SettingsSection
          title={t('rrcHub.rooms.title')}
          description={t('rrcHub.rooms.description')}
        >
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                icon={<Plus aria-hidden size={14} />}
                disabled={busy}
                onClick={() => {
                  setRoomEditorError(null);
                  setRoomEditor({ row: emptyRrcHubRoomRow(), existing: false });
                }}
              >
                {t('rrcHub.rooms.add')}
              </Button>
            </div>
            {rooms.length === 0 ? (
              <p className="text-muted text-sm">{t('rrcHub.rooms.empty')}</p>
            ) : (
              <ul className="space-y-2">
                {rooms.map((room) => (
                  <li key={room.name} className="bg-app-bg border-ink-800 rounded border px-3 py-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <strong className="text-ink-100 text-sm">{room.name}</strong>
                      <code className="text-muted font-mono text-xs">{modeSummary(room, t)}</code>
                      <span className="text-muted text-xs">
                        {t('rrcHub.rooms.opsCount', { count: room.operators.length })}
                      </span>
                      <div className="ms-auto flex items-center gap-1">
                        <IconButton
                          aria-label={t('rrcHub.rooms.editAria', { name: room.name })}
                          icon={<Pencil aria-hidden size={14} />}
                          disabled={busy}
                          onClick={() => {
                            setRoomEditorError(null);
                            setRoomEditor({
                              row: { ...room },
                              existing: true,
                            });
                          }}
                        />
                        <IconButton
                          variant="danger"
                          aria-label={t('rrcHub.rooms.deleteAria', { name: room.name })}
                          icon={<Trash2 aria-hidden size={14} />}
                          disabled={busy}
                          onClick={() => {
                            setDeleteRoomName(room.name);
                          }}
                        />
                      </div>
                    </div>
                    {room.topic ? <p className="text-muted mt-1 text-xs">{room.topic}</p> : null}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </SettingsSection>

        <RrcHubModerationSection
          running={running}
          rooms={rooms}
          onPolicyChanged={syncModerationPolicyIntoDraft}
        />

        {activeRooms.length > 0 ? (
          <SettingsSection title={t('rrcHub.activeRooms.title')}>
            <ul className="space-y-2">
              {activeRooms.map((room) => (
                <li key={room.name}>
                  <div className="flex items-center gap-2 text-sm">
                    <Users aria-hidden size={14} className="text-muted" />
                    <span className="text-ink-200">{room.name}</span>
                    <span className="text-muted text-xs">
                      {t('rrcHub.activeRooms.memberCount', { members: room.member_count })}
                    </span>
                  </div>
                  {room.members.length > 0 ? (
                    <p className="text-muted truncate ps-5 font-mono text-xs">
                      {room.members
                        .map((member) => member.nickname ?? member.identity_hash ?? '?')
                        .join(', ')}
                    </p>
                  ) : null}
                </li>
              ))}
            </ul>
          </SettingsSection>
        ) : null}
      </div>

      {roomEditor ? (
        <RrcHubRoomDialog
          initial={roomEditor.row}
          existing={roomEditor.existing}
          busy={busy}
          error={roomEditorError ? t(asAppTranslationKey(roomEditorError)) : null}
          onSave={saveRoom}
          onCancel={() => {
            setRoomEditor(null);
            setRoomEditorError(null);
          }}
        />
      ) : null}

      {deleteRoomName ? (
        <ConfirmModal
          title={t('rrcHub.rooms.deleteTitle')}
          message={t('rrcHub.rooms.deleteConfirm', { name: deleteRoomName })}
          confirmLabel={t('rrcHub.rooms.deleteAction')}
          danger
          onConfirm={() => {
            deleteRoom(deleteRoomName);
          }}
          onCancel={() => {
            setDeleteRoomName(null);
          }}
        />
      ) : null}

      {confirmRegenerate ? (
        <ConfirmModal
          title={t('rrcHub.identity.regenerateTitle')}
          message={t('rrcHub.identity.regenerateConfirm')}
          confirmLabel={t('rrcHub.identity.regenerateAction')}
          danger
          onConfirm={regenerateIdentity}
          onCancel={() => {
            setConfirmRegenerate(false);
          }}
        />
      ) : null}
    </div>
  );
}

export default RrcHubPanel;
