import { useEffect, useState } from 'react';

import type { OurPosition } from '../lib/gpsSource';
import { useLocationTrust } from '../lib/ourPositionReference';
import { LOCATION_PROMPT_DEVICE_GRACE_MS } from '../lib/timeConstants';
import type { ConnectionStatus } from '../lib/types';
import { useLocationPromptStore } from '../stores/locationPromptStore';
import SetLocationCard from './SetLocationCard';

export interface StartupLocationPromptProps {
  ourPosition: OurPosition | null | undefined;
  /** Active protocol runs LoRa distance diagnostics (capability-gated by the caller). */
  enabled: boolean;
  /**
   * Active protocol connection status. The strip is deferred while a link is starting or
   * connected but not yet configured so radio GPS can resolve before the prompt appears.
   */
  connectionStatus?: ConnectionStatus;
  /**
   * True from the first render while a remembered startup RF auto-connect is still in flight,
   * before status flips away from `disconnected`.
   */
  autoConnectPending?: boolean;
  /**
   * Changes when the active protocol or connection identity changes, so the device-GPS grace
   * starts fresh for the new connection even when it is already operational.
   */
  graceResetKey?: string;
  onLocationChanged?: () => void;
}

/** True after `active` has stayed true for {@link LOCATION_PROMPT_DEVICE_GRACE_MS}. */
function useGraceElapsed(active: boolean, resetKey: string): boolean {
  const [elapsed, setElapsed] = useState(false);
  const [seen, setSeen] = useState({ active, resetKey });
  if (active !== seen.active || resetKey !== seen.resetKey) {
    const resetKeyChanged = resetKey !== seen.resetKey;
    setSeen({ active, resetKey });
    if (!active || resetKeyChanged) setElapsed(false);
  }
  useEffect(() => {
    if (!active) return;
    const timer = window.setTimeout(() => {
      setElapsed(true);
    }, LOCATION_PROMPT_DEVICE_GRACE_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [active, resetKey]);
  return active && elapsed;
}

/**
 * Non-blocking strip above the active panel asking where this computer is when the radio has
 * no GPS. Shows on every launch until confirmed or dismissed; hides once the radio reports a fix.
 * The strip stays hidden while a remembered startup auto-connect is pending or the link is still
 * starting, and after it becomes operational waits {@link LOCATION_PROMPT_DEVICE_GRACE_MS} so
 * hard-set / live device GPS can arrive before we nag. A later reconnect keeps the strip and
 * that grace so typed input is not discarded.
 */
export default function StartupLocationPrompt({
  ourPosition,
  enabled,
  connectionStatus = 'disconnected',
  autoConnectPending = false,
  graceResetKey = '',
  onLocationChanged,
}: StartupLocationPromptProps) {
  const trust = useLocationTrust(ourPosition);
  const positionResolved = useLocationPromptStore((s) => s.positionResolved);
  const dismissed = useLocationPromptStore((s) => s.dismissedThisSession);
  const dismissForSession = useLocationPromptStore((s) => s.dismissForSession);
  const operational = connectionStatus === 'configured' || connectionStatus === 'stale';
  // Reconnect is an existing link, not startup. Counting it as startup unmounted the strip
  // (dropping typed input) and restarted the device-GPS grace.
  const reconnecting = connectionStatus === 'reconnecting';
  // MeshCore walks reconnecting -> connected -> configured. Remember the reconnect so the
  // intermediate `connected` status does not look like a fresh startup.
  const [reconnectHold, setReconnectHold] = useState({ key: graceResetKey, active: false });
  if (reconnectHold.key !== graceResetKey) {
    setReconnectHold({ key: graceResetKey, active: reconnecting });
  } else if (reconnecting && !reconnectHold.active) {
    setReconnectHold({ key: graceResetKey, active: true });
  } else if (
    reconnectHold.active &&
    !reconnecting &&
    (connectionStatus === 'disconnected' ||
      connectionStatus === 'connecting' ||
      connectionStatus === 'configured' ||
      connectionStatus === 'stale' ||
      autoConnectPending)
  ) {
    setReconnectHold({ key: graceResetKey, active: false });
  }
  const reconnectHandshake = reconnectHold.key === graceResetKey && reconnectHold.active;
  const connectionStarting =
    autoConnectPending ||
    connectionStatus === 'connecting' ||
    (connectionStatus === 'connected' && !reconnectHandshake);
  // Only trust states that render the strip wait out the grace; a later trusted -> unknown
  // transition starts a fresh grace period instead of reusing an elapsed one.
  const keepThroughReconnect =
    reconnecting || (connectionStatus === 'connected' && reconnectHandshake);
  const deviceGraceActive = (operational || keepThroughReconnect) && trust !== 'trusted';
  const deviceGraceElapsed = useGraceElapsed(deviceGraceActive, graceResetKey);

  if (!enabled || !positionResolved || dismissed || trust === 'trusted') return null;

  if (connectionStarting) return null;

  // `unknown` only becomes a real answer once the radio is operational; once operational,
  // every non-trusted state waits out the device-GPS grace. Reconnect keeps that grace.
  if (trust === 'unknown' && !operational && !keepThroughReconnect) return null;
  if ((operational || keepThroughReconnect) && !deviceGraceElapsed) return null;

  return (
    <div className="border-ink-700 border-b px-4 py-2">
      <SetLocationCard
        ourPosition={ourPosition}
        trust={trust}
        variant="startup"
        onLocationChanged={onLocationChanged}
        onDismiss={dismissForSession}
      />
    </div>
  );
}
