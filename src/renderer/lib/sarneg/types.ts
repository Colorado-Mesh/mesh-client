/** Dated SARNEG code word (UTC calendar date `YYYY-MM-DD`). */
export interface SarnegDatedWord {
  date: string;
  word: string;
}

export interface SarnegLatLon {
  lat: number;
  lon: number;
}

export type SarnegWordValidationReason = 'length' | 'nonLetter' | 'duplicate';

export type SarnegWordValidation =
  { ok: true; word: string } | { ok: false; reason: SarnegWordValidationReason };
