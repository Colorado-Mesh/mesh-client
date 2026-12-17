import { Plus, X } from 'lucide-react-motion';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useModalFocusTrap } from '@/renderer/hooks/useModalFocusTrap';
import { normalizeRrcHubHash } from '@/renderer/lib/rrc/rrcHubHash';
import type { RrcHubRoomRow } from '@/shared/rrcHub-types';

import { Button, IconButton } from '../ui/Button';
import { INPUT_BOX_SM_CLASS, INPUT_CLASS, TEXTAREA_CLASS } from '../ui/formClasses';
import { Switch } from '../ui/Switch';
import { RrcHubHashListEditor } from './RrcHubHashListEditor';

export type RrcHubRoomPatch = Partial<Omit<RrcHubRoomRow, 'name'>> & { name: string };

export interface RrcHubRoomDialogProps {
  initial: RrcHubRoomRow;
  existing: boolean;
  busy: boolean;
  error?: string | null;
  onSave: (patch: RrcHubRoomPatch) => void;
  onCancel: () => void;
}

export function emptyRrcHubRoomRow(): RrcHubRoomRow {
  return {
    name: '',
    founder: null,
    topic: null,
    moderated: false,
    invite_only: false,
    topic_ops_only: false,
    no_outside_msgs: false,
    private: false,
    key: null,
    operators: [],
    voiced: [],
    bans: [],
    invited: {},
    last_used_ts: null,
  };
}

