import { Circle, Polygon, Tooltip } from 'react-leaflet';

import {
  type PlottedNodePosition,
  useAlertSectorWatcher,
} from '@/renderer/hooks/useAlertSectorWatcher';
import { type AlertSector, useAlertSectorStore } from '@/renderer/stores/alertSectorStore';

export type { PlottedNodePosition };

/** Renders visible alert sectors from {@link useAlertSectorStore}. */
export function AlertSectorsLayer({
  plottedNodes = [],
}: {
  plottedNodes?: readonly PlottedNodePosition[];
}): React.JSX.Element {
  const sectors: readonly AlertSector[] = useAlertSectorStore((s) => s.sectors);
  useAlertSectorWatcher(plottedNodes);

  return (
    <>
      {sectors
        .filter((s) => s.visible)
        .map((sector) => {
          const color = sector.muted ? '#64748b' : '#f97316';
          if (sector.shape.kind === 'circle') {
            return (
              <Circle
                key={sector.id}
                center={[sector.shape.center.lat, sector.shape.center.lon]}
                radius={sector.shape.radiusM}
                pathOptions={{
                  color,
                  weight: 2,
                  fillColor: color,
                  fillOpacity: 0.1,
                  dashArray: sector.muted ? '4 4' : undefined,
                }}
              >
                <Tooltip>{sector.name}</Tooltip>
              </Circle>
            );
          }
          const positions = sector.shape.ring.map((p) => [p.lat, p.lon] as [number, number]);
          return (
            <Polygon
              key={sector.id}
              positions={positions}
              pathOptions={{
                color,
                weight: 2,
                fillColor: color,
                fillOpacity: 0.1,
                dashArray: sector.muted ? '4 4' : undefined,
              }}
            >
              <Tooltip>{sector.name}</Tooltip>
            </Polygon>
          );
        })}
    </>
  );
}
