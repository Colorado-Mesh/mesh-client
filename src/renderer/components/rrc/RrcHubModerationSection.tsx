import { Ban, RefreshCw, Search, Shield, UserMinus, Users } from 'lucide-react-motion';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  clearRrcHubAudit,
  listRrcHubAudit,
  listRrcHubBans,
  listRrcHubPeople,
  moderateRrcHub,
  rrcHubErrorKey,
} from '@/renderer/lib/rrc/rrcHubHostApi';
import type {
  RrcHubAuditEntry,
  RrcHubBanRecord,
  RrcHubModerationRequest,
  RrcHubPerson,
  RrcHubRoomRow,
} from '@/shared/rrcHub-types';

import { asAppTranslationKey } from '../../lib/i18nKeys';
import { ConfirmModal } from '../ConfirmModal';
import { Button } from '../ui/Button';
import { INPUT_BOX_SM_CLASS, NOTICE_CLASS, SELECT_BOX_SM_CLASS } from '../ui/formClasses';
import { SettingsSection } from '../ui/SettingsSection';

const DURATION_OPTIONS = [
  { value: '', labelKey: 'rrcHub.moderation.durationPermanent' },
  { value: '3600', labelKey: 'rrcHub.moderation.duration1h' },
  { value: '86400', labelKey: 'rrcHub.moderation.duration24h' },
  { value: '604800', labelKey: 'rrcHub.moderation.duration7d' },
  { value: '2592000', labelKey: 'rrcHub.moderation.duration30d' },
] as const;

