/** Exact statute-mile conversion (international mile). */
export const KM_PER_MILE = 1.609344;

export function kmToMiles(km: number): number {
  return km / KM_PER_MILE;
}

export function milesToKm(mi: number): number {
  return mi * KM_PER_MILE;
}

/** Integer distance-filter value when the display unit flips, so the physical radius stays put. */
export function convertDisplayedDistance(
  value: number,
  from: 'miles' | 'km',
  to: 'miles' | 'km',
): number {
  if (from === to || !Number.isFinite(value)) return value;
  const converted = from === 'miles' ? milesToKm(value) : kmToMiles(value);
  return Math.max(1, Math.round(converted));
}
