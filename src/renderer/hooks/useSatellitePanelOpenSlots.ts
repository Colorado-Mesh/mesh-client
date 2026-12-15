import { useEffect, useState } from 'react';

import type { SatellitePanelSlot } from '@/shared/satellitePanel';

/** Track which satellite pop-outs are open so parked publishers stay mounted for them. */
export function useSatellitePanelOpenSlots(): ReadonlySet<SatellitePanelSlot> {
  const [openSlots, setOpenSlots] = useState<ReadonlySet<SatellitePanelSlot>>(() => new Set());
  useEffect(() => {
    const api = window.electronAPI.satellitePanel;
    if (!api.available) return;
    let cancelled = false;
    const stopState = api.onState((state) => {
      setOpenSlots((previous) => {
        if (state.open ? previous.has(state.slot) : !previous.has(state.slot)) return previous;
        const next = new Set(previous);
        if (state.open) next.add(state.slot);
        else next.delete(state.slot);
        return next;
      });
    });
    api
      .getOpen()
      .then((slots) => {
        if (cancelled) return;
        setOpenSlots(new Set(slots));
      })
      .catch((cause: unknown) => {
        console.debug(
          '[useSatellitePanelOpenSlots] getOpen failed',
          cause instanceof Error ? cause.message : String(cause),
        );
      });
    return () => {
      cancelled = true;
      stopState();
    };
  }, []);
  return openSlots;
}
