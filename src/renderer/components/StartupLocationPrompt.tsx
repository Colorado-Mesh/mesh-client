import { useEffect, useState } from 'react';

import type { OurPosition } from '../lib/gpsSource';
import { useLocationTrust } from '../lib/ourPositionReference';
import { LOCATION_PROMPT_DEVICE_GRACE_MS } from '../lib/timeConstants';
import { useLocationPromptStore } from '../stores/locationPromptStore';
import SetLocationCard from './SetLocationCard';

export interface StartupLocationPromptProps {
  ourPosition: OurPosition | null | undefined;
  /** Active protocol runs LoRa distance diagnostics (capability-gated by the caller). */
  enabled: boolean;
  /**
   * True when the active protocol RF link is connected/operational so device GPS may still
   * arrive. Used to defer the `unknown` strip until after connect + grace.
   */
  radioConnected?: boolean;
  onLocationChanged?: () => void;
}

/** True after `active` has stayed true for {@link LOCATION_PROMPT_DEVICE_GRACE_MS}. */
function useGraceElapsed(active: boolean): boolean {
  const [elapsed, setElapsed] = useState(false);
  const [wasActive, setWasActive] = useState(active);
  if (active !== wasActive) {
    setWasActive(active);
    if (!active) setElapsed(false);
  }
  useEffect(() => {
    if (!active) return;
    const timer = window.setTimeout(() => {
      setElapsed(true);
    }, LOCATION_PROMPT_DEVICE_GRACE_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [active]);
  return active && elapsed;
}

/**
 * Non-blocking strip above the active panel asking where this computer is when the radio has
 * no GPS. Shows on every launch until confirmed or dismissed; hides once the radio reports a fix.
 * The `unknown` state waits for RF connect + {@link LOCATION_PROMPT_DEVICE_GRACE_MS} so hard-set
 * / live device GPS can arrive before we nag.
 */
export default function StartupLocationPrompt({
  ourPosition,
  enabled,
  radioConnected = false,
  onLocationChanged,
}: StartupLocationPromptProps) {
  const trust = useLocationTrust(ourPosition);
  const positionResolved = useLocationPromptStore((s) => s.positionResolved);
  const dismissed = useLocationPromptStore((s) => s.dismissedThisSession);
  const dismissForSession = useLocationPromptStore((s) => s.dismissForSession);
  const unknownGraceElapsed = useGraceElapsed(trust === 'unknown' && radioConnected);

  if (!enabled || !positionResolved || dismissed || trust === 'trusted') return null;

  if (trust === 'unknown' && !unknownGraceElapsed) {
    return null;
  }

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
