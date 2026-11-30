import { DomEvent } from 'leaflet';
import { createContext, type ReactNode, useContext, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';

/**
 * Offset below Locate Me (marginTop 80px, ~32px control). Measure / LOS / Site plan /
 * Wardrive share one flex column so an open panel pushes siblings down instead of
 * overlapping via hardcoded per-tool offsets.
 */
export const MAP_LEFT_TOOL_RAIL_MARGIN_TOP_PX = 120;

const MapLeftToolRailTargetContext = createContext<HTMLElement | null>(null);

/**
 * Portal tool chrome (button + panel) into the shared left rail. Map layers stay as
 * MapContainer siblings so they are not DOM descendants of the Leaflet control
 * (`_leaflet_disable_click` walk). Without a rail (unit tests), renders `chrome` inline.
 */
export function MapLeftToolSlot({ chrome }: { chrome: ReactNode }): React.JSX.Element {
  const target = useContext(MapLeftToolRailTargetContext);
  if (!target) {
    return <>{chrome}</>;
  }
  return <>{createPortal(chrome, target)}</>;
}

/**
 * Single Leaflet top-left stack for map function tools. Children mount only after the
 * rail DOM exists so chrome never paints as unpositioned MapContainer content.
 * Wrap button/panel UI in `MapLeftToolSlot`; keep Polyline/Circle/layers outside the slot.
 */
export function MapLeftToolRail({ children }: { children: ReactNode }): React.JSX.Element {
  const [target, setTarget] = useState<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!target) return;
    DomEvent.disableClickPropagation(target);
    DomEvent.disableScrollPropagation(target);
    return () => {
      DomEvent.off(target);
    };
  }, [target]);

  return (
    <>
      <div className="leaflet-top leaflet-left" style={{ pointerEvents: 'none' }}>
        <div
          ref={setTarget}
          className="leaflet-control flex flex-col items-start gap-1"
          style={{ marginTop: `${MAP_LEFT_TOOL_RAIL_MARGIN_TOP_PX}px`, pointerEvents: 'auto' }}
          data-testid="map-left-tool-rail"
        />
      </div>
      {target ? (
        <MapLeftToolRailTargetContext.Provider value={target}>
          {children}
        </MapLeftToolRailTargetContext.Provider>
      ) : null}
    </>
  );
}
