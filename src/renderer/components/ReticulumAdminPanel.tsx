/* eslint-disable react-hooks/set-state-in-effect */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import { DetailsChevron } from '@/renderer/lib/icons/detailsChevron';
import { useRadioProvider } from '@/renderer/lib/radio/providerFactory';
import {
  consumeReticulumAdminBluetoothFocus,
  peekReticulumAdminBluetoothFocusPending,
  subscribeReticulumAdminBluetoothFocus,
} from '@/renderer/lib/reticulum/reticulumAdminBluetoothFocus';
import { isReticulumUsbSerialRnodeInterface } from '@/renderer/lib/reticulum/reticulumRnodeTransport';
import { useReticulumSidecarApi } from '@/renderer/lib/reticulum/useReticulumSidecarApi';
import { RETICULUM_ADMIN_DOCS_URL } from '@/shared/docsSite';

import { ConfirmModal } from './ConfirmModal';
import { RNodeFlasherSection } from './flasher/RNodeFlasherSection';
import { QuantlinksSection } from './QuantlinksPanel';
import { useToast } from './Toast';
import { buttonClassName } from './ui/Button';
import { DocsSiteLink } from './ui/DocsSiteLink';

interface ReticulumInterfaceRow {
  id: string;
  type: string;
  enabled: boolean;
  serial_port?: string | null;
}

export interface ReticulumAdminPanelProps {
  connecting: boolean;
  onStartStack: () => Promise<void>;
}

/** Administration tab: RNode flasher and stack factory reset (danger zone). */
export function ReticulumAdminPanel({ connecting, onStartStack }: ReticulumAdminPanelProps) {
  const { t } = useTranslation();
  const { addToast } = useToast();
  const capabilities = useRadioProvider('reticulum');
  const { sidecarUiRunning, sidecarApiReady, refreshIdentity } = useReticulumSidecarApi({
    connecting,
    onStartStack,
  });

  const [interfaces, setInterfaces] = useState<ReticulumInterfaceRow[]>([]);
  const [showFactoryResetConfirm, setShowFactoryResetConfirm] = useState(false);
  const [resetInFlight, setResetInFlight] = useState(false);
  const [bluetoothFocusNonce, setBluetoothFocusNonce] = useState(0);
  const flasherDetailsRef = useRef<HTMLDetailsElement>(null);
  const bluetoothSectionRef = useRef<HTMLDivElement>(null);

  const refreshInterfaces = useCallback(async () => {
    if (!sidecarApiReady) return;
    try {
      const body = (await window.electronAPI.reticulum.proxyGet('/api/v1/interfaces')) as {
        interfaces?: ReticulumInterfaceRow[];
      };
      setInterfaces(body.interfaces ?? []);
    } catch (e) {
      console.debug('[ReticulumAdminPanel] interfaces ' + errLikeToLogString(e));
    }
  }, [sidecarApiReady]);

  useEffect(() => {
    if (!sidecarApiReady) {
      setInterfaces([]);
      return;
    }
    void refreshInterfaces();
  }, [sidecarApiReady, refreshInterfaces]);

  const applyBluetoothFocus = useCallback(() => {
    if (!consumeReticulumAdminBluetoothFocus()) return;
    if (flasherDetailsRef.current) {
      flasherDetailsRef.current.open = true;
    }
    setBluetoothFocusNonce((n) => n + 1);
    requestAnimationFrame(() => {
      bluetoothSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }, []);

  useEffect(() => {
    if (peekReticulumAdminBluetoothFocusPending()) {
      applyBluetoothFocus();
    }
    return subscribeReticulumAdminBluetoothFocus(() => {
      applyBluetoothFocus();
    });
  }, [applyBluetoothFocus]);

  const flasherPortBlocked =
    sidecarApiReady && interfaces.some((iface) => isReticulumUsbSerialRnodeInterface(iface));

  const handleFactoryReset = async () => {
    setResetInFlight(true);
    try {
      await window.electronAPI.reticulum.factoryReset();
      setShowFactoryResetConfirm(false);
      await refreshIdentity();
      await refreshInterfaces();
      addToast(
        t('radioPanel.actionCompleted', { name: t('adminPanel.reticulumFactoryReset.title') }),
        'success',
      );
    } catch (e) {
      addToast(t('radioPanel.actionFailed', { message: errLikeToLogString(e) }), 'error');
      console.warn('mcL0542 [ReticulumAdminPanel] factory reset ' + errLikeToLogString(e));
    } finally {
      setResetInFlight(false);
    }
  };

  return (
    <div data-panel-anchor="Admin" className="w-full space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-xl font-semibold text-red-400">{t('tabs.admin')}</h2>
        <DocsSiteLink href={RETICULUM_ADMIN_DOCS_URL} />
      </div>

      {!sidecarUiRunning && capabilities.hasRNodeFlasher ? (
        <div className="rounded-lg border border-green-700 bg-green-900/30 px-4 py-2 text-sm text-green-200">
          {t('flasher.stackStoppedHint')}
        </div>
      ) : null}

      {!sidecarUiRunning && !capabilities.hasRNodeFlasher ? (
        <div className="rounded-lg border border-orange-700 bg-orange-900/30 px-4 py-2 text-sm text-orange-300">
          {t('connectionPanel.reticulumIdentity.startStackFirst')}
        </div>
      ) : null}

      {capabilities.hasRNodeFlasher ? (
        <details
          ref={flasherDetailsRef}
          data-setting-anchor="admin.reticulumFlasher.rnodeFlasher"
          className="group rounded-lg border border-orange-900"
        >
          <summary className="hover:bg-ink-800 flex cursor-pointer items-center justify-between rounded-lg px-4 py-3 text-sm font-medium text-orange-400 transition-colors">
            <span>{t('flasher.title')}</span>
            <DetailsChevron />
          </summary>
          <div className="space-y-2 px-4 pb-4">
            <RNodeFlasherSection
              portBlocked={flasherPortBlocked}
              focusBluetoothNonce={bluetoothFocusNonce}
              bluetoothSectionRef={bluetoothSectionRef}
            />
          </div>
        </details>
      ) : null}

      <div className="space-y-3">
        <h3 className="text-sm font-medium text-red-400">{t('radioPanel.dangerZone')}</h3>
        <div
          data-setting-anchor="admin.reticulumDanger.factoryReset"
          className="space-y-2 rounded-lg border border-red-900 p-4"
        >
          <p className="text-xs text-red-400/80">{t('adminPanel.reticulumFactoryReset.hint')}</p>
          <p className="text-xs text-red-400/80">{t('radioPanel.dangerZonePermanent')}</p>
          <button
            type="button"
            disabled={!sidecarApiReady || resetInFlight}
            onClick={() => {
              setShowFactoryResetConfirm(true);
            }}
            className={buttonClassName('danger', 'md')}
          >
            {t('adminPanel.reticulumFactoryReset.button')}
          </button>
        </div>
      </div>

      {showFactoryResetConfirm ? (
        <ConfirmModal
          title={t('adminPanel.reticulumFactoryReset.confirmTitle')}
          message={t('adminPanel.reticulumFactoryReset.confirmBody')}
          confirmLabel={t('adminPanel.reticulumFactoryReset.confirm')}
          confirmDisabled={resetInFlight}
          onConfirm={() => {
            void handleFactoryReset();
          }}
          onCancel={() => {
            if (resetInFlight) return;
            setShowFactoryResetConfirm(false);
          }}
        />
      ) : null}

      <QuantlinksSection />
    </div>
  );
}

export default ReticulumAdminPanel;
