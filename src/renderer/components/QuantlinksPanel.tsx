// SPDX-FileCopyrightText: 2026 mesh-client contributors
// SPDX-License-Identifier: GPL-3.0-or-later
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  type QuantlinksObjectSummary,
  type QuantlinksPairingInfo,
  quantlinksProtectionLabel,
  type QuantlinksResourceSnapshot,
} from '@/shared/quantlinks-types';

const RESOURCE_LABEL_KEYS = {
  interface: 'quantlinks.resources.interface',
  radio: 'quantlinks.resources.radio',
  node: 'quantlinks.resources.node',
} as const;

/** Scoped quantlinks access: pairing, resource reads/edits, and object saving. */
export function QuantlinksPanel() {
  const { t } = useTranslation();
  const api = window.electronAPI.quantlinks;
  const [configured, setConfigured] = useState(false);
  const [pairing, setPairing] = useState<QuantlinksPairingInfo | null>(null);
  const [resources, setResources] = useState<QuantlinksResourceSnapshot[]>([]);
  const [objects, setObjects] = useState<QuantlinksObjectSummary[]>([]);
  const [mailbox, setMailbox] = useState('alice');
  const [error, setError] = useState<string | null>(null);
  const [savedPath, setSavedPath] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void api.status().then(
      (status) => {
        if (!cancelled) setConfigured(status.configured);
      },
      (err: unknown) => {
        if (!cancelled)
          setError(err instanceof Error ? err.message : t('quantlinks.errors.status'));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [api, t]);

  useEffect(() => {
    if (!pairing) return;
    const timer = window.setInterval(() => {
      void api
        .pairingPoll()
        .then((result) => {
          if (result.approved) {
            setPairing(null);
            setConfigured(true);
          }
        })
        .catch((err: unknown) => {
          setError(err instanceof Error ? err.message : t('quantlinks.errors.pairing'));
        });
    }, 1000);
    return () => {
      window.clearInterval(timer);
    };
  }, [api, pairing, t]);

  const chooseNode = async () => {
    setError(null);
    const result = await api.chooseNodeStateDir();
    if (!result.selected) return;
    setPairing(await api.pairingBegin('mesh-client'));
  };

  const listResources = async (kind: string) => {
    setError(null);
    try {
      setResources((await api.listResources(kind)).resources);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('quantlinks.errors.resources'));
      // catch-no-log-ok UI alert already displays the failure
    }
  };

  const toggleInterface = async (resource: QuantlinksResourceSnapshot) => {
    setError(null);
    try {
      const enabled = resource.desired.enabled === true;
      await api.applyChange({
        resource: resource.id,
        expectedRevision: resource.revision,
        set: { enabled: !enabled },
      });
      await listResources(resource.kind);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('quantlinks.errors.change'));
      // catch-no-log-ok UI alert already displays the failure
    }
  };

  const listObjects = async () => {
    setError(null);
    setSavedPath(null);
    try {
      setObjects((await api.listObjects(mailbox)).objects);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('quantlinks.errors.objects'));
      // catch-no-log-ok UI alert already displays the failure
    }
  };

  const saveObject = async (object: QuantlinksObjectSummary) => {
    setError(null);
    try {
      const result = await api.downloadSave({
        mailbox: object.recipient.mailbox,
        objectId: object.id,
      });
      if (result.saved) setSavedPath(result.destination ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('quantlinks.errors.download'));
      // catch-no-log-ok UI alert already displays the failure
    }
  };

  return (
    <section
      className="border-ink-700 space-y-4 rounded-lg border p-4"
      data-testid="quantlinks-panel"
    >
      <div>
        <h3 className="text-ink-100 text-sm font-medium">{t('quantlinks.title')}</h3>
        <p className="text-ink-400 text-xs">{t('quantlinks.subtitle')}</p>
      </div>
      {error && (
        <p className="text-xs text-red-400" role="alert">
          {error}
        </p>
      )}
      {!configured && !pairing && (
        <button
          type="button"
          className="rounded-control border-ink-600 border px-3 py-1 text-xs"
          onClick={() => void chooseNode()}
        >
          {t('quantlinks.chooseNode')}
        </button>
      )}
      {pairing && (
        <div className="rounded-control border-ink-700 space-y-1 border p-3 text-xs">
          <p>{t('quantlinks.pairingWaiting')}</p>
          <p className="font-mono text-lg" data-testid="quantlinks-sas">
            {pairing.sas}
          </p>
          <p className="text-ink-400">{t('quantlinks.compareSas')}</p>
        </div>
      )}
      {configured && (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2">
            {(['interface', 'radio', 'node'] as const).map((kind) => (
              <button
                key={kind}
                type="button"
                className="rounded-control border-ink-600 border px-2 py-1 text-xs"
                onClick={() => void listResources(kind)}
              >
                {t(RESOURCE_LABEL_KEYS[kind])}
              </button>
            ))}
          </div>
          {resources.map((resource) => (
            <div
              key={resource.id}
              className="rounded-control border-ink-700 flex items-center justify-between border p-2 text-xs"
            >
              <span>
                {resource.kind} {resource.id} (rev {resource.revision})
              </span>
              {resource.kind === 'interface' && (
                <button
                  type="button"
                  className="rounded-control border-ink-600 border px-2 py-1"
                  onClick={() => void toggleInterface(resource)}
                >
                  {resource.desired.enabled === true
                    ? t('quantlinks.disable')
                    : t('quantlinks.enable')}
                </button>
              )}
            </div>
          ))}
          <div className="flex gap-2">
            <input
              aria-label={t('quantlinks.mailbox')}
              className="rounded-control border-ink-600 bg-ink-900 border px-2 py-1 text-xs"
              value={mailbox}
              onChange={(event) => {
                setMailbox(event.target.value);
              }}
            />
            <button
              type="button"
              className="rounded-control border-ink-600 border px-2 py-1 text-xs"
              onClick={() => void listObjects()}
            >
              {t('quantlinks.listObjects')}
            </button>
          </div>
          {objects.map((object) => (
            <div
              key={object.id.join('.')}
              className="rounded-control border-ink-700 space-y-1 border p-2 text-xs"
            >
              <p>{quantlinksProtectionLabel(object.recipient.mode)}</p>
              <p className="text-ink-400">
                {t('quantlinks.sealedSize', { size: object.sealed_size })}
              </p>
              <button
                type="button"
                className="rounded-control border-ink-600 border px-2 py-1"
                onClick={() => void saveObject(object)}
              >
                {t('quantlinks.save')}
              </button>
            </div>
          ))}
          {savedPath && (
            <p className="text-xs text-green-400">{t('quantlinks.saved', { path: savedPath })}</p>
          )}
        </div>
      )}
    </section>
  );
}
