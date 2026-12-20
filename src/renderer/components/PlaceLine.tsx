import { useTranslation } from 'react-i18next';

import { usePlaceAt } from '@/renderer/hooks/usePlaceAt';
import type { DistanceUnit } from '@/renderer/lib/displayUnits';
import { formatDroneDistance } from '@/renderer/lib/droneReportParse';
import type { Translate } from '@/renderer/lib/translateTypes';
import { useDisplayUnitsStore } from '@/renderer/stores/displayUnitsStore';
import type { GeoLocatedPlace } from '@/shared/geoPlace';

function placeLineText(
  place: GeoLocatedPlace | null,
  t: Translate,
  distanceUnit: DistanceUnit,
  locale: string,
): string | null {
  if (!place) return null;
  if (place.source === 'boundaries') {
    // A pack may contain admin1/admin2 features only. That hit proves the point is inside an
    // administrative area, not that it is outside municipal limits.
    return t('placeLine.in', { place: place.label });
  }
  return t('placeLine.near', {
    place: place.label,
    distance: formatDroneDistance(place.distanceKm ?? 0, distanceUnit, locale),
  });
}

export interface PlaceLineProps {
  lat: number | null | undefined;
  lon: number | null | undefined;
  className?: string;
}

/** "In …" / "Outside …" / "Near …" line for a positioned node. */
export function PlaceLine({ lat, lon, className }: PlaceLineProps) {
  const { t, i18n } = useTranslation();
  const distanceUnit = useDisplayUnitsStore((s) => s.units.distance);
  const place = usePlaceAt(lat, lon);
  const text = placeLineText(place, t, distanceUnit, i18n.language);
  if (!text) return null;
  return (
    <div className={className ?? 'text-muted text-2xs'} title={place?.label ?? text}>
      {text}
    </div>
  );
}
