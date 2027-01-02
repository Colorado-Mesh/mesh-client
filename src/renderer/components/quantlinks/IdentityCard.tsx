// SPDX-FileCopyrightText: 2026 mesh-client contributors
// SPDX-License-Identifier: GPL-3.0-or-later
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { quantlinks, quantlinksAllows } from '@/renderer/lib/quantlinksClient';
import type { QuantlinksGrant, QuantlinksIdentity } from '@/shared/quantlinks-types';

import { CopyButton } from '../ui/CopyButton';
import { TEXTAREA_BOX_SM_CLASS } from '../ui/formClasses';
import {
  Action,
  Card,
  DirectorySummary,
  ErrorNotice,
  Field,
  MUTED,
  Notice,
  type OnRefused,
  ROW,
  useAction,
} from './common';

export function IdentityCard({
  identity,
  grant,
  onIdentity,
  onRequested,
  onRefused,
}: {
  identity: QuantlinksIdentity;
  /** Usable grant, or null. */
  grant: QuantlinksGrant | null;
  onIdentity: (identity: QuantlinksIdentity) => void;
  onRequested: () => void;
  onRefused: OnRefused;
}) {
  const { t } = useTranslation();
  const { busy, error, run } = useAction(onRefused);
  const [device, setDevice] = useState(identity.deviceId ?? 'laptop');
  const [target, setTarget] = useState(identity.mailbox ?? grant?.mailbox ?? '');
  const [request, setRequest] = useState<string | null>(null);
  const [note, setNote] = useState<'submitted' | 'notPublished' | null>(null);
  const { directory } = identity;
  const canCheck = quantlinksAllows(grant, 'directory-resolve');

  const create = (save: boolean) => {
    run(async () => {
      const made = await quantlinks('enrollRequest', { deviceId: device.trim(), save });
      setRequest(made.request);
      onIdentity(made.identity);
    });
  };
  const check = () => {
    run(async () => {
      setNote(null);
      onIdentity(
        await quantlinks('enrollCheck', {
          target: directory ? (identity.mailbox ?? directory.identity) : target.trim(),
        }),
      );
    });
  };

  return (
    <Card title={t('quantlinks.identity.title')}>
      <ErrorNotice code={error} />
      {note === 'submitted' && <Notice tone="warn">{t('quantlinks.identity.submitted')}</Notice>}
      {note === 'notPublished' && (
        <Notice tone="warn">{t('quantlinks.identity.notPublished')}</Notice>
      )}
      {directory ? (
        <div className="space-y-2 text-xs" data-testid="quantlinks-identity">
          {identity.enrolled ? (
            <Notice tone="success">
              {t('quantlinks.identity.enrolled', { device: identity.deviceId })}
            </Notice>
          ) : (
            <Notice tone="warn">{t('quantlinks.identity.removed')}</Notice>
          )}
          <DirectorySummary directory={directory} />
        </div>
      ) : (
        <>
          <p className={MUTED}>{t('quantlinks.identity.intro')}</p>
          <div className={ROW}>
            <Field label={t('quantlinks.identity.device')} value={device} onChange={setDevice} />
            <Action
              label={t('quantlinks.identity.create')}
              disabled={busy || !device.trim()}
              onClick={() => {
                create(false);
              }}
            />
            <Action
              label={t('quantlinks.identity.save')}
              disabled={busy || !device.trim()}
              onClick={() => {
                create(true);
              }}
            />
          </div>
          {identity.fingerprint && (
            <div className="space-y-1.5 text-xs">
              <p className={MUTED}>{t('quantlinks.identity.steps')}</p>
              {request && (
                <div className="flex items-start gap-1">
                  <textarea
                    readOnly
                    rows={3}
                    aria-label={t('quantlinks.identity.copy')}
                    className={`${TEXTAREA_BOX_SM_CLASS} min-w-0 flex-1 font-mono`}
                    value={request}
                  />
                  <CopyButton size="sm" text={request} label={t('quantlinks.identity.copy')} />
                </div>
              )}
              <p className={MUTED}>{t('quantlinks.identity.fingerprint')}</p>
              <p
                className="text-ink-100 font-mono break-all select-all"
                data-testid="quantlinks-fingerprint"
              >
                {identity.fingerprint}
              </p>
            </div>
          )}
        </>
      )}
      <div className={ROW}>
        {canCheck && !directory && (
          <Field label={t('quantlinks.identity.target')} value={target} onChange={setTarget} />
        )}
        {canCheck && (
          <Action
            label={t('quantlinks.identity.check')}
            disabled={busy || (!directory && !target.trim())}
            onClick={check}
          />
        )}
        <Action
          label={t('quantlinks.identity.import')}
          disabled={busy}
          onClick={() => {
            run(async () => {
              setNote(null);
              const result = await quantlinks('enrollImport', {});
              onIdentity(result.identity);
              if (result.operation) {
                setNote('submitted');
                onRequested();
              } else if (result.published === false) {
                setNote('notPublished');
              }
            });
          }}
        />
        {directory && (
          <Action
            variant="ghost"
            label={t('quantlinks.identity.forget')}
            disabled={busy}
            onClick={() => {
              run(async () => {
                setNote(null);
                setRequest(null);
                onIdentity(await quantlinks('forgetIdentity', {}));
              });
            }}
          />
        )}
      </div>
    </Card>
  );
}