export function RrcHubRoomDialog({
  initial,
  existing,
  busy,
  error: serverError = null,
  onSave,
  onCancel,
}: RrcHubRoomDialogProps) {
  const { t } = useTranslation();
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  useModalFocusTrap(dialogRef, onCancel);
  const [name, setName] = useState(initial.name);
  const [topic, setTopic] = useState(initial.topic ?? '');
  const [founder, setFounder] = useState(initial.founder ?? '');
  const [moderated, setModerated] = useState(initial.moderated);
  const [inviteOnly, setInviteOnly] = useState(initial.invite_only);
  const [topicOpsOnly, setTopicOpsOnly] = useState(initial.topic_ops_only);
  const [noOutsideMsgs, setNoOutsideMsgs] = useState(initial.no_outside_msgs);
  const [isPrivate, setIsPrivate] = useState(initial.private);
  const [key, setKey] = useState(initial.key ?? '');
  const [operators, setOperators] = useState(initial.operators);
  const [voiced, setVoiced] = useState(initial.voiced);
  const [bans, setBans] = useState(initial.bans);
  const [invited, setInvited] = useState(initial.invited);
  const [invitedTouched, setInvitedTouched] = useState(false);
  const [inviteHash, setInviteHash] = useState('');
  const [inviteMinutes, setInviteMinutes] = useState('15');
  const [error, setError] = useState<string | null>(null);
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));

  useEffect(() => {
    const update = () => {
      setNowSec(Math.floor(Date.now() / 1000));
    };
    const initial = window.setTimeout(update, 0);
    const timer = window.setInterval(update, 1000);
    return () => {
      window.clearTimeout(initial);
      window.clearInterval(timer);
    };
  }, []);

  const founderTrimmed = founder.trim();
  const founderNormalized = founderTrimmed ? normalizeRrcHubHash(founderTrimmed) : null;
  const founderInvalid = Boolean(founderTrimmed) && !founderNormalized;

  const addInvite = () => {
    const hash = normalizeRrcHubHash(inviteHash);
    const minutes = Number(inviteMinutes);
    if (!hash) {
      setError(t('rrcHub.errors.invalidIdentityHash'));
      return;
    }
    if (!Number.isFinite(minutes) || minutes <= 0) {
      setError(t('rrcHub.errors.inviteMinutesInvalid'));
      return;
    }
    const expiry = Date.now() / 1000 + minutes * 60;
    setInvited((prev) => ({ ...prev, [hash]: expiry }));
    setInvitedTouched(true);
    setInviteHash('');
    setError(null);
  };

  const submit = () => {
    if (!name.trim()) {
      setError(t('rrcHub.errors.roomNameRequired'));
      return;
    }
    if (founderInvalid) {
      setError(t('rrcHub.errors.invalidIdentityHash'));
      return;
    }
    const now = Date.now() / 1000;
    const cleanInvited = Object.fromEntries(
      Object.entries(invited).filter(([, expiry]) => Number.isFinite(expiry) && expiry > now),
    );
    const next: RrcHubRoomRow = {
      ...initial,
      name: name.trim().toLowerCase(),
      topic: topic.trim() || null,
      founder: founderNormalized,
      moderated,
      invite_only: inviteOnly,
      topic_ops_only: topicOpsOnly,
      no_outside_msgs: noOutsideMsgs,
      private: isPrivate,
      key: key.trim() || null,
      operators,
      voiced,
      bans,
      invited: cleanInvited,
    };
    const patch: RrcHubRoomPatch = { name: next.name };
    const fields = [
      'founder',
      'topic',
      'moderated',
      'invite_only',
      'topic_ops_only',
      'no_outside_msgs',
      'private',
      'key',
      'operators',
      'voiced',
      'bans',
    ] as const;
    for (const field of fields) {
      if (JSON.stringify(next[field]) !== JSON.stringify(initial[field])) {
        Object.assign(patch, { [field]: next[field] });
      }
    }
    if (invitedTouched && JSON.stringify(next.invited) !== JSON.stringify(initial.invited)) {
      patch.invited = next.invited;
    }
    onSave(patch);
  };

  const inviteEntries = useMemo(
    () => Object.entries(invited).sort(([a], [b]) => a.localeCompare(b)),
    [invited],
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3">
      <button
        type="button"
        aria-label={t('common.cancel')}
        className="absolute inset-0 bg-black/60"
        onClick={onCancel}
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="bg-deep-black border-secondary-dark shadow-level-3 relative flex max-h-screen w-full max-w-2xl flex-col gap-3 overflow-y-auto rounded-xl border p-4"
      >
        <h3 id={titleId} className="text-ink-100 text-base font-semibold">
          {existing
            ? t('rrcHub.roomDialog.editTitle', { name: initial.name })
            : t('rrcHub.roomDialog.newTitle')}
        </h3>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-muted text-xs">{t('rrcHub.roomDialog.name')}</span>
          <input
            type="text"
            value={name}
            disabled={existing || busy}
            onChange={(e) => {
              setName(e.target.value);
            }}
            aria-label={t('rrcHub.roomDialog.name')}
            className={INPUT_CLASS}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-muted text-xs">{t('rrcHub.roomDialog.topic')}</span>
          <textarea
            value={topic}
            rows={2}
            disabled={busy}
            onChange={(e) => {
              setTopic(e.target.value);
            }}
            aria-label={t('rrcHub.roomDialog.topic')}
            className={TEXTAREA_CLASS}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-muted text-xs">{t('rrcHub.roomDialog.founder')}</span>
          <input
            type="text"
            value={founder}
            disabled={busy}
            onChange={(e) => {
              setFounder(e.target.value);
            }}
            aria-label={t('rrcHub.roomDialog.founder')}
            placeholder={t('rrcHub.identityHashPlaceholder')}
            aria-invalid={founderInvalid ? true : undefined}
            className={`${INPUT_BOX_SM_CLASS} font-mono`}
          />
        </label>
        <div className="grid gap-2 sm:grid-cols-2">
          <Switch
            checked={moderated}
            onChange={setModerated}
            disabled={busy}
            label={t('rrcHub.roomDialog.moderated')}
            description={t('rrcHub.roomDialog.moderatedHint')}
          />
          <Switch
            checked={inviteOnly}
            onChange={setInviteOnly}
            disabled={busy}
            label={t('rrcHub.roomDialog.inviteOnly')}
            description={t('rrcHub.roomDialog.inviteOnlyHint')}
          />
          <Switch
            checked={topicOpsOnly}
            onChange={setTopicOpsOnly}
            disabled={busy}
            label={t('rrcHub.roomDialog.topicOpsOnly')}
            description={t('rrcHub.roomDialog.topicOpsOnlyHint')}
          />
          <Switch
            checked={noOutsideMsgs}
            onChange={setNoOutsideMsgs}
            disabled={busy}
            label={t('rrcHub.roomDialog.noOutsideMsgs')}
            description={t('rrcHub.roomDialog.noOutsideMsgsHint')}
          />
          <Switch
            checked={isPrivate}
            onChange={setIsPrivate}
            disabled={busy}
            label={t('rrcHub.roomDialog.private')}
            description={t('rrcHub.roomDialog.privateHint')}
          />
        </div>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-muted text-xs">{t('rrcHub.roomDialog.key')}</span>
          <input
            type="text"
            value={key}
            disabled={busy}
            onChange={(e) => {
              setKey(e.target.value);
            }}
            aria-label={t('rrcHub.roomDialog.key')}
            className={`${INPUT_BOX_SM_CLASS} font-mono`}
          />
        </label>
        <RrcHubHashListEditor
          label={t('rrcHub.roomDialog.operators')}
          values={operators}
          onChange={setOperators}
          inputId="rrc-hub-room-operators"
          disabled={busy}
        />
        <RrcHubHashListEditor
          label={t('rrcHub.roomDialog.voiced')}
          values={voiced}
          onChange={setVoiced}
          inputId="rrc-hub-room-voiced"
          disabled={busy}
        />
        <RrcHubHashListEditor
          label={t('rrcHub.roomDialog.bans')}
          values={bans}
          onChange={setBans}
          inputId="rrc-hub-room-bans"
          disabled={busy}
        />
        <div className="space-y-1.5">
          <span className="text-muted text-xs">{t('rrcHub.roomDialog.invites')}</span>
          <div className="flex flex-wrap gap-2">
            <input
              type="text"
              value={inviteHash}
              disabled={busy}
              onChange={(e) => {
                setInviteHash(e.target.value);
              }}
              placeholder={t('rrcHub.identityHashPlaceholder')}
              aria-label={t('rrcHub.roomDialog.inviteHash')}
              className={`${INPUT_BOX_SM_CLASS} min-w-0 flex-1 font-mono`}
            />
            <input
              type="number"
              min={1}
              value={inviteMinutes}
              disabled={busy}
              onChange={(e) => {
                setInviteMinutes(e.target.value);
              }}
              aria-label={t('rrcHub.roomDialog.inviteMinutes')}
              className={`${INPUT_BOX_SM_CLASS} w-24`}
            />
            <Button
              size="sm"
              variant="secondary"
              icon={<Plus aria-hidden size={14} />}
              disabled={busy}
              onClick={addInvite}
            >
              {t('rrcHub.add')}
            </Button>
          </div>
          {inviteEntries.length > 0 ? (
            <ul className="space-y-1">
              {inviteEntries.map(([hash, expiry]) => (
                <li
                  key={hash}
                  className="bg-app-bg border-ink-800 flex items-center gap-2 rounded border px-2 py-1"
                >
                  <code className="text-ink-300 min-w-0 flex-1 truncate font-mono text-xs">
                    {hash}
                  </code>
                  <span className="text-muted text-2xs shrink-0">
                    {t('rrcHub.roomDialog.inviteExpires', {
                      minutes: Math.max(0, Math.ceil((expiry - nowSec) / 60)),
                    })}
                  </span>
                  <IconButton
                    variant="danger"
                    size="sm"
                    icon={<X aria-hidden size={14} />}
                    disabled={busy}
                    aria-label={t('rrcHub.roomDialog.removeInviteAria', { hash })}
                    onClick={() => {
                      setInvited((prev) =>
                        Object.fromEntries(
                          Object.entries(prev).filter(([entryHash]) => entryHash !== hash),
                        ),
                      );
                      setInvitedTouched(true);
                    }}
                  />
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-muted text-xs">{t('rrcHub.none')}</p>
          )}
        </div>
        {error || serverError ? (
          <p className="text-sm text-red-400">{error ?? serverError}</p>
        ) : null}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" disabled={busy} onClick={onCancel}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" disabled={busy} onClick={submit}>
            {t('rrcHub.roomDialog.save')}
          </Button>
        </div>
      </div>
    </div>
  );
}
