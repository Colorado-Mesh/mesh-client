import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { MeshProtocol } from '@/shared/meshProtocol';

import { useNowMs } from '../../hooks/useNowMs';
import { resolveSavedDeviceLiveBadge } from '../../lib/savedDeviceLiveBadge';
import { listAnyInAppSerialHolders } from '../../lib/serialPortClaim';
import {
  peekWindowsBleReconnectSkip,
  subscribeWindowsBleReconnectSkip,
} from '../../lib/windowsBlePairing';
import { useConnectionDiagnosticsStore } from '../../stores/connectionDiagnosticsStore';

export interface SavedDeviceLiveBadgeProps {
  protocol: MeshProtocol;
  entryType: string;
  /** Connect id used by the Windows pair-state skip (BLE rows only). */
  bleConnectId: string | null;
  isActive: boolean;
  entryKey: string | null;
  isMostRecent: boolean;
  connected: boolean;
  /** Plain "attempt X of N" text from the panel; shown when the store has no progress yet. */
  fallbackReconnectDetail: string | null;
}

const BADGE_TICK_MS = 1000;

/** Live status line on a saved-device row; `role="status"` so changes are announced politely. */
export function SavedDeviceLiveBadge({
  protocol,
  entryType,
  bleConnectId,
  isActive,
  entryKey,
  isMostRecent,
  connected,
  fallbackReconnectDetail,
}: SavedDeviceLiveBadgeProps) {
  const { t } = useTranslation();
  const diagnostics = useConnectionDiagnosticsStore((s) => s.byProtocol[protocol]);
  const [, setSkipVersion] = useState(0);
  useEffect(() => {
    if (entryType !== 'ble') return undefined;
    return subscribeWindowsBleReconnectSkip(() => {
      setSkipVersion((v) => v + 1);
    });
  }, [entryType]);

  const ticking = diagnostics.reconnect != null || entryType === 'serial';
  const nowMs = useNowMs(ticking, BADGE_TICK_MS);

  const windowsSkip =
    entryType === 'ble' && bleConnectId ? peekWindowsBleReconnectSkip(bleConnectId) : null;
  const serialHolders =
    entryType === 'serial' && !isActive ? listAnyInAppSerialHolders(protocol) : [];
  const badge = resolveSavedDeviceLiveBadge({
    entryType,
    isActive,
    entryKey,
    attemptTargetKey: diagnostics.attemptTargetKey ?? null,
    isMostRecent,
    serialHolders,
    windowsSkip: windowsSkip?.state ?? null,
    reconnect: diagnostics.reconnect,
    lastFailure: diagnostics.lastFailure,
    connected,
    nowMs,
  });

  let text: string | null = null;
  let tone = 'text-orange-300';
  if (badge) {
    switch (badge.kind) {
      case 'in_use':
        text = t('connectionPanel.savedDevicesBadge.inUse', {
          protocols: badge.holders.map((p) => t(`connectionPanel.bleOwner.${p}`)).join(', '),
        });
        break;
      case 'windows_unpaired':
        text = t('connectionPanel.savedDevicesBadge.windowsUnpaired');
        break;
      case 'windows_needs_repair':
        text = t('connectionPanel.savedDevicesBadge.windowsNeedsRepair');
        break;
      case 'reconnecting':
        text =
          badge.retryInSec != null
            ? t('connectionPanel.savedDevicesBadge.reconnectingRetry', {
                attempt: badge.attempt,
                max: badge.max,
                seconds: badge.retryInSec,
              })
            : t('connectionPanel.tiles.reconnectAttempt', {
                attempt: badge.attempt,
                max: badge.max,
              });
        break;
      case 'exhausted':
        text = t('connectionPanel.savedDevicesBadge.exhausted', { max: badge.max });
        break;
      case 'last_failure':
        text = t('connectionPanel.savedDevicesBadge.lastFailure', { message: badge.message });
        tone = 'text-ink-300';
        break;
    }
  } else if (isActive && fallbackReconnectDetail) {
    text = fallbackReconnectDetail;
  }
  if (!text) return null;
  return (
    <p role="status" aria-live="polite" className={`text-xs font-medium ${tone}`}>
      {text}
    </p>
  );
}
