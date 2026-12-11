import { useEffect, useRef, useState } from 'react';

import type { OurPosition } from '@/renderer/lib/gpsSource';

import { PlaceLine } from '../PlaceLine';

const POSITION_DEBOUNCE_MS = 15_000;

/** Small "In/Near …" chip for the map; position changes are debounced to avoid boundary flicker. */
export function MapPlaceChip({ position }: { position: OurPosition | null }) {
  const [stable, setStable] = useState<OurPosition | null>(position);
  const seen = useRef(false);

  useEffect(() => {
    if (!position) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- clear a retained fix when GPS drops out
      setStable(null);
      seen.current = false;
      return;
    }
    if (!seen.current) {
      seen.current = true;

      setStable(position);
      return;
    }
    const timer = setTimeout(() => {
      setStable(position);
    }, POSITION_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [position]);

  if (!stable) return null;
  return (
    <div className="border-ink-700 bg-deep-black/85 pointer-events-none absolute bottom-3 left-3 z-[1000] rounded border px-2 py-1">
      <PlaceLine lat={stable.lat} lon={stable.lon} />
    </div>
  );
}
