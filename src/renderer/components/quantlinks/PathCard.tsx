// SPDX-FileCopyrightText: 2026 mesh-client contributors
// SPDX-License-Identifier: GPL-3.0-or-later
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  quantlinks,
  quantlinksAllows,
  quantlinksLabel,
  shortId,
} from '@/renderer/lib/quantlinksClient';
import type {
  QuantlinksEndpoint,
  QuantlinksGrant,
  QuantlinksPath,
} from '@/shared/quantlinks-types';

import {
  Action,
  Card,
  ErrorNotice,
  Field,
  ITEM,
  MUTED,
  Notice,
  type OnRefused,
  ROW,
  useAction,
} from './common';

export function PathCard({ grant, onRefused }: { grant: QuantlinksGrant; onRefused: OnRefused }) {
  const { t } = useTranslation();
  const { busy, error, run } = useAction(onRefused);
  const [endpoints, setEndpoints] = useState<QuantlinksEndpoint[] | null>(null);
  const [service, setService] = useState('');
  const [node, setNode] = useState('');
  const [path, setPath] = useState<QuantlinksPath | null>(null);
  if (!quantlinksAllows(grant, 'service-read')) return null;
  const rtt = (ms: number | null | undefined) =>
    typeof ms === 'number' ? ` · ${t('quantlinks.path.rtt', { ms })}` : '';
  const probe = (name: string, to: string) => {
    setPath(null);
    run(async () => {
      setPath(await quantlinks('probePath', to ? { service: name, node: to } : { service: name }));
    });
  };
  return (
    <Card title={t('quantlinks.path.title')}>
      <p>
        <span className={MUTED}>
          {grant.remote
            ? t('quantlinks.access.remote', { address: grant.remote })
            : t('quantlinks.access.local')}
          {' · '}
          {quantlinksLabel(t, 'carriers', ['ipc', 'quic'], grant.remote ? 'quic' : 'ipc')}
        </span>
      </p>
      {!endpoints ? (
        <Action
          label={t('quantlinks.path.check')}
          disabled={busy}
          onClick={() => {
            run(async () => {
              setEndpoints((await quantlinks('endpoints', {})).endpoints);
            });
          }}
        />
      ) : (
        <>
          {endpoints.length === 0 && <p className={MUTED}>{t('quantlinks.path.none')}</p>}
          {endpoints.map((endpoint) => (
            <div key={endpoint.serviceId} className="flex flex-wrap items-center gap-2 text-xs">
              <span className="flex-1">
                {endpoint.serviceId}{' '}
                {!endpoint.hosted && <span className={MUTED}>{t('quantlinks.path.idle')}</span>}
              </span>
              <Action
                context={endpoint.serviceId}
                label={t('quantlinks.path.check')}
                disabled={busy}
                onClick={() => {
                  probe(endpoint.serviceId, '');
                }}
              />
            </div>
          ))}
          <div className={ROW}>
            <Field label={t('quantlinks.path.service')} value={service} onChange={setService} />
            <Field label={t('quantlinks.path.to')} value={node} onChange={setNode} />
            <Action
              label={t('quantlinks.path.check')}
              disabled={busy || !service.trim()}
              onClick={() => {
                probe(service.trim(), node.trim());
              }}
            />
          </div>
        </>
      )}
      <ErrorNotice code={error} />
      {path && (
        <div className={ITEM} data-testid="quantlinks-path">
          <p className="text-ink-100 font-medium">
            {quantlinksLabel(t, 'scopes', ['local', 'remote', 'relayed'], path.scope)}
            {rtt(path.rtt_ms)}
          </p>
          <ol className="list-inside list-decimal">
            {path.legs.map((leg, index) => (
              <li key={String(index)}>
                {quantlinksLabel(
                  t,
                  'legs',
                  ['application-data', 'headless-relay', 'mesh'],
                  leg.kind,
                )}
                {' · '}
                {quantlinksLabel(
                  t,
                  'carriers',
                  ['ipc', 'quic', 'mesh-link', 'mesh-route', 'unknown'],
                  leg.transport,
                )}
                {rtt(leg.rtt_ms)}
                {leg.route && ` · ${t('quantlinks.path.hops', { hops: leg.route.hops })}`}
              </li>
            ))}
          </ol>
          {path.relays.length > 0 && (
            <p className={MUTED}>
              {t('quantlinks.path.relays', { relays: path.relays.map(shortId).join(', ') })}
            </p>
          )}
          {path.fast_path !== 'not-applicable' && (
            <p className={MUTED}>
              {quantlinksLabel(t, 'fast', ['absent', 'direct', 'relayed'], path.fast_path)}
            </p>
          )}
          {path.protection === 'end-to-end' && (
            <p className="text-green-400">{t('quantlinks.path.protected')}</p>
          )}
          {!path.usable && <Notice tone="error">{t('quantlinks.path.unusable')}</Notice>}
          {path.unknown_hops && <Notice tone="warn">{t('quantlinks.path.unknownHops')}</Notice>}
          {!path.complete && <Notice tone="warn">{t('quantlinks.path.incomplete')}</Notice>}
        </div>
      )}
    </Card>
  );
}
