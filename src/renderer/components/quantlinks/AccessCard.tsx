// SPDX-FileCopyrightText: 2026 mesh-client contributors
// SPDX-License-Identifier: GPL-3.0-or-later
import { useEffect, useEffectEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  formatDate,
  quantlinks,
  quantlinksAllows,
  quantlinksCall,
  quantlinksLabel,
  shortId,
} from '@/renderer/lib/quantlinksClient';
import { QUANTLINKS_PAIRING_POLL_MS } from '@/renderer/lib/timeConstants';
import {
  QUANTLINKS_PRESETS,
  type QuantlinksPairing,
  type QuantlinksPreset,
  type QuantlinksRule,
  type QuantlinksStatus,
} from '@/shared/quantlinks-types';

import { CopyButton } from '../ui/CopyButton';
import { FIELD_LABEL_CLASS, SELECT_BOX_SM_CLASS } from '../ui/formClasses';
import { Action, Card, ErrorNotice, Field, MUTED, Notice, ROW, useAction } from './common';

/** Owner options are pasted into a shell, so unusual mailboxes are not echoed. */
function ownerOptions(args: string[]): string {
  if (!args.every((arg) => /^[\w.:-]+$/.test(arg))) return '';
  return args.map((arg) => `--grant ${arg}`).join(' ');
}

