import { useEffect, useState } from 'react';

import type { GeoLocatedPlace } from '@/shared/geoPlace';

const CACHE_MAX = 256;
const cache = new Map<string, GeoLocatedPlace | null>();
const inFlight = new Map<string, Promise<GeoLocatedPlace | null>>();

function cellKey(lat: number, lon: number): string {
  return `${lat.toFixed(2)},${lon.toFixed(2)}`;
}

function remember(key: string, value: GeoLocatedPlace | null): void {
  if (!cache.has(key) && cache.size >= CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, value);
}

async function lookup(key: string, lat: number, lon: number): Promise<GeoLocatedPlace | null> {
  if (cache.has(key)) return cache.get(key) ?? null;
  const existing = inFlight.get(key);
  if (existing) return existing;
  const pending = window.electronAPI.geo
    .locatePoint({ lat, lon })
    .then((place) => {
      remember(key, place);
      return place;
    })
    .catch((error: unknown) => {
      console.debug('[renderer/hooks/usePlaceAt] lookup failed:', error);
      return null;
    })
    .finally(() => {
      inFlight.delete(key);
    });
  inFlight.set(key, pending);
  return pending;
}

/** Offline place name for a coordinate (boundary pack first, nearest place fallback). */
export function usePlaceAt(lat: number | null | undefined, lon: number | null | undefined) {
  const [place, setPlace] = useState<GeoLocatedPlace | null>(null);

  useEffect(() => {
    if (typeof lat !== 'number' || typeof lon !== 'number') return;
    let cancelled = false;
    const key = cellKey(lat, lon);
    void lookup(key, lat, lon).then((result) => {
      if (!cancelled) setPlace(result);
    });
    return () => {
      cancelled = true;
    };
  }, [lat, lon]);

  return typeof lat === 'number' && typeof lon === 'number' ? place : null;
}