function formatRemaining(expiresAt: number | null, now: number, permanent: string): string {
  if (expiresAt == null) return permanent;
  const seconds = Math.max(0, Math.floor((expiresAt - now) / 1000));
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

export function RrcHubModerationSection({
  running,
  rooms,
  onPolicyChanged,
}: Readonly<{
  running: boolean;
  rooms: RrcHubRoomRow[];
  onPolicyChanged?: () => Promise<void> | void;
}>) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [people, setPeople] = useState<RrcHubPerson[]>([]);
  const [selectedHash, setSelectedHash] = useState<string | null>(null);
  const [selectedRoom, setSelectedRoom] = useState('');
  const [duration, setDuration] = useState('');
  const [reason, setReason] = useState('');
  const [bans, setBans] = useState<RrcHubBanRecord[]>([]);
  const [audit, setAudit] = useState<RrcHubAuditEntry[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [peopleError, setPeopleError] = useState<string | null>(null);
  const [bansError, setBansError] = useState<string | null>(null);
  const [auditError, setAuditError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmClearAudit, setConfirmClearAudit] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const peopleRequestRef = useRef(0);
  const auditRequestRef = useRef(0);

  const roomNames = useMemo(() => rooms.map((room) => room.name), [rooms]);
  const selected = useMemo(
    () => people.find((person) => person.identity_hash === selectedHash) ?? null,
    [people, selectedHash],
  );

  const loadPeople = useCallback(async () => {
    const requestId = peopleRequestRef.current + 1;
    peopleRequestRef.current = requestId;
    if (!running) {
      setPeople([]);
      setPeopleError(null);
      return;
    }
    const result = await listRrcHubPeople(query);
    if (requestId !== peopleRequestRef.current) return;
    if (result.ok && result.people) {
      setPeople(result.people);
      setPeopleError(null);
    } else {
      setPeopleError(rrcHubErrorKey(result.error, 'rrcHub.errors.peopleFailed'));
    }
  }, [query, running]);

  const refreshLists = useCallback(async () => {
    const auditRequestId = auditRequestRef.current + 1;
    auditRequestRef.current = auditRequestId;
    const [bansRes, auditRes] = await Promise.all([listRrcHubBans(), listRrcHubAudit()]);
    if (auditRequestId !== auditRequestRef.current) return;
    if (bansRes.ok && bansRes.bans) {
      setBans(bansRes.bans);
      setBansError(null);
    } else {
      setBansError(rrcHubErrorKey(bansRes.error, 'rrcHub.errors.bansFailed'));
    }
    if (auditRes.ok && auditRes.entries) {
      setAudit(auditRes.entries);
      setAuditError(null);
    } else {
      setAuditError(rrcHubErrorKey(auditRes.error, 'rrcHub.errors.auditFailed'));
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadPeople();
    }, 200);
    return () => {
      window.clearTimeout(timer);
    };
  }, [loadPeople]);

  useEffect(() => {
    const initialTimer = window.setTimeout(() => {
      void refreshLists();
      void loadPeople();
      if (!running) setPeople([]);
    }, 0);
    const timer = window.setInterval(() => {
      void refreshLists();
      void loadPeople();
      setNow(Date.now());
    }, 30000);
    return () => {
      window.clearTimeout(initialTimer);
      window.clearInterval(timer);
    };
  }, [loadPeople, refreshLists, running]);

  const moderate = async (request: RrcHubModerationRequest) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await moderateRrcHub(request);
      if (!result.ok) {
        setError(rrcHubErrorKey(result.error, 'rrcHub.errors.moderationFailed'));
        await Promise.all([refreshLists(), loadPeople(), onPolicyChanged?.()]);
        return;
      }
      auditRequestRef.current += 1;
      if (result.bans) {
        setBans(result.bans);
        setBansError(null);
      }
      setNotice(
        result.live_error
          ? t('rrcHub.moderation.liveWarning', { error: result.live_error })
          : result.audit_error
            ? t('rrcHub.moderation.auditWarning', { error: result.audit_error })
            : t('rrcHub.moderation.actionDone'),
      );
      await Promise.all([refreshLists(), loadPeople(), onPolicyChanged?.()]);
    } finally {
      setBusy(false);
    }
  };

  const doClearAudit = async () => {
    setConfirmClearAudit(false);
    setBusy(true);
    setError(null);
    auditRequestRef.current += 1;
    try {
      const result = await clearRrcHubAudit();
      if (!result.ok) {
        setError(rrcHubErrorKey(result.error, 'rrcHub.errors.auditClearFailed'));
        await refreshLists();
        return;
      }
      auditRequestRef.current += 1;
      setAudit([]);
      setAuditError(null);
      setNotice(t('rrcHub.moderation.auditCleared'));
    } finally {
      setBusy(false);
    }
  };

  const actionRequest = (action: string, room?: string | null): RrcHubModerationRequest => ({
    action,
    identity_hash: selected?.identity_hash ?? '',
    room: room ?? null,
    duration_seconds: duration ? Number(duration) : null,
    reason: reason.trim() ? reason.trim() : null,
  });

  return (
    <div className="space-y-4">
      <SettingsSection
        title={t('rrcHub.moderation.peopleTitle')}
        description={t('rrcHub.moderation.peopleDescription')}
      >
        <div className="space-y-3">
          <div className="flex items-center gap-2">
            <Search aria-hidden size={14} className="text-muted" />
            <input
              type="search"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
              }}
              placeholder={t('rrcHub.moderation.searchPlaceholder')}
              aria-label={t('rrcHub.moderation.searchAria')}
              className={`${INPUT_BOX_SM_CLASS} min-w-0 flex-1`}
            />
            <Button
              variant="secondary"
              size="sm"
              icon={<RefreshCw aria-hidden size={14} />}
              disabled={busy || !running}
              onClick={() => void Promise.all([refreshLists(), loadPeople()])}
            >
              {t('rrcHub.refresh')}
            </Button>
          </div>
          {error ? <p className={NOTICE_CLASS.error}>{t(asAppTranslationKey(error))}</p> : null}
          {peopleError ? (
            <p className={NOTICE_CLASS.error}>{t(asAppTranslationKey(peopleError))}</p>
          ) : null}
          {notice ? <p className={NOTICE_CLASS.info}>{notice}</p> : null}
          {!running ? (
            <p className="text-muted text-sm">{t('rrcHub.moderation.notRunning')}</p>
          ) : people.length === 0 ? (
            <p className="text-muted text-sm">{t('rrcHub.moderation.noPeople')}</p>
          ) : (
            <ul className="space-y-2">
              {people.map((person) => {
                const active = person.identity_hash === selectedHash;
                return (
                  <li
                    key={person.identity_hash}
                    className={`bg-app-bg rounded border px-3 py-2 ${active ? 'border-brand-green/60' : 'border-ink-800'}`}
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <Users aria-hidden size={14} className="text-muted" />
                      <strong className="text-ink-100 text-sm">
                        {person.nickname ?? t('rrcHub.moderation.unnamed')}
                      </strong>
                      <code className="text-muted text-xs">
                        {person.identity_hash.slice(0, 12)}
                      </code>
                      {person.server_operator ? (
                        <span className="rounded-badge text-2xs bg-indigo-800 px-1.5 py-0.5 text-white">
                          {t('rrcHub.moderation.serverOp')}
                        </span>
                      ) : null}
                      {person.session_count > 1 ? (
                        <span className="text-muted text-xs">
                          {t('rrcHub.moderation.sessions', { count: person.session_count })}
                        </span>
                      ) : null}
                      <Button
                        variant={active ? 'primary' : 'secondary'}
                        size="sm"
                        className="ms-auto"
                        aria-label={t('rrcHub.moderation.manageAria', {
                          name: person.nickname ?? person.identity_hash.slice(0, 12),
                        })}
                        onClick={() => {
                          setSelectedHash(active ? null : person.identity_hash);
                          setError(null);
                          setNotice(null);
                        }}
                      >
                        {t('rrcHub.moderation.manage')}
                      </Button>
                    </div>
                    {person.rooms.length > 0 ? (
                      <p className="text-muted mt-1 text-xs">{person.rooms.join(', ')}</p>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}

          {selected ? (
            <div
              role="group"
              aria-label={t('rrcHub.moderation.actionsAria', {
                name: selected.nickname ?? selected.identity_hash.slice(0, 12),
              })}
              className="border-ink-700 bg-app-bg space-y-3 rounded border p-3"
            >
              <div className="flex flex-wrap items-center gap-2">
                <Shield aria-hidden size={14} className="text-muted" />
                <strong className="text-ink-100 text-sm">
                  {selected.nickname ?? selected.identity_hash.slice(0, 12)}
                </strong>
                <code className="text-muted text-xs">{selected.identity_hash}</code>
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                <label className="text-muted text-xs">
                  {t('rrcHub.moderation.roomLabel')}
                  <select
                    value={selectedRoom}
                    onChange={(event) => {
                      setSelectedRoom(event.target.value);
                    }}
                    className={`${SELECT_BOX_SM_CLASS} mt-1 w-full`}
                    aria-label={t('rrcHub.moderation.roomLabel')}
                  >
                    <option value="">{t('rrcHub.moderation.chooseRoom')}</option>
                    {roomNames.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="text-muted text-xs">
                  {t('rrcHub.moderation.durationLabel')}
                  <select
                    value={duration}
                    onChange={(event) => {
                      setDuration(event.target.value);
                    }}
                    className={`${SELECT_BOX_SM_CLASS} mt-1 w-full`}
                    aria-label={t('rrcHub.moderation.durationLabel')}
                  >
                    {DURATION_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {t(option.labelKey)}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <label className="text-muted block text-xs">
                {t('rrcHub.moderation.reasonLabel')}
                <input
                  type="text"
                  value={reason}
                  maxLength={512}
                  onChange={(event) => {
                    setReason(event.target.value);
                  }}
                  placeholder={t('rrcHub.moderation.reasonPlaceholder')}
                  className={`${INPUT_BOX_SM_CLASS} mt-1 w-full`}
                  aria-label={t('rrcHub.moderation.reasonLabel')}
                />
              </label>
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={busy}
                  onClick={() =>
                    void moderate(
                      actionRequest(selected.server_operator ? 'hub_op_remove' : 'hub_op_add'),
                    )
                  }
                >
                  {selected.server_operator
                    ? t('rrcHub.moderation.removeServerOp')
                    : t('rrcHub.moderation.makeServerOp')}
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<UserMinus aria-hidden size={14} />}
                  disabled={busy}
                  onClick={() => void moderate(actionRequest('disconnect'))}
                >
                  {t('rrcHub.moderation.disconnect')}
                </Button>
                <Button
                  variant="danger"
                  size="sm"
                  icon={<Ban aria-hidden size={14} />}
                  disabled={busy}
                  onClick={() => void moderate(actionRequest('hub_ban_add'))}
                >
                  {t('rrcHub.moderation.banHub')}
                </Button>
              </div>
              <div className="border-ink-800 flex flex-wrap gap-2 border-t pt-3">
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={busy || !selectedRoom}
                  onClick={() => void moderate(actionRequest('room_op_add', selectedRoom))}
                >
                  {t('rrcHub.moderation.makeRoomOp')}
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={busy || !selectedRoom}
                  onClick={() => void moderate(actionRequest('room_op_remove', selectedRoom))}
                >
                  {t('rrcHub.moderation.removeRoomOp')}
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={busy || !selectedRoom}
                  onClick={() => void moderate(actionRequest('room_voice_add', selectedRoom))}
                >
                  {t('rrcHub.moderation.voice')}
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={busy || !selectedRoom}
                  onClick={() => void moderate(actionRequest('room_voice_remove', selectedRoom))}
                >
                  {t('rrcHub.moderation.devoice')}
                </Button>
                <Button
                  variant="danger"
                  size="sm"
                  disabled={busy || !selectedRoom}
                  onClick={() => void moderate(actionRequest('room_kick', selectedRoom))}
                >
                  {t('rrcHub.moderation.kick')}
                </Button>
                <Button
                  variant="danger"
                  size="sm"
                  disabled={busy || !selectedRoom}
                  onClick={() => void moderate(actionRequest('room_ban_add', selectedRoom))}
                >
                  {t('rrcHub.moderation.banRoom')}
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      </SettingsSection>

      <SettingsSection title={t('rrcHub.moderation.bansTitle')}>
        {bansError ? (
          <p className={NOTICE_CLASS.error}>{t(asAppTranslationKey(bansError))}</p>
        ) : null}
        {bans.length === 0 ? (
          <p className="text-muted text-sm">{t('rrcHub.moderation.noBans')}</p>
        ) : (
          <ul className="space-y-2">
            {bans.map((ban) => (
              <li
                key={`${ban.room ?? 'hub'}:${ban.identity_hash}`}
                className="bg-app-bg border-ink-800 flex flex-wrap items-center gap-2 rounded border px-3 py-2 text-xs"
              >
                <code className="text-ink-200">{ban.identity_hash.slice(0, 12)}</code>
                <span className="text-muted">
                  {ban.room
                    ? t('rrcHub.moderation.scopeRoom', { room: ban.room })
                    : t('rrcHub.moderation.scopeHub')}
                </span>
                <span className="text-muted">
                  {formatRemaining(
                    ban.expires_at_ms,
                    now,
                    t('rrcHub.moderation.durationPermanent'),
                  )}
                </span>
                {ban.reason ? <span className="text-ink-300">{ban.reason}</span> : null}
                <Button
                  variant="secondary"
                  size="sm"
                  className="ms-auto"
                  disabled={busy}
                  aria-label={t('rrcHub.moderation.unbanAria', {
                    hash: ban.identity_hash.slice(0, 12),
                  })}
                  onClick={() =>
                    void moderate({
                      action: ban.room ? 'room_ban_remove' : 'hub_ban_remove',
                      identity_hash: ban.identity_hash,
                      room: ban.room,
                    })
                  }
                >
                  {t('rrcHub.moderation.unban')}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </SettingsSection>

      <SettingsSection title={t('rrcHub.moderation.auditTitle')}>
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-muted text-xs">{t('rrcHub.moderation.auditDescription')}</p>
            <Button
              variant="danger"
              size="sm"
              className="ms-auto"
              disabled={busy || audit.length === 0}
              onClick={() => {
                setConfirmClearAudit(true);
              }}
            >
              {t('rrcHub.moderation.clearAudit')}
            </Button>
          </div>
          {auditError ? (
            <p className={NOTICE_CLASS.error}>{t(asAppTranslationKey(auditError))}</p>
          ) : null}
          {audit.length === 0 ? (
            <p className="text-muted text-sm">{t('rrcHub.moderation.noAudit')}</p>
          ) : (
            <ul className="space-y-1">
              {[...audit]
                .reverse()
                .slice(0, 100)
                .map((entry) => (
                  <li
                    key={entry.id}
                    className="bg-app-bg border-ink-800 rounded border px-2.5 py-1.5 text-xs"
                  >
                    <span className="text-ink-200">{entry.action}</span>{' '}
                    <code className="text-muted">{entry.target_hash?.slice(0, 12) ?? '—'}</code>
                    {entry.room ? <span className="text-muted"> {entry.room}</span> : null}
                    {entry.reason ? <span className="text-ink-300"> — {entry.reason}</span> : null}
                    <span className="text-muted ms-2">
                      {new Date(entry.timestamp_ms).toLocaleString()}
                    </span>
                  </li>
                ))}
            </ul>
          )}
        </div>
      </SettingsSection>

      {confirmClearAudit ? (
        <ConfirmModal
          title={t('rrcHub.moderation.clearAuditTitle')}
          message={t('rrcHub.moderation.clearAuditConfirm')}
          confirmLabel={t('rrcHub.moderation.clearAudit')}
          danger
          onConfirm={() => {
            void doClearAudit();
          }}
          onCancel={() => {
            setConfirmClearAudit(false);
          }}
        />
      ) : null}
    </div>
  );
}
