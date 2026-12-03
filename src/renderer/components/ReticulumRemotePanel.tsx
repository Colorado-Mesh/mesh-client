import { memo, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { RemoteSavedSection } from '@/renderer/components/remote/RemoteSavedSection';
import { RemoteSettingsSection } from '@/renderer/components/remote/RemoteSettingsSection';
import { RemoteShellSection } from '@/renderer/components/remote/RemoteShellSection';
import { RemoteTransferSection } from '@/renderer/components/remote/RemoteTransferSection';
import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import {
  loadRemoteSettings,
  type RemoteSettings,
  updateRemoteSettings,
} from '@/renderer/lib/remoteSettingsStorage';
import { isReticulumSidecarRunning } from '@/renderer/lib/reticulum/reticulumSidecarReads';
import { reconcileRncpListenerFromSidecar } from '@/renderer/lib/rncpListenerApply';
import { useReticulumInboundPolicyStore } from '@/renderer/stores/reticulumInboundPolicyStore';
import { useReticulumRemoteAddressStore } from '@/renderer/stores/reticulumRemoteAddressStore';
import { useReticulumTransferIntentStore } from '@/renderer/stores/reticulumTransferIntentStore';
import { useRncpTransferStore } from '@/renderer/stores/rncpTransferStore';
import { RETICULUM_REMOTE_DOCS_URL } from '@/shared/docsSite';

import { DocsSiteLink } from './ui/DocsSiteLink';
import { NOTICE_CLASS } from './ui/formClasses';

type RemoteSection = 'shell' | 'transfer' | 'saved' | 'settings';

const SECTIONS: RemoteSection[] = ['shell', 'transfer', 'saved', 'settings'];

export interface ReticulumRemotePanelProps {
  isActive: boolean;
}

/** Reticulum Remote tab: rnsh remote shell + rncp file transfer (Shell | Transfer | Saved | Settings). */
function ReticulumRemotePanel({ isActive }: Readonly<ReticulumRemotePanelProps>) {
  const { t } = useTranslation();

  const [section, setSection] = useState<RemoteSection>('shell');
  const [sidecarRunning, setSidecarRunning] = useState(false);
  const [settings, setSettings] = useState<RemoteSettings>(() => loadRemoteSettings());

  const hydrateAddresses = useReticulumRemoteAddressStore((s) => s.hydrate);
  const hydratePolicies = useReticulumInboundPolicyStore((s) => s.hydrate);
  const pendingOfferCount = useRncpTransferStore((s) => s.pendingOffers.size);
  const transferRequest = useReticulumTransferIntentStore((s) => s.request);
  // A peer-name transfer menu forces the Transfer section while its request is live.
  const activeSection: RemoteSection = transferRequest ? 'transfer' : section;
  const hasBeenActiveRef = useRef(false);

  // Release the intent only after this panel has been active, so an intent created while the
  // panel mounts hidden (or during StrictMode double-effects) survives until it can prefill.
  useEffect(() => {
    if (isActive) {
      hasBeenActiveRef.current = true;
      return;
    }
    if (!hasBeenActiveRef.current) return;
    const request = useReticulumTransferIntentStore.getState().request;
    if (request) useReticulumTransferIntentStore.getState().clear(request.nonce);
  }, [isActive]);

  // Switching protocols unmounts this panel; drop a live transfer intent with it.
  useEffect(
    () => () => {
      if (!hasBeenActiveRef.current) return;
      const request = useReticulumTransferIntentStore.getState().request;
      if (request) useReticulumTransferIntentStore.getState().clear(request.nonce);
    },
    [],
  );

  useEffect(() => {
    void hydrateAddresses();
    void hydratePolicies();
  }, [hydrateAddresses, hydratePolicies]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const running = await isReticulumSidecarRunning();
        if (!cancelled) setSidecarRunning(running);
      } catch (e) {
        console.debug('[ReticulumRemotePanel] sidecar status ' + errLikeToLogString(e));
      }
    })();
    const unsub = window.electronAPI.reticulum.onStatus((s) => {
      setSidecarRunning(s.running);
    });
    return () => {
      cancelled = true;
      unsub();
    };
  }, []);

  // Align localStorage inboundMode with the live sidecar listener after stack start /
  // restore so Ask cannot stick when setListener never succeeded this session.
  useEffect(() => {
    if (!sidecarRunning) return;
    let cancelled = false;
    void (async () => {
      try {
        const { settings: next } = await reconcileRncpListenerFromSidecar();
        if (!cancelled) setSettings(next);
      } catch (e) {
        console.debug('[ReticulumRemotePanel] rncp reconcile ' + errLikeToLogString(e));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [sidecarRunning]);

  const handleSettingsChange = (patch: Partial<RemoteSettings>) => {
    setSettings(updateRemoteSettings(patch));
  };

  return (
    <div data-panel-anchor="Remote" className="flex h-full min-w-0 flex-col">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <nav
          className="bg-deep-black border-ink-800 flex w-fit max-w-full flex-wrap gap-0.5 rounded-lg border p-0.75"
          aria-label={t('reticulumRemote.navAria')}
        >
          {SECTIONS.map((s) => (
            <button
              key={s}
              type="button"
              aria-pressed={activeSection === s}
              aria-label={t(`reticulumRemote.sections.${s}`)}
              onClick={() => {
                if (s !== 'transfer') {
                  const request = useReticulumTransferIntentStore.getState().request;
                  if (request) useReticulumTransferIntentStore.getState().clear(request.nonce);
                }
                setSection(s);
              }}
              className={`text-body relative flex h-7.5 items-center rounded-md px-2.5 font-medium transition-colors ${
                activeSection === s
                  ? 'bg-sidebar-active-bg text-ink-200'
                  : 'text-ink-300 hover:text-ink-100'
              }`}
            >
              {t(`reticulumRemote.sections.${s}`)}
              {s === 'transfer' && pendingOfferCount > 0 && (
                <span
                  className="text-2xs absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-orange-600 px-1 font-semibold text-white"
                  aria-label={t('reticulumRemote.transfer.pendingOffersBadgeAria', {
                    count: pendingOfferCount,
                  })}
                >
                  {pendingOfferCount}
                </span>
              )}
            </button>
          ))}
        </nav>
        <DocsSiteLink href={RETICULUM_REMOTE_DOCS_URL} />
      </div>

      {!sidecarRunning && (
        <div className={`${NOTICE_CLASS.warn} mb-3`}>{t('reticulumRemote.sidecarNotRunning')}</div>
      )}

      <div className="min-h-0 flex-1">
        {activeSection === 'shell' && (
          <RemoteShellSection
            sidecarRunning={sidecarRunning}
            settings={settings}
            isActive={isActive}
          />
        )}
        {activeSection === 'transfer' && (
          <RemoteTransferSection sidecarRunning={sidecarRunning} settings={settings} />
        )}
        {activeSection === 'saved' && <RemoteSavedSection />}
        {activeSection === 'settings' && (
          <RemoteSettingsSection
            sidecarRunning={sidecarRunning}
            settings={settings}
            onSettingsChange={handleSettingsChange}
          />
        )}
      </div>
    </div>
  );
}

export default memo(ReticulumRemotePanel);
