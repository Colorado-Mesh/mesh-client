import { useTranslation } from 'react-i18next';

import type { ReticulumLocalInterfaceAlert } from '@/renderer/lib/reticulum/reticulumLocalInterfaceHealth';
import { reticulumLocalOfflineDisplayKind } from '@/renderer/lib/reticulum/reticulumLocalInterfaceHealth';

function alertNeedsSerialPortContext(alert: ReticulumLocalInterfaceAlert): boolean {
  if (alert.reason === 'stale_port') {
    return true;
  }
  return (
    alert.reason === 'enabled_down' && reticulumLocalOfflineDisplayKind(alert.iface) === 'serial'
  );
}

export interface ReticulumLocalInterfaceAlertsBlockProps {
  alerts: ReticulumLocalInterfaceAlert[];
  availablePorts: string[];
  /** Interface display names with CoreBluetooth "Peer removed pairing information". */
  bleBondRemovedNames?: readonly string[];
  /** Interface display names that dropped during an open OS PIN dialog. */
  blePairingInterruptedNames?: readonly string[];
  onRefreshPorts?: () => void;
  onRestartStack?: () => void | Promise<void>;
  compact?: boolean;
}

function ifaceHasBleBondRemoved(
  ifaceName: string,
  bleBondRemovedNames: readonly string[] | undefined,
): boolean {
  if (!bleBondRemovedNames || bleBondRemovedNames.length === 0) return false;
  return bleBondRemovedNames.includes(ifaceName);
}

/** User-visible summary when local/USB Reticulum interfaces need attention. */
export function ReticulumLocalInterfaceAlertsBlock({
  alerts,
  availablePorts,
  bleBondRemovedNames,
  blePairingInterruptedNames,
  onRefreshPorts,
  onRestartStack,
  compact = false,
}: ReticulumLocalInterfaceAlertsBlockProps) {
  const { t } = useTranslation();

  if (alerts.length === 0) {
    return null;
  }

  const showSerialPortContext = alerts.some(alertNeedsSerialPortContext);
  const showRestartStack =
    onRestartStack != null && !alerts.some((alert) => alert.reason === 'tcp_fast_flap');
  const showRefreshPorts = onRefreshPorts != null && showSerialPortContext;

  return (
    <div
      role="alert"
      className="rounded-lg border border-orange-600/50 bg-orange-950/30 px-3 py-2.5 text-sm text-orange-100"
    >
      <p className="font-medium text-orange-200">
        {t('connectionPanel.reticulumLocalInterfaces.needsAttention', { count: alerts.length })}
      </p>
      <ul className="mt-2 space-y-2 text-xs text-orange-100/90">
        {alerts.map((alert) => (
          <li key={alert.iface.id}>
            <p>
              {alert.reason === 'stale_port'
                ? t('connectionPanel.reticulumLocalInterfaces.stalePort', {
                    name: alert.iface.name,
                    port: alert.iface.serial_port ?? '',
                  })
                : alert.reason === 'tcp_fast_flap'
                  ? t('connectionPanel.reticulumLocalInterfaces.tcpFastFlap', {
                      name: alert.iface.name,
                      host: alert.iface.host ?? '',
                      port: alert.iface.port ?? '',
                    })
                  : alert.reason === 'tcp_unreachable'
                    ? t('connectionPanel.reticulumLocalInterfaces.tcpUnreachable', {
                        name: alert.iface.name,
                        host: alert.iface.host ?? '',
                        port: alert.iface.port ?? '',
                      })
                    : t('connectionPanel.reticulumLocalInterfaces.offline', {
                        name: alert.iface.name,
                      })}
            </p>
            {!compact ? (
              <p className="text-muted text-label mt-0.5">
                {alert.reason === 'stale_port'
                  ? t('connectionPanel.reticulumLocalInterfaces.stalePortHint')
                  : alert.reason === 'tcp_fast_flap'
                    ? t('connectionPanel.reticulumLocalInterfaces.tcpFastFlapHint')
                    : alert.reason === 'tcp_unreachable'
                      ? t('connectionPanel.reticulumLocalInterfaces.tcpUnreachableHint')
                      : (() => {
                          const kind = reticulumLocalOfflineDisplayKind(alert.iface);
                          if (kind === 'ble') {
                            if (ifaceHasBleBondRemoved(alert.iface.name, bleBondRemovedNames)) {
                              return t(
                                'connectionPanel.reticulumLocalInterfaces.offlineHintBleBondStale',
                              );
                            }
                            if (blePairingInterruptedNames?.includes(alert.iface.name)) {
                              return t(
                                'connectionPanel.reticulumLocalInterfaces.offlineHintBlePairingInterrupted',
                              );
                            }
                            return t('connectionPanel.reticulumLocalInterfaces.offlineHintBle');
                          }
                          if (kind === 'wifi') {
                            return t('connectionPanel.reticulumLocalInterfaces.offlineHintWifi');
                          }
                          return t('connectionPanel.reticulumLocalInterfaces.offlineHint');
                        })()}
              </p>
            ) : null}
          </li>
        ))}
      </ul>
      {showSerialPortContext && availablePorts.length > 0 ? (
        <p className="text-muted text-label mt-2">
          {t('connectionPanel.reticulumLocalInterfaces.availablePorts', {
            ports: availablePorts.join(', '),
          })}
        </p>
      ) : null}
      {showRestartStack || showRefreshPorts ? (
        <div className="mt-2 flex flex-wrap gap-2">
          {showRestartStack ? (
            <button
              type="button"
              onClick={() => {
                void onRestartStack?.();
              }}
              className="rounded bg-orange-700/80 px-2.5 py-1 text-xs font-medium text-white hover:bg-orange-600"
              aria-label={t('connectionPanel.reticulumLocalInterfaces.restartStackAria')}
            >
              {t('connectionPanel.reticulumLocalInterfaces.restartStack')}
            </button>
          ) : null}
          {showRefreshPorts ? (
            <button
              type="button"
              onClick={() => {
                onRefreshPorts?.();
              }}
              className="rounded border border-orange-600/60 px-2.5 py-1 text-xs text-orange-100 hover:bg-orange-900/40"
              aria-label={t('connectionPanel.reticulumLocalInterfaces.refreshPorts')}
            >
              {t('connectionPanel.reticulumLocalInterfaces.refreshPorts')}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
