import { useEffect, useState } from 'react';

import type { GeoLocatedPlace } from '@/shared/geoPlace';

const CACHE_MAX = 256;
const cache = new Map<string, GeoLocatedPlace | null>();
const inFlight = new Map<string, Promise<GeoLocatedPlace | null>>();
const listeners = new Set<() => void>();
let packGeneration = 0;

function resultKey(lat: number, lon: number): string {
  // Exact coordinates: a rounded cell can straddle a municipal boundary, so one point's
  // classification (and gazetteer distance) must never be reused for another.
  return `${lat},${lon}`;
}

function remember(key: string, value: GeoLocatedPlace | null): void {
  if (!cache.has(key) && cache.size >= CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, value);
}

async function lookup(
  key: string,
  lat: number,
  lon: number,
  generation: number,
): Promise<GeoLocatedPlace | null> {
  if (cache.has(key)) return cache.get(key) ?? null;
  const existing = inFlight.get(key);
  if (existing) return existing;
  const pending = (window.electronAPI.geo?.locatePoint({ lat, lon }) ?? Promise.resolve(null))
    .then((place) => {
      // A pack change while the lookup was in flight invalidates its answer.
      if (generation === packGeneration) remember(key, place);
      return place;
    })
    .catch((error: unknown) => {
      console.debug('[renderer/hooks/usePlaceAt] lookup failed:', error);
      return null;
    })
    .finally(() => {
      if (inFlight.get(key) === pending) inFlight.delete(key);
    });
  inFlight.set(key, pending);
  return pending;
}

/**
 * Boundary packs were imported or removed: drop cached/pending answers and let every mounted
 * lookup run again even when its coordinates have not changed.
 */
export function invalidatePlaceLookupCache(): void {
  cache.clear();
  inFlight.clear();
  packGeneration += 1;
  for (const listener of listeners) listener();
}

/** Offline place name for a coordinate (boundary pack first, nearest place fallback). */
export function usePlaceAt(lat: number | null | undefined, lon: number | null | undefined) {
  const [result, setResult] = useState<{
    key: string;
    generation: number;
    place: GeoLocatedPlace | null;
  } | null>(null);
  const [generation, setGeneration] = useState(packGeneration);

  useEffect(() => {
    const listener = () => {
      setGeneration(packGeneration);
    };
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);

  useEffect(() => {
    if (typeof lat !== 'number' || typeof lon !== 'number') return;
    let cancelled = false;
    const key = resultKey(lat, lon);
    void lookup(key, lat, lon, generation).then((place) => {
      if (!cancelled) setResult({ key, generation, place });
    });
    return () => {
      cancelled = true;
    };
  }, [lat, lon, generation]);

  if (typeof lat !== 'number' || typeof lon !== 'number') return null;
  const key = resultKey(lat, lon);
  return result?.key === key && result.generation === generation ? result.place : null;
}
