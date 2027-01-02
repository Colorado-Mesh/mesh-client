// SPDX-FileCopyrightText: 2026 mesh-client contributors
// SPDX-License-Identifier: GPL-3.0-or-later
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  formatDate,
  formatSize,
  quantlinks,
  quantlinksAllows,
  quantlinksLabel,
  shortId,
} from '@/renderer/lib/quantlinksClient';
import { mediaKind } from '@/renderer/lib/quantlinksMedia';
import type {
  QuantlinksCalls,
  QuantlinksDelivery,
  QuantlinksGrant,
  QuantlinksObject,
  QuantlinksObjectInfo,
  QuantlinksTransfer,
} from '@/shared/quantlinks-types';

import {
  Action,
  Card,
  DirectorySummary,
  ErrorNotice,
  Field,
  ITEM,
  MUTED,
  Notice,
  type OnRefused,
  Protection,
  ROW,
  useAction,
} from './common';
import { MediaPreview } from './MediaPreview';

const STATES = ['queued', 'running', 'paused', 'failed', 'done'];
const DELIVERY = ['queued', 'sending', 'delivered', 'unknown'];

export function FilesCard({
  grant,
  initial,
  previewId,
  onPreview,
  onTransfer,
  onRefused,
}: {
  grant: QuantlinksGrant;
  initial: string;
  previewId: string | null;
  onPreview: (id: string | null) => void;
  onTransfer: (transfer: QuantlinksTransfer) => void;
  onRefused: OnRefused;
}) {
  const { t, i18n } = useTranslation();
  const { busy, error, run } = useAction(onRefused);
  const [typed, setMailbox] = useState<string | null>(null);
  const mailbox = typed ?? initial;
  const [objects, setObjects] = useState<QuantlinksObject[] | null>(null);
  const [details, setDetails] = useState<Record<string, QuantlinksObjectInfo>>({});
  if (!quantlinksAllows(grant, 'object-list')) return null;
  const canRead = quantlinksAllows(grant, 'object-transfer');
  return (
    <Card title={t('quantlinks.files.title')}>
      <div className={ROW}>
        <Field label={t('quantlinks.mailbox')} value={mailbox} onChange={setMailbox} />
        <Action
          label={t('quantlinks.files.list')}
          disabled={busy || !mailbox.trim()}
          onClick={() => {
            run(async () => {
              setObjects((await quantlinks('listObjects', { mailbox: mailbox.trim() })).objects);
            });
          }}
        />
      </div>
      <ErrorNotice code={error} />
      {objects?.length === 0 && <p className={MUTED}>{t('quantlinks.files.empty')}</p>}
      {objects?.slice(0, 200).map((object) => {
        const ref = { objectId: object.id, mailbox: object.mailbox };
        const info = details[object.id];
        const summary = t('quantlinks.files.received', {
          date: formatDate(object.createdAt, i18n.language),
          size: formatSize(object.size, i18n.language),
        });
        const open = previewId === object.id;
        return (
          <div key={object.id} className={ITEM} data-testid="quantlinks-object">
            {info && <p className="text-ink-100 font-medium break-all">{info.filename}</p>}
            <p className={MUTED}>{summary}</p>
            <Protection mode={object.mode} />
            {info && (
              <p className={MUTED} title={info.sender}>
                {t('quantlinks.files.sender', { id: shortId(info.sender) })}
              </p>
            )}
            {canRead && (
              <div className={ROW}>
                {!info && (
                  <Action
                    context={summary}
                    label={t('quantlinks.files.details')}
                    disabled={busy}
                    onClick={() => {
                      run(async () => {
                        const found = await quantlinks('inspect', ref);
                        setDetails((all) => ({ ...all, [object.id]: found }));
                      });
                    }}
                  />
                )}
                {info && mediaKind(info.mediaType) && (
                  <Action
                    context={info.filename}
                    label={open ? t('quantlinks.close') : t('quantlinks.files.open')}
                    onClick={() => {
                      onPreview(open ? null : object.id);
                    }}
                  />
                )}
                <Action
                  context={info?.filename ?? summary}
                  label={t('quantlinks.files.save')}
                  disabled={busy}
                  onClick={() => {
                    run(async () => {
                      onTransfer(await quantlinks('download', ref));
                    });
                  }}
                />
              </div>
            )}
            {open && info && <MediaPreview {...ref} length={info.length} onRefused={onRefused} />}
          </div>
        );
      })}
    </Card>
  );
}

type Found = QuantlinksCalls['resolve']['result'] & { target: string };

