import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';

import { usePlaceAt } from '@/renderer/hooks/usePlaceAt';
import type { GeoLocatedPlace } from '@/shared/geoPlace';

function distanceText(km: number): string {
  return km < 10 ? km.toFixed(1) : Math.round(km).toString();
}

function placeLineText(place: GeoLocatedPlace | null, t: TFunction): string | null {
  if (!place) return null;
  if (place.source === 'boundaries') {
    // A pack may contain admin1/admin2 features only. That hit proves the point is inside an
    // administrative area, not that it is outside municipal limits.
    return t('placeLine.in', { place: place.label });
  }
  return t('placeLine.near', {
    place: place.label,
    distance: distanceText(place.distanceKm ?? 0),
  });
}

export interface PlaceLineProps {
  lat: number | null | undefined;
  lon: number | null | undefined;
  className?: string;
}

/** "In …" / "Outside …" / "Near …" line for a positioned node. */
export function PlaceLine({ lat, lon, className }: PlaceLineProps) {
  const { t } = useTranslation();
  const place = usePlaceAt(lat, lon);
  const text = placeLineText(place, t);
  if (!text) return null;
  return (
    <div className={className ?? 'text-muted text-2xs'} title={place?.label ?? text}>
      {text}
    </div>
  );
}
