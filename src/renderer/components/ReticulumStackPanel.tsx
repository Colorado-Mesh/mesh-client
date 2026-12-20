import { Network, Play, Square } from 'lucide-react-motion';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useReticulumTcpInterfaceRecovery } from '@/renderer/hooks/useReticulumTcpInterfaceRecovery';
import { useReticulumTcpLinkQualityMap } from '@/renderer/hooks/useReticulumTcpLinkQualityMap';
import {
  isReticulumAutoResendOnAnnounceEnabled,
  setReticulumAutoResendOnAnnounceEnabled,
} from '@/renderer/lib/appSettingsStorage';
import type { ConnectionHeaderVariant } from '@/renderer/lib/connectionHeaderStatus';
import { registerTroubleshooterActions } from '@/renderer/lib/connectionTroubleshooterActions';
import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import { formatRelativeOrIsoDate } from '@/renderer/lib/formatRelativeOrIsoDate';
import { ICON_LG, ICON_MD } from '@/renderer/lib/icons/iconClass';
import {
  humanizeReticulumStackRestartError,
  restartReticulumStack,
} from '@/renderer/lib/reticulum/restartReticulumStack';
import {
  EMPTY_RETICULUM_INSTANCE_STATUS,
  fetchReticulumInstanceStatus,
  type ReticulumInstanceStatus,
} from '@/renderer/lib/reticulum/reticulumInstanceStatus';
import {
  collectReticulumInterfaceAlerts,
  collectReticulumLocalInterfaceConnecting,
  type ReticulumLocalInterfaceAlert,
} from '@/renderer/lib/reticulum/reticulumLocalInterfaceHealth';
import { resolveReticulumSelfHeaderLabel } from '@/renderer/lib/reticulum/reticulumSelfNodeLabel';
import { parseReticulumStackSettingsPayload } from '@/renderer/lib/reticulum/reticulumStackSettings';
import { useReticulumInterfaceSnapshot } from '@/renderer/lib/reticulum/useReticulumInterfaceSnapshot';
import { useReticulumSidecarApi } from '@/renderer/lib/reticulum/useReticulumSidecarApi';
import { troubleshootingDocsUrl } from '@/shared/docsSite';
import {
  RETICULUM_INTERFACE_ISSUE_ALERT_STALE_MS,
  type ReticulumSidecarEvent,
} from '@/shared/reticulum-types';

import {
  ConnectionStatusTiles,
  type ConnectionTakSummary,
} from './connection/ConnectionStatusTiles';
import { ConnectionErrorHelpBar } from './ConnectionErrorHelpBar';
import { ReticulumInterfacesPanel } from './reticulum/ReticulumInterfacesPanel';
import {
  type ReticulumSetupDestination,
  ReticulumSetupGuide,
} from './reticulum/ReticulumSetupGuide';
import { ReticulumLocalInterfaceAlertsBlock } from './ReticulumLocalInterfaceAlertsBlock';
import { ReticulumLocalInterfaceConnectingBlock } from './ReticulumLocalInterfaceConnectingBlock';
import { ReticulumRmapConnectionStatus } from './ReticulumRmapConnectionStatus';
import { ReticulumSharedInstanceConflictBanner } from './ReticulumSharedInstanceConflictBanner';
import { ReticulumSidecarIssueAlertsBlock } from './ReticulumSidecarIssueAlertsBlock';
import { Button } from './ui/Button';
import { DocsSiteLink } from './ui/DocsSiteLink';
import { CHECKBOX_CLASS, NOTICE_CLASS } from './ui/formClasses';
import { Panel } from './ui/Panel';

export interface ReticulumStackPanelProps {
  connecting: boolean;
  stackError?: string | null;
  onStartStack: () => Promise<void>;
  onStopStack: () => Promise<void>;
  onOpenReticulumRmapSettings?: () => void;
  onOpenAppGpsSettings?: () => void;
  /** Open Admin → Bluetooth (USB Clear paired / Start pairing) for BLE bond recovery. */
  onOpenAdminBluetooth?: () => void;
  onOpenSetupDestination?: (destination: ReticulumSetupDestination) => boolean;
  /** TAK server summary for the link tiles. */
  tak?: ConnectionTakSummary;
  /** False when parked off-tab or off-protocol; pauses background interface/TCP/BLE polls. */
  isActive?: boolean;
}