export function SendCard({
  grant,
  onTransfer,
  onRefused,
}: {
  grant: QuantlinksGrant;
  onTransfer: (transfer: QuantlinksTransfer) => void;
  onRefused: OnRefused;
}) {
  const { t } = useTranslation();
  const { busy, error, run } = useAction(onRefused);
  const [target, setTarget] = useState('');
  const [node, setNode] = useState('');
  const [found, setFound] = useState<Found | null>(null);
  if (!quantlinksAllows(grant, 'object-send')) return null;
  return (
    <Card title={t('quantlinks.send.title')}>
      {quantlinksAllows(grant, 'directory-resolve') && (
        <>
          <div className={ROW}>
            <Field
              label={t('quantlinks.send.to')}
              value={target}
              onChange={(next) => {
                setTarget(next);
                setFound(null);
              }}
            />
            <Action
              label={t('quantlinks.send.lookUp')}
              disabled={busy || !target.trim()}
              onClick={() => {
                const asked = target.trim();
                setFound(null);
                run(async () => {
                  setFound({ ...(await quantlinks('resolve', { target: asked })), target: asked });
                });
              }}
            />
          </div>
          {found && (
            <div className={ITEM} data-testid="quantlinks-recipient">
              <DirectorySummary directory={found} />
              {found.destination && found.destination !== found.node && (
                <p className={MUTED}>
                  {t('quantlinks.send.via', { node: shortId(found.destination) })}
                </p>
              )}
              <div>
                <Protection mode="personal-endpoint" />
              </div>
              <Action
                variant="primary"
                label={t('quantlinks.send.choose')}
                disabled={busy || found.stale || found.devices.length === 0}
                onClick={() => {
                  run(async () => {
                    onTransfer(
                      await quantlinks('send', { target: found.target, identity: found.identity }),
                    );
                  });
                }}
              />
            </div>
          )}
        </>
      )}
      <details className="text-xs">
        <summary className="cursor-pointer">{t('quantlinks.send.service')}</summary>
        <div className="space-y-2 pt-2">
          <Protection mode="service-terminated" />
          <p className={MUTED}>{t('quantlinks.send.serviceHint')}</p>
          <div className={ROW}>
            <Field label={t('quantlinks.path.to')} value={node} onChange={setNode} />
            <Action
              variant="ghost"
              label={t('quantlinks.send.service')}
              disabled={busy}
              onClick={() => {
                run(async () => {
                  const to = node.trim();
                  onTransfer(await quantlinks('sendToService', to ? { node: to } : {}));
                });
              }}
            />
          </div>
        </div>
      </details>
      <ErrorNotice code={error} />
    </Card>
  );
}

export function TransfersCard({
  transfers,
  usable,
  onRemoved,
  onRefused,
}: {
  transfers: QuantlinksTransfer[];
  usable: boolean;
  onRemoved: (id: string) => void;
  onRefused: OnRefused;
}) {
  const { t, i18n } = useTranslation();
  const { busy, error, run } = useAction(onRefused);
  const [delivery, setDelivery] = useState<Record<string, QuantlinksDelivery>>({});
  if (transfers.length === 0) return null;
  const size = (bytes: number) => formatSize(bytes, i18n.language);
  return (
    <Card title={t('quantlinks.transfers.title')}>
      <ErrorNotice code={error} />
      {transfers.map((item) => {
        const { id, node } = item;
        const name = item.filename ?? shortId(item.objectId);
        const label =
          item.direction === 'upload'
            ? t('quantlinks.transfers.upload', { name })
            : t('quantlinks.transfers.download', { name });
        const active = item.state === 'queued' || item.state === 'running';
        const sent = delivery[id];
        const act = (action: () => Promise<unknown>) => () => {
          run(async () => {
            await action();
          });
        };
        return (
          <div
            key={id}
            className={ITEM}
            data-testid="quantlinks-transfer"
            data-state={item.state}
            data-resumed-from={item.resumedFrom}
          >
            <p className="text-ink-100 break-all">{label}</p>
            <progress
              aria-label={label}
              className="w-full"
              max={item.total || 1}
              value={item.done}
            />
            <p className={MUTED}>
              {quantlinksLabel(t, 'states', STATES, item.state)}
              {' · '}
              {t('quantlinks.transfers.progress', {
                done: size(item.done),
                total: size(item.total),
              })}
              {item.resumedFrom > 0 &&
                ` · ${t('quantlinks.transfers.resumed', { size: size(item.resumedFrom) })}`}
            </p>
            <div>
              <Protection mode={item.mode} />
            </div>
            {item.state === 'done' && item.destination && (
              <Notice tone="success">
                <span className="break-all">
                  {t('quantlinks.transfers.savedTo', { path: item.destination })}
                </span>
              </Notice>
            )}
            <ErrorNotice code={item.error} />
            {sent && (
              <Notice
                tone={sent.refusal ? 'warn' : sent.state === 'delivered' ? 'success' : 'info'}
              >
                {sent.refusal
                  ? t('quantlinks.delivery.refused', { reason: sent.refusal })
                  : quantlinksLabel(t, 'delivery', DELIVERY, sent.state)}
              </Notice>
            )}
            <div className={ROW}>
              {active && (
                <Action
                  context={name}
                  label={t('quantlinks.transfers.pause')}
                  onClick={act(() => quantlinks('pauseTransfer', { id }))}
                />
              )}
              {usable && (item.state === 'paused' || item.state === 'failed') && (
                <Action
                  context={name}
                  disabled={busy}
                  label={t('quantlinks.transfers.resume')}
                  onClick={act(() => quantlinks('resumeTransfer', { id }))}
                />
              )}
              {usable && node && item.state === 'done' && (
                <Action
                  context={name}
                  disabled={busy}
                  label={t('quantlinks.transfers.check')}
                  onClick={act(async () => {
                    const seen = await quantlinks('delivery', { node, objectId: item.objectId });
                    setDelivery((all) => ({ ...all, [id]: seen }));
                  })}
                />
              )}
              {!active && (
                <Action
                  variant="ghost"
                  context={name}
                  disabled={busy}
                  label={t('quantlinks.transfers.remove')}
                  onClick={act(async () => {
                    await quantlinks('discardTransfer', { id });
                    onRemoved(id);
                  })}
                />
              )}
            </div>
          </div>
        );
      })}
    </Card>
  );
}
