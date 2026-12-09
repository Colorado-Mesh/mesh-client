/** Dated SARNEG code word (UTC calendar date `YYYY-MM-DD`). */
export interface SarnegDatedWord {
  date: string;
  word: string;
}

export interface SarnegLatLon {
  lat: number;
  lon: number;
}

/** Finite lat/lon within geographic bounds used by SARDOT and share restore. */
export function isValidSarnegLatLon(lat: number, lon: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= -90 &&
    lat <= 90 &&
    lon >= -180 &&
    lon <= 180
  );
}

export type SarnegWordValidationReason = 'length' | 'nonLetter' | 'duplicate';

export type SarnegWordValidation =
  { ok: true; word: string } | { ok: false; reason: SarnegWordValidationReason };
