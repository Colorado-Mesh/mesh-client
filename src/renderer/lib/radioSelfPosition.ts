import type { MeshProtocol } from '@/shared/meshProtocol';

import { validateCoords } from './coordUtils';

/**
 * Where a radio-reported self position came from:
 * - `live`: Meshtastic/MeshCom self Position, or MeshCore self LPP GPS telemetry.
 * - `advert`: MeshCore self-info advert lat/lon (hard-set / configured position, not a live fix).
 */
export type RadioSelfPositionOrigin = 'live' | 'advert';

/**
 * Position the connected radio itself reported this session. Kept apart from the self node row
 * because that row also holds app-resolved positions and SQLite-restored coordinates, which must
 * never be read back as device GPS.
 */
export interface RadioSelfPosition {
  lat: number;
  lon: number;
  altitudeMeters?: number;
  receivedAt: number;
  origin: RadioSelfPositionOrigin;
}

const byProtocol = new Map<MeshProtocol, RadioSelfPosition>();

export function recordRadioSelfPosition(
  protocol: MeshProtocol,
  lat: number | null | undefined,
  lon: number | null | undefined,
  altitudeMeters?: number | null,
  origin: RadioSelfPositionOrigin = 'live',
): void {
  if (lat == null || lon == null) return;
  if (!validateCoords(lat, lon).valid) return;
  const existing = byProtocol.get(protocol);
  // A live fix always wins; an advert entry must not overwrite it.
  if (origin === 'advert' && existing?.origin === 'live') return;
  const entry: RadioSelfPosition = { lat, lon, receivedAt: Date.now(), origin };
  if (typeof altitudeMeters === 'number' && Number.isFinite(altitudeMeters)) {
    entry.altitudeMeters = altitudeMeters;
  }
  byProtocol.set(protocol, entry);
}

export function readRadioSelfPosition(protocol: MeshProtocol): RadioSelfPosition | null {
  return byProtocol.get(protocol) ?? null;
}

export function clearRadioSelfPosition(protocol: MeshProtocol): void {
  byProtocol.delete(protocol);
}
