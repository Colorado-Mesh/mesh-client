import { bearingBetween, haversineDistanceKm } from '../nodeStatus';
import type { SarnegLatLon } from './types';

function padBearing(deg: number): string {
  const whole = Math.round(((deg % 360) + 360) % 360) % 360;
  return String(whole).padStart(3, '0');
}

function formatDistanceKm(km: number): string {
  if (!Number.isFinite(km) || km < 0) return '0.00';
  // Prefer two decimals for short ranges; trim trailing zeros lightly but keep one decimal min for NOTORYX-like `2.35`.
  const fixed = km < 100 ? km.toFixed(2) : km.toFixed(1);
  return fixed.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '.0');
}

/** Case-insensitive ASCII search for `sardot` without allocating lowercased slices. */
function indexOfSardotMarker(text: string, from: number): number {
  const n = 6; // 'sardot'.length
  for (let i = from; i <= text.length - n; i += 1) {
    let ok = true;
    for (let j = 0; j < n; j += 1) {
      const c = text.charCodeAt(i + j);
      const folded = c >= 65 && c <= 90 ? c + 32 : c;
      if (folded !== 'sardot'.charCodeAt(j)) {
        ok = false;
        break;
      }
    }
    if (ok) return i;
  }
  return -1;
}

/**
 * Parse `sardot BBB D.DDkm` without nested-quantifier regex (Semgrep / detect-unsafe-regex).
 * Searches case-insensitively; continues past invalid marker hits in linear time.
 */
function parseSardotCore(
  text: string,
): { bearingDeg: number; distanceKm: number; index: number } | null {
  let searchFrom = 0;
  while (searchFrom < text.length) {
    const index = indexOfSardotMarker(text, searchFrom);
    if (index < 0) return null;
    let i = index + 6;
    while (i < text.length && /\s/.test(text[i])) i += 1;
    const bearingStart = i;
    while (i < text.length && text[i] >= '0' && text[i] <= '9') i += 1;
    if (i === bearingStart || i - bearingStart > 3) {
      searchFrom = index + 1;
      continue;
    }
    const bearingDeg = Number(text.slice(bearingStart, i));
    while (i < text.length && /\s/.test(text[i])) i += 1;
    const distStart = i;
    let sawDot = false;
    while (i < text.length) {
      const ch = text[i];
      if (ch >= '0' && ch <= '9') {
        i += 1;
        continue;
      }
      if (ch === '.' && !sawDot) {
        sawDot = true;
        i += 1;
        continue;
      }
      break;
    }
    if (i === distStart) {
      searchFrom = index + 1;
      continue;
    }
    const distanceKm = Number(text.slice(distStart, i));
    while (i < text.length && /\s/.test(text[i])) i += 1;
    const unit = text.slice(i, i + 2).toLowerCase();
    if (unit !== 'km') {
      searchFrom = index + 1;
      continue;
    }
    if (!Number.isFinite(bearingDeg) || bearingDeg < 0 || bearingDeg > 359) {
      searchFrom = index + 1;
      continue;
    }
    if (!Number.isFinite(distanceKm) || distanceKm < 0) {
      searchFrom = index + 1;
      continue;
    }
    return { bearingDeg, distanceKm, index };
  }
  return null;
}

/** Plaintext SARDOT fragment: `sardot BBB D.DDkm` (true bearing, distance km). */
export function formatSardotPlain(from: SarnegLatLon, to: SarnegLatLon): string {
  const bearing = bearingBetween(from.lat, from.lon, to.lat, to.lon);
  const km = haversineDistanceKm(from.lat, from.lon, to.lat, to.lon);
  if (!Number.isFinite(bearing) || !Number.isFinite(km)) {
    throw new Error('formatSardotPlain: invalid coordinates');
  }
  return `sardot ${padBearing(bearing)} ${formatDistanceKm(km)}km`;
}

export function parseSardotPlain(text: string): { bearingDeg: number; distanceKm: number } | null {
  const parsed = parseSardotCore(text.trim());
  if (parsed?.index !== 0) return null;
  return { bearingDeg: parsed.bearingDeg, distanceKm: parsed.distanceKm };
}

/** Destination point from origin along true bearing for `distanceKm`. */
export function sardotToLatLon(
  origin: SarnegLatLon,
  bearingDeg: number,
  distanceKm: number,
): SarnegLatLon {
  const R = 6371;
  const δ = distanceKm / R;
  const θ = (bearingDeg * Math.PI) / 180;
  const φ1 = (origin.lat * Math.PI) / 180;
  const λ1 = (origin.lon * Math.PI) / 180;
  const sinφ1 = Math.sin(φ1);
  const cosφ1 = Math.cos(φ1);
  const sinδ = Math.sin(δ);
  const cosδ = Math.cos(δ);
  const sinφ2 = sinφ1 * cosδ + cosφ1 * sinδ * Math.cos(θ);
  const φ2 = Math.asin(sinφ2);
  const λ2 = λ1 + Math.atan2(Math.sin(θ) * sinδ * cosφ1, cosδ - sinφ1 * sinφ2);
  return {
    lat: (φ2 * 180) / Math.PI,
    lon: (((λ2 * 180) / Math.PI + 540) % 360) - 180,
  };
}

/** Find a SARDOT fragment inside decoded plaintext (case-insensitive). */
export function findSardotInText(
  text: string,
): { bearingDeg: number; distanceKm: number; index: number } | null {
  return parseSardotCore(text);
}
