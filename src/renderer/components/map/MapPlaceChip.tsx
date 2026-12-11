import { useEffect, useRef, useState } from 'react';

import type { OurPosition } from '@/renderer/lib/gpsSource';

import { PlaceLine } from '../PlaceLine';

const POSITION_THROTTLE_MS = 15_000;

/** Small "In/Near …" chip for the map; position changes are throttled to avoid boundary flicker. */
export function MapPlaceChip({ position }: { position: OurPosition | null }) {
  const [stable, setStable] = useState<OurPosition | null>(position);
  const seen = useRef(false);
  const pending = useRef<OurPosition | null>(position);
  const timer = useRef<number | null>(null);
  const lastApplied = useRef(0);

  useEffect(() => {
    if (!position) {
      if (timer.current != null) {
        window.clearTimeout(timer.current);
        timer.current = null;
      }
      pending.current = null;
      seen.current = false;
      lastApplied.current = 0;
      // eslint-disable-next-line react-hooks/set-state-in-effect -- clear a retained fix when GPS drops out
      setStable(null);
      return;
    }
    pending.current = position;
    if (!seen.current) {
      seen.current = true;
      lastApplied.current = Date.now();
      setStable(position);
      return;
    }
    const schedule = (): void => {
      if (timer.current != null) return;
      const wait = Math.max(0, POSITION_THROTTLE_MS - (Date.now() - lastApplied.current));
      timer.current = window.setTimeout(() => {
        timer.current = null;
        const next = pending.current;
        if (next) {
          lastApplied.current = Date.now();
          setStable(next);
        }
        // A fix that arrived while this tick was queued gets its own bounded tick.
        if (pending.current !== next) schedule();
      }, wait);
    };
    schedule();
  }, [position]);

  useEffect(
    () => () => {
      if (timer.current != null) window.clearTimeout(timer.current);
    },
    [],
  );

  if (!stable) return null;
  return (
    <div className="border-ink-700 bg-deep-black/85 pointer-events-none absolute bottom-3 left-3 z-[1000] rounded border px-2 py-1">
      <PlaceLine lat={stable.lat} lon={stable.lon} />
    </div>
  );
}
