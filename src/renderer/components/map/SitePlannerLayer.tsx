import { Fragment } from 'react';
import { Circle, CircleMarker, Polygon } from 'react-leaflet';

import { estimateMaxRangeM, siteToLinkBudgetParams } from '@/shared/sitePlanner/linkBudget';
import type { TerrainCoveragePolygonResult } from '@/shared/sitePlanner/terrainCoveragePolygon';
import type { SitePlannerSite } from '@/shared/sitePlanner/types';

export function SitePlannerLayer({
  sites,
  linkSelectionIds,
  terrainCoverageBySiteId,
}: {
  sites: readonly SitePlannerSite[];
  linkSelectionIds: readonly string[];
  /** When present, draw DEM polygons instead of FSPL circles for those sites. */
  terrainCoverageBySiteId?: ReadonlyMap<string, TerrainCoveragePolygonResult>;
}): React.JSX.Element {
  return (
    <>
      {sites.map((site) => {
        const rangeM = estimateMaxRangeM(siteToLinkBudgetParams(site));
        const selected = linkSelectionIds.includes(site.id);
        const color = selected ? '#22c55e' : '#38bdf8';
        const coverage = terrainCoverageBySiteId?.get(site.id);
        return (
          <Fragment key={site.id}>
            {coverage && coverage.ring.length >= 4 ? (
              <Polygon
                positions={coverage.ring.map((p) => [p.lat, p.lon] as [number, number])}
                pathOptions={{
                  color,
                  weight: 1.5,
                  fillColor: color,
                  fillOpacity: coverage.approximate ? 0.05 : 0.1,
                  opacity: 0.65,
                  dashArray: coverage.approximate ? '4 4' : undefined,
                }}
              />
            ) : rangeM > 0 ? (
              <Circle
                center={[site.lat, site.lon]}
                radius={rangeM}
                pathOptions={{
                  color,
                  weight: 1.5,
                  fillColor: color,
                  fillOpacity: 0.08,
                  opacity: 0.55,
                }}
              />
            ) : null}
            <CircleMarker
              center={[site.lat, site.lon]}
              radius={7}
              pathOptions={{ color, fillColor: color, fillOpacity: 0.85, weight: 2 }}
            />
          </Fragment>
        );
      })}
    </>
  );
}
