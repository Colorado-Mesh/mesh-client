import type { MeshProtocol } from '@/shared/meshProtocol';

import type {
  ConnectionFailureSummary,
  ReconnectProgress,
} from '../stores/connectionDiagnosticsStore';

export type SavedDeviceLiveBadge =
  | { kind: 'in_use'; holders: MeshProtocol[] }
  | { kind: 'windows_unpaired' }
  | { kind: 'windows_needs_repair' }
  | { kind: 'reconnecting'; attempt: number; max: number; retryInSec: number | null }
  | { kind: 'exhausted'; max: number }
  | { kind: 'last_failure'; message: string };

export interface SavedDeviceLiveBadgeInput {
  entryType: string;
  /** This row is the endpoint of the live session (connected or reconnecting). */
  isActive: boolean;
  /** This row's `connectionHistoryIdentityKey`, or null when it has none. */
  entryKey: string | null;
  /** Key of the current or most recent attempt target (store), or null when unknown. */
  attemptTargetKey: string | null;
  /** This row is the most recently used saved device (fallback when no target is known). */
  isMostRecent: boolean;
  /** Other in-app protocols holding the serial port (serial rows only). */
  serialHolders: readonly MeshProtocol[];
  /** Remembered Windows auto-reconnect skip for this BLE peripheral. */
  windowsSkip: 'unpaired' | 'blocked' | null;
  reconnect: ReconnectProgress | null;
  lastFailure: ConnectionFailureSummary | null;
  /** The radio link is up right now. */
  connected: boolean;
  nowMs: number;
}

/**
 * Picks the one live status badge to show on a saved-device row. Priority is the cause the user
 * can act on first: another protocol owning the port, the Windows pair state, an exhausted
 * reconnect budget, an in-flight reconnect, then the last failure. A failure shows on the row its
 * attempt targeted (`lastFailure.targetKey`); exhaustion on the current attempt target. With no
 * recorded target (older state), both fall back to the most recently used saved device.
 */
export function resolveSavedDeviceLiveBadge(
  input: SavedDeviceLiveBadgeInput,
): SavedDeviceLiveBadge | null {
  if (input.entryType === 'serial' && !input.isActive && input.serialHolders.length > 0) {
    return { kind: 'in_use', holders: [...input.serialHolders] };
  }
  if (input.entryType === 'ble' && input.windowsSkip) {
    return input.windowsSkip === 'unpaired'
      ? { kind: 'windows_unpaired' }
      : { kind: 'windows_needs_repair' };
  }
  const isTargetRow = (key: string | null | undefined): boolean =>
    key ? input.entryKey === key : input.isMostRecent;
  const reconnect = input.reconnect;
  if (reconnect?.exhaustedReason && !input.connected && isTargetRow(input.attemptTargetKey)) {
    return { kind: 'exhausted', max: reconnect.maxAttempts };
  }
  if (reconnect && input.isActive && !input.connected) {
    const retryInSec =
      reconnect.nextRetryAtMs != null && input.nowMs > 0
        ? Math.max(0, Math.ceil((reconnect.nextRetryAtMs - input.nowMs) / 1000))
        : null;
    return {
      kind: 'reconnecting',
      attempt: reconnect.attempt,
      max: reconnect.maxAttempts,
      retryInSec,
    };
  }
  if (!input.connected && input.lastFailure && isTargetRow(input.lastFailure.targetKey)) {
    return { kind: 'last_failure', message: input.lastFailure.message };
  }
  return null;
}
