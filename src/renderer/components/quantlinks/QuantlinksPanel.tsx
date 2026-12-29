// SPDX-FileCopyrightText: 2026 mesh-client contributors
// SPDX-License-Identifier: GPL-3.0-or-later
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { quantlinksCall } from '@/renderer/lib/quantlinksClient';
import type {
  QuantlinksIdentity,
  QuantlinksStatus,
  QuantlinksTransfer,
} from '@/shared/quantlinks-types';

import { AccessCard } from './AccessCard';
import { Action, ErrorNotice, MUTED, Notice } from './common';
import { FilesCard, SendCard, TransfersCard } from './FilesCards';
import { IdentityCard } from './IdentityCard';
import { ApprovalsCard, ResourcesCard } from './NodeCards';
import { PathCard } from './PathCard';

function withTransfer(all: QuantlinksTransfer[], next: QuantlinksTransfer, keep: boolean) {
  const held = all.some((item) => item.id === next.id);
  if (!held) return [next, ...all];
  return keep ? all : all.map((item) => (item.id === next.id ? next : item));
}

/** Scoped access to a quantlinks node through the local sidecar. */
export default function QuantlinksPanel() {
  const { t } = useTranslation();
  const [status, setStatus] = useState<QuantlinksStatus | null>(null);
  const [link, setLink] = useState<{ grant: string; online: boolean } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [transfers, setTransfers] = useState<QuantlinksTransfer[]>([]);
  const [round, setRound] = useState(0);
  const [requests, setRequests] = useState(0);
  const [preview, setPreview] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void (async () => {
      const first = await quantlinksCall('status', {});
      if (!live) return;
      if (!first.ok) {
        setStatus(null);
        setFailure(first.code);
        return;
      }
      setFailure(null);
      setStatus(first.value);
      const listed = await quantlinksCall('transfers', {});
      if (live && listed.ok) setTransfers(listed.value.transfers);
      const { grant } = first.value;
      if (!grant || grant.revoked || grant.expired) return;
      const reached = await quantlinksCall('connect', {});
      if (!live) return;
      if (reached.ok) setStatus(reached.value.status);
      setLink({ grant: grant.id, online: reached.ok && reached.value.online });
    })();
    return () => {
      live = false;
    };
  }, [round]);

  useEffect(
    () =>
      window.electronAPI.quantlinks.onEvent((update) => {
        if (update.event === 'transfer') {
          setTransfers((all) => withTransfer(all, update.data, false));
        } else if (update.event === 'revoked') {
          setPreview(null);
          setStatus((held) =>
            held?.grant
              ? { ...held, grant: { ...held.grant, revoked: true, epoch: update.data.epoch } }
              : held,
          );
        } else {
          setPreview(null);
          setStatus(null);
          setFailure('stopped');
        }
      }),
    [],
  );

  const refresh = useCallback(() => {
    setLink(null);
    setRound((n) => n + 1);
  }, []);
  const adopt = useCallback(
    (next: QuantlinksStatus) => {
      setPreview(null);
      setStatus(next);
      refresh();
    },
    [refresh],
  );
  const refused = useCallback(
    (code: string) => {
      if (code === 'revoked') refresh();
      else if (code === 'offline') setLink((held) => held && { ...held, online: false });
    },
    [refresh],
  );

  if (!status) {
    if (failure === 'missing') return <p className={MUTED}>{t('quantlinks.errors.missing')}</p>;
    if (!failure) return <Notice>{t('quantlinks.loading')}</Notice>;
    return (
      <div className="space-y-2">
        <ErrorNotice code={failure} />
        <Action label={t('quantlinks.refresh')} onClick={refresh} />
      </div>
    );
  }
  const { grant } = status;
  const usable = grant && !grant.revoked && !grant.expired ? grant : null;
  const online = usable && link?.grant === usable.id ? link.online : null;
  const live = online ? usable : null;
  const requested = () => {
    setRequests((n) => n + 1);
  };
  // Events usually arrive before the reply that started the transfer.
  const started = (next: QuantlinksTransfer) => {
    setTransfers((all) => withTransfer(all, next, true));
  };
  return (
    <div className="space-y-3" data-testid="quantlinks-panel">
      <AccessCard
        status={status}
        online={online}
        onStatus={adopt}
        onRefresh={refresh}
        onRequested={requested}
      />
      {live && (
        <ApprovalsCard
          key={`a-${live.id}`}
          revision={requests}
          onStatus={adopt}
          onRefused={refused}
        />
      )}
      <IdentityCard
        key={live?.id ?? 'none'}
        identity={status.identity}
        grant={live}
        onIdentity={(identity: QuantlinksIdentity) => {
          setStatus((held) => held && { ...held, identity });
        }}
        onRequested={requested}
        onRefused={refused}
      />
      <TransfersCard
        transfers={transfers}
        usable={usable !== null}
        onRemoved={(id) => {
          setTransfers((all) => all.filter((item) => item.id !== id));
        }}
        onRefused={refused}
      />
      {live && (
        <div key={`g-${live.id}`} className="space-y-3">
          <FilesCard
            grant={live}
            initial={status.identity.mailbox ?? live.mailbox ?? ''}
            previewId={preview}
            onPreview={setPreview}
            onTransfer={started}
            onRefused={refused}
          />
          <SendCard grant={live} onTransfer={started} onRefused={refused} />
          <ResourcesCard grant={live} onRequested={requested} onRefused={refused} />
          <PathCard grant={live} onRefused={refused} />
        </div>
      )}
    </div>
  );
}
