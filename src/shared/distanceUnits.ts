/** Exact statute-mile conversion (international mile). */
export const KM_PER_MILE = 1.609344;

export function kmToMiles(km: number): number {
  return km / KM_PER_MILE;
}

export function milesToKm(mi: number): number {
  return mi * KM_PER_MILE;
}

/** Unrounded distance in `to`. The physical radius stays this value across a unit flip. */
export function convertExactDistance(
  value: number,
  from: 'miles' | 'km',
  to: 'miles' | 'km',
): number {
  if (from === to || !Number.isFinite(value)) return value;
  return from === 'miles' ? milesToKm(value) : kmToMiles(value);
}

/** Integer shown for a distance filter. Round only this, not the stored physical radius. */
export function displayedDistanceInteger(value: number): number {
  if (!Number.isFinite(value)) return value;
  return Math.max(1, Math.round(value));
}

/** Integer distance-filter value when the display unit flips, so the physical radius stays put. */
export function convertDisplayedDistance(
  value: number,
  from: 'miles' | 'km',
  to: 'miles' | 'km',
): number {
  return displayedDistanceInteger(convertExactDistance(value, from, to));
}
