import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import type { ConnectionType, MeshProtocol } from '@/renderer/lib/types';
import {
  describeWadameshCompanionLink,
  loadWadameshConsoleUrl,
  saveWadameshConsoleUrl,
  wadameshConsoleUrlToCompanionWs,
} from '@/renderer/lib/wadameshConsole';

import { asAppTranslationKey } from '../lib/i18nKeys';
import { INPUT_CLASS } from './ui/formClasses';

type ConsoleTab = 'dashboard' | 'mesh' | 'screen' | 'files' | 'settings';
const TABS: ConsoleTab[] = ['dashboard', 'mesh', 'screen', 'files', 'settings'];
const TAB_LABEL_KEYS: Record<ConsoleTab, string> = {
  dashboard: 'wadameshDevice.tab.dashboard',
  mesh: 'wadameshDevice.tab.mesh',
  screen: 'wadameshDevice.tab.screen',
  files: 'wadameshDevice.tab.files',
  settings: 'wadameshDevice.tab.settings',
};

interface ConsoleProbe {
  ok: boolean;
  url?: string;
  tabs?: Record<ConsoleTab, boolean>;
  error?: string;
}

export interface WadameshDeviceCardProps {
  protocol: MeshProtocol;
  connectionType: ConnectionType | null | undefined;
  address?: string | null;
  /** Connected radio's stable key (public key hex); keys the saved console address. */
  radioKey?: string | null;
  isConnected?: boolean;
  connecting?: boolean;
  onConnectCompanion?: (wsUrl: string) => Promise<void> | void;
}

/** WADAMESH-specific desktop bridge card: full companion link vs separate Wi-Fi web console. */
export function WadameshDeviceCard({
  protocol,
  connectionType,
  address,
  radioKey,
  isConnected = false,
  connecting = false,
  onConnectCompanion,
}: WadameshDeviceCardProps) {
  if (protocol !== 'meshcore') return null;
  const connectedAddress = isConnected ? address : undefined;
  const link = describeWadameshCompanionLink(connectionType, connectedAddress);
  const stableKey = radioKey?.trim() || null;
  return (
    <WadameshDeviceCardInner
      key={`${stableKey ?? ''}:${connectedAddress ?? ''}:${isConnected ? 'on' : 'off'}`}
      link={link}
      radioKey={stableKey}
      isConnected={isConnected}
      connecting={connecting}
      onConnectCompanion={onConnectCompanion}
    />
  );
}

