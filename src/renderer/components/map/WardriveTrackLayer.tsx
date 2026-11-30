import { Polyline } from 'react-leaflet';

import { useWardriveStore } from '@/renderer/stores/wardriveStore';

/** GPS track for the active or previewed wardrive session (separate from site planner overlays). */
export function WardriveTrackLayer(): React.JSX.Element | null {
  const showTrack = useWardriveStore((s) => s.showTrack);
  const trackPoints = useWardriveStore((s) => s.trackPoints);
  if (!showTrack || trackPoints.length < 2) return null;
  const positions = trackPoints
    .filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lon))
    .map((p) => [p.lat, p.lon] as [number, number]);
  if (positions.length < 2) return null;
  return (
    <Polyline positions={positions} pathOptions={{ color: '#f97316', weight: 4, opacity: 0.85 }} />
  );
}