/** Connection tab: stack lifecycle, interface CRUD, and local interface health. */
export const ReticulumStackPanel = memo(function ReticulumStackPanel({
  connecting,
  stackError,
  onStartStack,
  onStopStack,
  onOpenReticulumRmapSettings,
  onOpenAppGpsSettings,
  onOpenAdminBluetooth,
  onOpenSetupDestination,
  tak,
  isActive = true,
}: ReticulumStackPanelProps) {
  const { t } = useTranslation();
  const [restartError, setRestartError] = useState<string | null>(null);
  const interfaceControlsRef = useRef<HTMLDivElement>(null);
  const [shareInstanceSetting, setShareInstanceSetting] = useState(false);
  const sidecarEventRef = useRef<(evt: ReticulumSidecarEvent) => void>(() => {});
  const handleSidecarEventBridge = useCallback((evt: ReticulumSidecarEvent) => {
    sidecarEventRef.current(evt);
  }, []);

  const {
    sidecarStatus,
    sidecarUiRunning,
    sidecarApiReady,
    identity,
    autoStart,
    handleAutoStartChange,
    notifyManualStackStop,
    notifyManualStackStart,
    applySidecarStatus,
    refreshSidecarStatus,
    refreshIdentity,
  } = useReticulumSidecarApi({
    connecting,
    onStartStack,
    // Autostart is owned by ReticulumStackAutostartCoordinator (always mounted).
    enableAutostart: false,
    onEvent: handleSidecarEventBridge,
  });

  const [autoResendOnAnnounce, setAutoResendOnAnnounce] = useState(
    isReticulumAutoResendOnAnnounceEnabled,
  );

  const {
    interfaces,
    interfacesHydrated,
    serialPorts,
    serialPortPaths,
    effectivePrimaryLocalSerialInterfaceId,
    healthOptions,
    refresh,
    beginBleConnectGrace,
    handleSidecarEvent,
  } = useReticulumInterfaceSnapshot({
    sidecarRunning: sidecarUiRunning,
    pollActive: sidecarUiRunning && isActive,
  });

  useEffect(() => {
    sidecarEventRef.current = handleSidecarEvent;
  }, [handleSidecarEvent]);

  const enabledInterfaceNames = useMemo(
    () =>
      interfaces
        .filter((row) => row.enabled)
        .map((row) => row.name)
        .sort((a, b) => a.localeCompare(b)),
    [interfaces],
  );
  const enabledInterfaceNamesKey = enabledInterfaceNames.join('\0');
  const enabledInterfaceNamesRef = useRef(enabledInterfaceNames);
  const syncScopeSeqRef = useRef(0);

  useEffect(() => {
    enabledInterfaceNamesRef.current = enabledInterfaceNames;
  }, [enabledInterfaceNames]);

  useEffect(() => {
    if (!sidecarApiReady || !sidecarUiRunning || !interfacesHydrated) return;
    // Avoid sticky empty scope on a first empty hydrate race before config rows arrive.
    // Once any interface row exists, empty enabled-names (all disabled) is intentional.
    if (enabledInterfaceNames.length === 0 && interfaces.length === 0) return;
    const seq = ++syncScopeSeqRef.current;
    const names = enabledInterfaceNamesRef.current;
    let cancelled = false;
    void window.electronAPI.reticulum
      .syncInterfaceIssueScope(names)
      .then((status) => {
        if (cancelled || seq !== syncScopeSeqRef.current) return;
        applySidecarStatus(status);
      })
      .catch((e: unknown) => {
        console.debug('[ReticulumStackPanel] syncInterfaceIssueScope ' + errLikeToLogString(e));
        if (!cancelled && seq === syncScopeSeqRef.current) void refreshSidecarStatus();
      });
    return () => {
      cancelled = true;
    };
  }, [
    enabledInterfaceNamesKey,
    enabledInterfaceNames.length,
    interfaces.length,
    interfacesHydrated,
    sidecarApiReady,
    sidecarUiRunning,
    applySidecarStatus,
    refreshSidecarStatus,
  ]);

  const issueAlertLastAtMs = sidecarStatus.interfaceIssueAlert?.lastAtMs ?? null;

  useEffect(() => {
    if (!sidecarApiReady || !sidecarUiRunning || issueAlertLastAtMs == null) return;
    // Align with tracker prune (`now - atMs > STALE`): fire one ms after the boundary.
    const remainingMs =
      issueAlertLastAtMs + RETICULUM_INTERFACE_ISSUE_ALERT_STALE_MS + 1 - Date.now();
    if (remainingMs <= 0) {
      void refreshSidecarStatus();
      return;
    }
    const timer = window.setTimeout(() => {
      void refreshSidecarStatus();
    }, remainingMs);
    return () => {
      window.clearTimeout(timer);
    };
  }, [sidecarApiReady, sidecarUiRunning, issueAlertLastAtMs, refreshSidecarStatus]);

  useEffect(() => {
    if (!sidecarApiReady || !sidecarUiRunning) return;
    let cancelled = false;
    void window.electronAPI.reticulum
      .proxyGet('/api/v1/stack/settings')
      .then((raw) => {
        if (cancelled) return;
        setShareInstanceSetting(parseReticulumStackSettingsPayload(raw).share_instance);
      })
      .catch((e: unknown) => {
        if (!cancelled) {
          console.debug('[ReticulumStackPanel] stack settings ' + errLikeToLogString(e));
          setShareInstanceSetting(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [sidecarApiReady, sidecarUiRunning]);

  const shareInstanceEnabled = sidecarApiReady && sidecarUiRunning && shareInstanceSetting;

  const [fetchedInstanceStatus, setInstanceStatus] = useState<ReticulumInstanceStatus>(
    EMPTY_RETICULUM_INSTANCE_STATUS,
  );
  const instanceStatusLive = sidecarApiReady && sidecarUiRunning && !connecting;
  const instanceStatus = instanceStatusLive
    ? fetchedInstanceStatus
    : EMPTY_RETICULUM_INSTANCE_STATUS;
  useEffect(() => {
    if (!instanceStatusLive) return;
    let cancelled = false;
    void fetchReticulumInstanceStatus()
      .then((status) => {
        if (!cancelled) setInstanceStatus(status);
      })
      .catch((e: unknown) => {
        console.debug('[ReticulumStackPanel] instance status ' + errLikeToLogString(e));
      });
    return () => {
      cancelled = true;
    };
  }, [instanceStatusLive]);

  const localAlerts = useMemo(
    (): ReticulumLocalInterfaceAlert[] =>
      collectReticulumInterfaceAlerts(interfaces, serialPortPaths, {
        ...healthOptions,
        stackFastFlapSuspected: sidecarStatus.stackFastFlapSuspected === true,
      }),
    [interfaces, serialPortPaths, healthOptions, sidecarStatus.stackFastFlapSuspected],
  );
  const connectingInterfaces = useMemo(
    () => collectReticulumLocalInterfaceConnecting(interfaces, serialPortPaths, healthOptions),
    [interfaces, serialPortPaths, healthOptions],
  );

  const handleRestartStack = useCallback(async () => {
    setRestartError(null);
    const result = await restartReticulumStack({
      onBeginBleConnectGrace: beginBleConnectGrace,
      onRefresh: refresh,
      logTag: 'ReticulumStackPanel',
    });
    if (result.ok && !result.restarted && result.unavailable) {
      setRestartError(t('connectionPanel.reticulumInterfaces.restartStackUnavailable'));
      return;
    }
    if (!result.ok) {
      setRestartError(humanizeReticulumStackRestartError(result.message, t));
    }
  }, [beginBleConnectGrace, refresh, t]);

  // Troubleshooter "Restart Reticulum stack" reuses the soft restart (LoRa GATT stays up).
  useEffect(
    () =>
      registerTroubleshooterActions('reticulum', {
        restart_reticulum_stack: handleRestartStack,
      }),
    [handleRestartStack],
  );

  const tcpRttById = useReticulumTcpLinkQualityMap(interfaces, sidecarApiReady, isActive);
  useReticulumTcpInterfaceRecovery({
    interfaces,
    rttById: tcpRttById,
    sidecarReady: sidecarApiReady && isActive,
    connecting,
    interfaceIssueAlert: sidecarStatus.interfaceIssueAlert,
    stackFastFlapSuspected: sidecarStatus.stackFastFlapSuspected === true,
    onRecover: handleRestartStack,
  });

  // A failed restart is only actionable while the stack is down; once it is running again
  // (later restart, Start, or auto-recovery) the old failure is stale.
  const stackReady = sidecarUiRunning && !connecting;
  const [prevStackReady, setPrevStackReady] = useState(stackReady);
  if (prevStackReady !== stackReady) {
    setPrevStackReady(stackReady);
    if (stackReady && restartError) {
      setRestartError(null);
    }
  }

  const stackStatusIdentityLabel = resolveReticulumSelfHeaderLabel({
    identityDisplayName: identity?.display_name,
    lxmfHash: identity?.lxmf_hash ?? null,
  });

  let stackVariant: ConnectionHeaderVariant = 'idle';
  let stackStatusText = t('connectionPanel.tiles.stopped');
  if (sidecarUiRunning) {
    stackVariant = 'ok';
    stackStatusText = t('connectionPanel.tiles.running');
  } else if (connecting) {
    stackVariant = 'warn';
    stackStatusText = t('app.deviceStatus.connecting');
  }
  const stackStatusDetail =
    sidecarUiRunning && stackStatusIdentityLabel
      ? t('connectionPanel.reticulumStackRunningAs', { name: stackStatusIdentityLabel })
      : undefined;

  return (
    <div className="space-y-4">
      <ConnectionStatusTiles
        link={{
          label: t('connectionPanel.tiles.stack'),
          icon: <Network aria-hidden className={ICON_LG} size={20} />,
          status: stackStatusText,
          variant: stackVariant,
          detail: stackStatusDetail,
        }}
        tak={tak}
      />
      <ReticulumSetupGuide
        running={sidecarUiRunning}
        apiReady={sidecarApiReady}
        connecting={connecting}
        identity={identity}
        selfHostsSharedInstance={instanceStatus.instanceMode === 'shared'}
        onStart={async () => {
          notifyManualStackStart();
          await onStartStack();
          await refreshSidecarStatus();
          await refreshIdentity();
        }}
        onRestart={async () => {
          const result = await restartReticulumStack({
            onRefresh: refresh,
            onBeginBleConnectGrace: beginBleConnectGrace,
          });
          if (!result.ok) throw new Error(humanizeReticulumStackRestartError(result.message, t));
          if (!result.restarted)
            throw new Error(t('connectionPanel.reticulumInterfaces.restartStackUnavailable'));
          await refreshSidecarStatus();
        }}
        onRefreshIdentity={refreshIdentity}
        onNavigate={onOpenSetupDestination}
        onShowInterfaces={() => {
          interfaceControlsRef.current?.scrollIntoView({ block: 'start' });
          interfaceControlsRef.current?.focus({ preventScroll: true });
        }}
      />
      <Panel
        anchorId="connection.reticulumStack.startStop"
        title={t('connectionPanel.reticulumStackTitle')}
        actions={
          <>
            <DocsSiteLink
              href={troubleshootingDocsUrl('reticulum')}
              labelKey="diagnosticsPanel.docsLink"
              className="hover:text-bright-green text-muted text-xs transition-colors"
            />
            {sidecarUiRunning ? (
              <Button
                variant="danger"
                size="sm"
                icon={<Square aria-hidden className={ICON_MD} size={16} />}
                aria-label={t('connectionPanel.reticulumStopStack')}
                disabled={connecting}
                onClick={() => {
                  notifyManualStackStop();
                  void (async () => {
                    await onStopStack();
                    await refreshSidecarStatus();
                  })().catch((e: unknown) => {
                    console.warn(
                      'mcL0604 [ReticulumStackPanel] stop stack failed ' +
                        (e instanceof Error ? e.message : String(e)),
                    );
                  });
                }}
              >
                {t('connectionPanel.reticulumStopStack')}
              </Button>
            ) : (
              <Button
                variant="primary"
                size="sm"
                icon={<Play aria-hidden className={ICON_MD} size={16} />}
                aria-label={t('connectionPanel.reticulumStartStack')}
                disabled={connecting}
                onClick={() => {
                  notifyManualStackStart();
                  void onStartStack().catch((e: unknown) => {
                    console.debug(
                      '[ReticulumStackPanel] start stack failed ' + errLikeToLogString(e),
                    );
                  });
                }}
              >
                {connecting
                  ? t('connectionPanel.connecting')
                  : t('connectionPanel.reticulumStartStack')}
              </Button>
            )}
          </>
        }
      >
        <div className="space-y-4">
          <p className="text-muted text-xs">{t('connectionPanel.reticulumStackHint')}</p>
          {stackError ? (
            <div className={NOTICE_CLASS.error} role="alert">
              <p>{stackError}</p>
              <ConnectionErrorHelpBar helpTopicId="log:reticulum-sidecar" protocol="reticulum" />
            </div>
          ) : null}
          {restartError ? (
            <p className={NOTICE_CLASS.error} role="alert">
              {restartError}
            </p>
          ) : null}
          {sidecarStatus.running && sidecarStatus.healthy === false ? (
            <p className={NOTICE_CLASS.warn} role="status">
              {sidecarStatus.unhealthySince
                ? t('connectionPanel.reticulumSidecarUnresponsiveSince', {
                    when: formatRelativeOrIsoDate(sidecarStatus.unhealthySince, t),
                  })
                : t('connectionPanel.reticulumSidecarUnresponsive')}
            </p>
          ) : null}
          {sidecarUiRunning && sidecarStatus.port > 0 ? (
            <p className="text-muted font-mono text-xs" role="status">
              127.0.0.1:{sidecarStatus.port}
            </p>
          ) : null}
          {sidecarUiRunning ? (
            <>
              <ReticulumLocalInterfaceConnectingBlock interfaces={connectingInterfaces} />
              {instanceStatus.sharedInstanceConflict ? (
                <ReticulumSharedInstanceConflictBanner
                  endpoint={instanceStatus.sharedInstanceConflict}
                  onRestartStack={handleRestartStack}
                  onRefresh={refresh}
                  onBeginBleConnectGrace={beginBleConnectGrace}
                />
              ) : null}
              {sidecarStatus.interfaceIssueAlert ? (
                <ReticulumSidecarIssueAlertsBlock
                  alert={sidecarStatus.interfaceIssueAlert}
                  shareInstanceEnabled={shareInstanceEnabled}
                  interfaces={interfaces}
                  onStopStack={async () => {
                    notifyManualStackStop();
                    await onStopStack();
                    await refreshSidecarStatus();
                  }}
                  onOpenAdminBluetooth={onOpenAdminBluetooth}
                />
              ) : null}
              <ReticulumLocalInterfaceAlertsBlock
                alerts={localAlerts}
                availablePorts={serialPortPaths}
                bleBondRemovedNames={sidecarStatus.interfaceIssueAlert?.bleBondRemoved}
                blePairingInterruptedNames={
                  sidecarStatus.interfaceIssueAlert?.blePairingInterrupted
                }
                onRefreshPorts={() => {
                  void refresh();
                }}
                onRestartStack={handleRestartStack}
              />
              <ReticulumRmapConnectionStatus
                interfaces={interfaces}
                sidecarApiReady={sidecarApiReady}
                onOpenRmapSettings={onOpenReticulumRmapSettings}
              />
              <div ref={interfaceControlsRef} tabIndex={-1}>
                <ReticulumInterfacesPanel
                  sidecarApiReady={sidecarApiReady}
                  sidecarRunning={sidecarUiRunning}
                  isActive={isActive}
                  connecting={connecting}
                  identityConfigured={identity?.configured === true}
                  identityDisplayName={identity?.display_name ?? null}
                  onOpenAppGpsSettings={onOpenAppGpsSettings}
                  interfaces={interfaces}
                  serialPorts={serialPorts}
                  serialPortPaths={serialPortPaths}
                  bleBondRemovedNames={sidecarStatus.interfaceIssueAlert?.bleBondRemoved}
                  effectivePrimaryLocalSerialInterfaceId={effectivePrimaryLocalSerialInterfaceId}
                  onRefresh={refresh}
                  onBeginBleConnectGrace={beginBleConnectGrace}
                />
              </div>
            </>
          ) : null}
          <div className="border-ink-800 space-y-2.5 border-t pt-4">
            <label
              data-setting-anchor="connection.reticulumStack.autostart"
              className="text-body text-ink-200 flex cursor-pointer items-center gap-2"
            >
              <input
                type="checkbox"
                className={CHECKBOX_CLASS}
                checked={autoStart}
                onChange={(e) => {
                  handleAutoStartChange(e.target.checked);
                }}
                aria-label={t('connectionPanel.reticulumAutostart')}
              />
              {t('connectionPanel.reticulumAutostart')}
            </label>
            <label
              data-setting-anchor="connection.reticulumStack.autoResendOnAnnounce"
              className="text-body text-ink-200 flex cursor-pointer items-center gap-2"
            >
              <input
                type="checkbox"
                className={CHECKBOX_CLASS}
                checked={autoResendOnAnnounce}
                onChange={(e) => {
                  setAutoResendOnAnnounce(e.target.checked);
                  setReticulumAutoResendOnAnnounceEnabled(e.target.checked);
                }}
                aria-label={t('connectionPanel.reticulumAutoResendOnAnnounce')}
              />
              {t('connectionPanel.reticulumAutoResendOnAnnounce')}
            </label>
          </div>
        </div>
      </Panel>
    </div>
  );
});
