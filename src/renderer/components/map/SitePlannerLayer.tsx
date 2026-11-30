import { Fragment } from 'react';
import { Circle, CircleMarker } from 'react-leaflet';

import { estimateMaxRangeM, siteToLinkBudgetParams } from '@/shared/sitePlanner/linkBudget';
import type { SitePlannerSite } from '@/shared/sitePlanner/types';

export function SitePlannerLayer({
  sites,
  linkSelectionIds,
}: {
  sites: readonly SitePlannerSite[];
  linkSelectionIds: readonly string[];
}): React.JSX.Element {
  return (
    <>
      {sites.map((site) => {
        const rangeM = estimateMaxRangeM(siteToLinkBudgetParams(site));
        const selected = linkSelectionIds.includes(site.id);
        const color = selected ? '#22c55e' : '#38bdf8';
        return (
          <Fragment key={site.id}>
            {rangeM > 0 ? (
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