function WadameshDeviceCardInner({
  link,
  radioKey,
  isConnected,
  connecting,
  onConnectCompanion,
}: {
  link: ReturnType<typeof describeWadameshCompanionLink>;
  radioKey: string | null;
  isConnected: boolean;
  connecting: boolean;
  onConnectCompanion?: (wsUrl: string) => Promise<void> | void;
}) {
  const { t } = useTranslation();
  const [consoleInput, setConsoleInput] = useState(
    () => link.consoleUrl ?? (radioKey ? loadWadameshConsoleUrl(radioKey) : ''),
  );
  const [probe, setProbe] = useState<ConsoleProbe | null>(null);
  const [probeInput, setProbeInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);
  const [compareOpen, setCompareOpen] = useState(false);
  const [connectError, setConnectError] = useState<string | null>(null);
  const probeSeqRef = useRef(0);

  const runProbe = useCallback(
    async (target: string, opts?: { automatic?: boolean }) => {
      const trimmed = target.trim();
      const seq = ++probeSeqRef.current;
      setProbe(null);
      setProbeInput('');
      if (!trimmed) {
        setProbe({ ok: false, error: t('wadameshDevice.enterConsoleAddress') });
        setProbeInput('');
        return;
      }
      setBusy(true);
      setOpenError(null);
      try {
        const result = await window.electronAPI.db.probeWadameshConsole(trimmed);
        if (probeSeqRef.current !== seq) return;
        const resolvedUrl = result.ok && result.url ? result.url : trimmed;
        setProbe(result);
        setProbeInput(resolvedUrl);
        if (result.ok && result.url) {
          const existingSaved = radioKey ? loadWadameshConsoleUrl(radioKey).trim() : '';
          const preserveHttpsOverride =
            opts?.automatic === true &&
            existingSaved.startsWith('https://') &&
            result.url.startsWith('http://');
          if (!preserveHttpsOverride) {
            saveWadameshConsoleUrl(radioKey, result.url);
          }
          setConsoleInput(result.url);
        }
      } catch (e: unknown) {
        if (probeSeqRef.current !== seq) return;
        console.debug('[WadameshDeviceCard] probe failed ' + errLikeToLogString(e));
        setProbe({ ok: false, error: t('wadameshDevice.probeFailed') });
        setProbeInput(trimmed);
      } finally {
        if (probeSeqRef.current === seq) setBusy(false);
      }
    },
    [radioKey, t],
  );

  // A WebSocket companion address already tells us where its HTTP console lives.
  const derivedConsoleUrl = isConnected ? link.consoleUrl : null;
  useEffect(() => {
    if (!derivedConsoleUrl) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      void runProbe(derivedConsoleUrl, { automatic: true });
    });
    return () => {
      cancelled = true;
      probeSeqRef.current += 1;
    };
  }, [derivedConsoleUrl, runProbe]);

  const activeProbe = probeInput === consoleInput.trim() ? probe : null;

  const openConsole = async (tab: ConsoleTab) => {
    const url = activeProbe?.url ?? consoleInput.trim();
    if (!url) return;
    setOpenError(null);
    try {
      const result = await window.electronAPI.db.openWadameshConsole(url, tab);
      if (!result.ok) setOpenError(result.error ?? t('wadameshDevice.openFailed'));
    } catch (e: unknown) {
      console.debug('[WadameshDeviceCard] open failed ' + errLikeToLogString(e));
      setOpenError(t('wadameshDevice.openFailed'));
    }
  };

  const linkLabelKey = !isConnected
    ? 'wadameshDevice.linkDisconnected'
    : link.kind === 'websocket'
      ? 'wadameshDevice.linkWebsocket'
      : link.kind === 'bluetooth'
        ? 'wadameshDevice.linkBluetooth'
        : link.kind === 'usb'
          ? 'wadameshDevice.linkUsb'
          : 'wadameshDevice.linkTcp';
  const linkDescriptionKey = !isConnected
    ? 'wadameshDevice.linkDisconnectedDetail'
    : link.kind === 'websocket'
      ? 'wadameshDevice.linkWebsocketDetail'
      : link.kind === 'bluetooth'
        ? 'wadameshDevice.linkBluetoothDetail'
        : link.kind === 'usb'
          ? 'wadameshDevice.linkUsbDetail'
          : 'wadameshDevice.linkTcpDetail';
  const tabs = activeProbe?.ok ? activeProbe.tabs : undefined;
  const consoleOff = activeProbe?.ok === true && !TABS.some((tab) => tabs?.[tab]);

  return (
    <section
      data-setting-anchor="connection.wadameshDevice"
      aria-label={t('wadameshDevice.heading')}
      className="bg-deep-black border-ink-800 space-y-3 rounded-xl border p-3 text-xs"
    >
      <div>
        <h2 className="text-ink-200 text-sm font-semibold">{t('wadameshDevice.heading')}</h2>
        <p className="text-muted mt-0.5">{t('wadameshDevice.intro')}</p>
      </div>

      <div className="grid gap-2 md:grid-cols-2">
        <div className="border-ink-800 rounded-control border p-2">
          <div className="text-muted text-2xs">{t('wadameshDevice.appLinkLabel')}</div>
          <div className="text-ink-100 mt-0.5 font-medium">{t(linkLabelKey)}</div>
          <p className="text-muted mt-0.5">{t(linkDescriptionKey)}</p>
        </div>
        <div className="border-ink-800 rounded-control border p-2">
          <div className="text-muted text-2xs">{t('wadameshDevice.consoleLabel')}</div>
          <p className="text-ink-300 mt-0.5">{t('wadameshDevice.consoleSeparate')}</p>
        </div>
      </div>

      <div className="space-y-1.5">
        <label htmlFor="wadamesh-console-url" className="text-ink-300 block font-medium">
          {t('wadameshDevice.consoleAddressLabel')}
        </label>
        <div className="flex flex-wrap gap-2">
          <input
            id="wadamesh-console-url"
            type="text"
            value={consoleInput}
            onChange={(e) => {
              probeSeqRef.current += 1;
              setConsoleInput(e.target.value);
              setProbe(null);
              setProbeInput('');
              setBusy(false);
            }}
            placeholder={t('wadameshDevice.consolePlaceholder')}
            className={`${INPUT_CLASS} min-w-[14rem] flex-1 font-mono`}
            autoComplete="off"
            aria-label={t('wadameshDevice.consoleAddressAria')}
          />
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              void runProbe(consoleInput);
            }}
            className="border-ink-700 text-ink-100 hover:bg-ink-800 rounded border px-3 py-1.5 disabled:opacity-50"
          >
            {busy ? t('wadameshDevice.checking') : t('wadameshDevice.check')}
          </button>
        </div>
        {!derivedConsoleUrl && <p className="text-muted">{t('wadameshDevice.consoleNeedsWifi')}</p>}
        {activeProbe && (
          <div role="status" className="text-ink-300">
            {activeProbe.ok
              ? consoleOff
                ? t('wadameshDevice.consoleOff')
                : t('wadameshDevice.consoleFound', {
                    url: activeProbe.url ?? consoleInput,
                  })
              : (activeProbe.error ?? t('wadameshDevice.probeFailed'))}
          </div>
        )}
        {openError && (
          <div role="alert" className="text-red-400">
            {openError}
          </div>
        )}
        {connectError && (
          <div role="alert" className="text-red-400">
            {connectError}
          </div>
        )}
        {(!isConnected || link.kind !== 'websocket') &&
          onConnectCompanion &&
          (() => {
            const wsUrl = wadameshConsoleUrlToCompanionWs(activeProbe?.url ?? consoleInput);
            if (!wsUrl) return null;
            const otherDeviceConnected = isConnected;
            return (
              <div className="border-ink-700 bg-ink-900/60 rounded-control border p-2">
                <p className="text-ink-200">{t('wadameshDevice.connectHint')}</p>
                {otherDeviceConnected && (
                  <p className="mt-1 text-orange-400" role="status">
                    {t('wadameshDevice.disconnectFirst')}
                  </p>
                )}
                <button
                  type="button"
                  disabled={connecting || busy}
                  onClick={() => {
                    if (otherDeviceConnected) {
                      setConnectError(t('wadameshDevice.disconnectFirst'));
                      return;
                    }
                    setConnectError(null);
                    void Promise.resolve(onConnectCompanion(wsUrl)).catch((e: unknown) => {
                      console.debug('[WadameshDeviceCard] connect failed ' + errLikeToLogString(e));
                      setConnectError(t('wadameshDevice.connectFailed'));
                    });
                  }}
                  className="bg-brand-green text-app-bg hover:bg-brand-green/90 mt-1.5 rounded px-3 py-1.5 font-medium disabled:opacity-50"
                >
                  {connecting
                    ? t('wadameshDevice.connecting')
                    : t('wadameshDevice.connectCompanion')}
                </button>
                <p className="text-muted text-2xs mt-1">
                  {t('wadameshDevice.connectNote', { url: wsUrl })}
                </p>
              </div>
            );
          })()}
        <p className="text-muted text-2xs">{t('wadameshDevice.consoleApprovalNote')}</p>
        {activeProbe?.ok && !consoleOff && (
          <div className="flex flex-wrap gap-1.5 pt-1">
            {TABS.filter((tab) => tabs?.[tab]).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => {
                  void openConsole(tab);
                }}
                className="border-ink-700 text-ink-100 hover:bg-ink-800 rounded border px-2.5 py-1.5"
              >
                {t(asAppTranslationKey(TAB_LABEL_KEYS[tab]))}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="border-ink-800 rounded-control border p-2">
        <button
          type="button"
          aria-expanded={compareOpen}
          onClick={() => {
            setCompareOpen((value) => !value);
          }}
          className="text-ink-300 w-full cursor-pointer text-left font-medium"
        >
          {t('wadameshDevice.compareHeading')}
        </button>
        {compareOpen && (
          <dl className="mt-2 space-y-2">
            <div>
              <dt className="text-ink-200 font-medium">
                {t('wadameshDevice.compareBluetoothTitle')}
              </dt>
              <dd className="text-muted">{t('wadameshDevice.compareBluetoothBody')}</dd>
            </div>
            <div>
              <dt className="text-ink-200 font-medium">{t('wadameshDevice.compareWifiTitle')}</dt>
              <dd className="text-muted">{t('wadameshDevice.compareWifiBody')}</dd>
            </div>
            <div>
              <dt className="text-ink-200 font-medium">
                {t('wadameshDevice.compareConsoleTitle')}
              </dt>
              <dd className="text-muted">{t('wadameshDevice.compareConsoleBody')}</dd>
            </div>
          </dl>
        )}
      </div>
    </section>
  );
}