function PresetPicker({
  initial,
  mailbox: suggested,
  showOptions,
  onRequest,
  disabled,
}: {
  initial: string;
  mailbox: string;
  showOptions: boolean;
  onRequest?: (preset: QuantlinksPreset, mailbox: string) => void;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const [preset, setPreset] = useState<QuantlinksPreset>(
    QUANTLINKS_PRESETS.find((name) => name === initial) ?? 'messaging',
  );
  const [mailbox, setMailbox] = useState(suggested);
  const [options, setOptions] = useState('');
  const scoped = mailbox.trim();
  useEffect(() => {
    if (!showOptions) return;
    let live = true;
    void quantlinksCall('preset', scoped ? { preset, mailbox: scoped } : { preset }).then(
      (result) => {
        if (live) setOptions(result.ok ? ownerOptions(result.value.arguments) : '');
      },
    );
    return () => {
      live = false;
    };
  }, [preset, scoped, showOptions]);
  return (
    <div className="space-y-2">
      <div className={ROW}>
        <label className="flex flex-col gap-1">
          <span className={FIELD_LABEL_CLASS}>{t('quantlinks.access.preset')}</span>
          <select
            aria-label={t('quantlinks.access.preset')}
            className={SELECT_BOX_SM_CLASS}
            value={preset}
            onChange={(event) => {
              setPreset(event.target.value as QuantlinksPreset);
            }}
          >
            {QUANTLINKS_PRESETS.map((name) => (
              <option key={name} value={name}>
                {quantlinksLabel(t, 'presets', QUANTLINKS_PRESETS, name)}
              </option>
            ))}
          </select>
        </label>
        {preset !== 'observe' && (
          <Field label={t('quantlinks.access.mailboxHint')} value={mailbox} onChange={setMailbox} />
        )}
        {onRequest && (
          <Action
            label={t('quantlinks.access.request')}
            disabled={disabled}
            onClick={() => {
              onRequest(preset, scoped);
            }}
          />
        )}
      </div>
      {showOptions && options && (
        <div>
          <p className={MUTED}>{t('quantlinks.access.giveToOwner')}</p>
          <div className="flex items-start gap-1">
            <code
              className="text-ink-200 min-w-0 flex-1 text-xs break-all select-all"
              data-testid="quantlinks-options"
            >
              {options}
            </code>
            <CopyButton size="sm" text={options} label={t('quantlinks.access.copy')} />
          </div>
        </div>
      )}
    </div>
  );
}

function Rules({ rules }: { rules: QuantlinksRule[] }) {
  const { t } = useTranslation();
  return (
    <ul className={`${MUTED} list-inside list-disc pt-1 font-mono`} data-testid="quantlinks-rules">
      {rules.map((rule) => (
        <li key={rule.capability}>
          {t('quantlinks.rules.entry', {
            capability: rule.capability,
            scope: rule.resources
              .map((r) => `${r.kind}:${r.id ? shortId(r.id) : t('quantlinks.rules.everywhere')}`)
              .join(', '),
          })}
        </li>
      ))}
    </ul>
  );
}

export function AccessCard({
  status,
  online,
  onStatus,
  onRefresh,
  onRequested,
}: {
  status: QuantlinksStatus;
  online: boolean | null;
  onStatus: (status: QuantlinksStatus) => void;
  onRefresh: () => void;
  onRequested: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { grant } = status;
  const [pairing, setPairing] = useState<QuantlinksPairing | null>(null);
  const [repairing, setRepairing] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  const usable = grant !== null && !grant.revoked && !grant.expired;
  const approved = useEffectEvent(onStatus);

  useEffect(() => {
    if (!pairing) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      const result = await quantlinksCall('pairPoll', {});
      if (!live) return;
      if (!result.ok) {
        setPairing(null);
        setRefusal(result.code);
      } else if (result.value.status) {
        setPairing(null);
        setRepairing(false);
        approved(result.value.status);
      } else {
        timer = setTimeout(() => void poll(), QUANTLINKS_PAIRING_POLL_MS);
      }
    };
    timer = setTimeout(() => void poll(), QUANTLINKS_PAIRING_POLL_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [pairing]);

  const begin = (method: 'pairLocal' | 'pairRemote') => {
    setRefusal(null);
    run(async () => {
      setPairing(await quantlinks(method, {}));
    });
  };

  return (
    <Card title={t('quantlinks.access.title')}>
      <ErrorNotice code={error ?? refusal} />
      {grant?.revoked && (
        <Notice tone="error">{t('quantlinks.access.revoked', { epoch: grant.epoch })}</Notice>
      )}
      {grant?.expired && !grant.revoked && (
        <Notice tone="warn">{t('quantlinks.access.expired')}</Notice>
      )}
      {usable && (
        <div className="space-y-2 text-xs">
          <div className="flex flex-wrap items-center gap-3">
            <span className={online ? 'text-green-400' : 'text-orange-300'} role="status">
              {online === null
                ? t('quantlinks.loading')
                : t(online ? 'quantlinks.access.online' : 'quantlinks.access.offline')}
            </span>
            <span title={grant.node}>
              {grant.remote
                ? t('quantlinks.access.remote', { address: grant.remote })
                : t('quantlinks.access.local')}
            </span>
            <span className={MUTED}>
              {t('quantlinks.access.expires', {
                date: formatDate(grant.expiresAt, i18n.language),
              })}
            </span>
            <Action label={t('quantlinks.refresh')} onClick={onRefresh} />
            {!repairing && (
              <Action
                variant="ghost"
                label={t('quantlinks.access.again')}
                onClick={() => {
                  setRepairing(true);
                }}
              />
            )}
          </div>
          <details>
            <summary className="cursor-pointer">{t('quantlinks.access.granted')}</summary>
            <Rules rules={grant.rules} />
            {online && quantlinksAllows(grant, 'access-request') && (
              <div className="space-y-2 pt-2">
                <PresetPicker
                  initial="manage"
                  mailbox={grant.mailbox ?? ''}
                  showOptions={false}
                  disabled={busy}
                  onRequest={(preset, mailbox) => {
                    run(async () => {
                      await quantlinks('requestPreset', mailbox ? { preset, mailbox } : { preset });
                      onRequested();
                    });
                  }}
                />
                <p className={MUTED}>{t('quantlinks.access.requestHint')}</p>
              </div>
            )}
          </details>
        </div>
      )}
      {(!usable || repairing) && (
        <PresetPicker
          initial="messaging"
          mailbox={status.identity.mailbox ?? ''}
          showOptions
          disabled={busy}
        />
      )}
      {pairing ? (
        <div className="rounded-control border-ink-700 space-y-1.5 border p-3 text-xs">
          <p role="status">{t('quantlinks.access.waiting')}</p>
          <p className="text-ink-100 font-mono text-lg" data-testid="quantlinks-sas">
            {pairing.sas}
          </p>
          <p className={MUTED}>{t('quantlinks.access.compare')}</p>
          <p className={`${MUTED} font-mono break-all`} data-testid="quantlinks-pairing-id">
            {pairing.id}
          </p>
          <Action
            label={t('quantlinks.cancel')}
            onClick={() => {
              setPairing(null);
              void quantlinksCall('pairCancel', {});
            }}
          />
        </div>
      ) : (
        (!usable || repairing) && (
          <>
            <div className={ROW}>
              <Action
                variant="primary"
                label={t('quantlinks.access.pairLocal')}
                disabled={busy}
                onClick={() => {
                  begin('pairLocal');
                }}
              />
              <Action
                label={t('quantlinks.access.pairRemote')}
                disabled={busy}
                onClick={() => {
                  begin('pairRemote');
                }}
              />
              {repairing && (
                <Action
                  variant="ghost"
                  label={t('quantlinks.cancel')}
                  onClick={() => {
                    setRepairing(false);
                  }}
                />
              )}
            </div>
            <p className={MUTED}>{t('quantlinks.access.remoteHint')}</p>
          </>
        )
      )}
    </Card>
  );
}
