import { useCallback, useEffect, useRef, useState } from 'react';

import { getIdentityIdForProtocol } from '@/renderer/lib/identityByProtocol';
import {
  isSatelliteJsonWithinLimit,
  satellitePanelProtocol,
  type SatellitePanelSlot,
} from '@/shared/satellitePanel';
import { MS_PER_SECOND } from '@/shared/timeConstants';

/** A pop-out redraws at most four times a second, same as the live map. */
const PUBLISH_INTERVAL_MS = MS_PER_SECOND / 4;

function withCapturedIdentity(slot: SatellitePanelSlot, snapshot: unknown): unknown {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return snapshot;
  const record = snapshot as Record<string, unknown>;
  if (typeof record.identityId === 'string' && record.identityId.length > 0) return snapshot;
  const protocol = satellitePanelProtocol(slot);
  if (!protocol) return snapshot;
  return {
    ...record,
    identityId: getIdentityIdForProtocol(protocol),
  };
}

/**
 * Main-window side of one panel pop-out. While the window is open this publishes snapshots;
 * radio and sidecar state stay in this window.
 */
export function useSatellitePanelWindow(slot: SatellitePanelSlot | null, snapshot: unknown) {
  const api = window.electronAPI.satellitePanel;
  const available = slot !== null && api.available;
  const [open, setOpen] = useState(false);
  const [readyRevision, setReadyRevision] = useState(0);
  const openRef = useRef(false);
  const lastSent = useRef(0);

  useEffect(() => {
    openRef.current = open;
  }, [open]);

  useEffect(() => {
    if (!available || slot === null) return;
    let cancelled = false;
    const stopState = api.onState((state) => {
      if (state.slot !== slot) return;
      setOpen(state.open);
      if (state.ready) setReadyRevision((revision) => revision + 1);
    });
    api
      .getOpen()
      .then((slots) => {
        if (cancelled || !slots.includes(slot)) return;
        setOpen(true);
        setReadyRevision((revision) => revision + 1);
      })
      .catch((cause: unknown) => {
        console.warn(
          'mcL1623 [satellite-panel] pop-out state unavailable',
          cause instanceof Error ? cause.message : String(cause),
        );
      });
    return () => {
      cancelled = true;
      stopState();
      if (openRef.current) {
        api.close(slot).catch((cause: unknown) => {
          console.warn(
            'mcL1624 [satellite-panel] pop-out failed to close',
            cause instanceof Error ? cause.message : String(cause),
          );
        });
      }
    };
  }, [api, available, slot]);

  useEffect(() => {
    lastSent.current = 0;
  }, [readyRevision, slot]);

  useEffect(() => {
    if (!available || slot === null || !open || readyRevision === 0) return;
    const publish = () => {
      const stamped = withCapturedIdentity(slot, snapshot);
      if (!isSatelliteJsonWithinLimit(stamped)) {
        console.warn('mcL1634 [satellite-panel] snapshot exceeds 2MB');
        return;
      }
      lastSent.current = Date.now();
      api.publish(slot, stamped);
    };
    const wait = PUBLISH_INTERVAL_MS - (Date.now() - lastSent.current);
    if (wait <= 0) {
      publish();
      return;
    }
    const timer = window.setTimeout(publish, wait);
    return () => {
      window.clearTimeout(timer);
    };
  }, [api, available, open, readyRevision, slot, snapshot]);

  const popOut = useCallback(() => {
    if (!available || slot === null) return;
    api.open(slot).catch((cause: unknown) => {
      console.warn(
        'mcL1625 [satellite-panel] pop-out failed to open',
        cause instanceof Error ? cause.message : String(cause),
      );
    });
  }, [api, available, slot]);

  const dock = useCallback(() => {
    if (!available || slot === null) return;
    api.close(slot).catch((cause: unknown) => {
      console.warn(
        'mcL1626 [satellite-panel] pop-out failed to close',
        cause instanceof Error ? cause.message : String(cause),
      );
    });
  }, [api, available, slot]);

  return { available, open: available && open, popOut, dock };
}
