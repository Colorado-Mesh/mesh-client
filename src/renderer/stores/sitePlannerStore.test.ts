// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';

import {
  loadSitesFromMapOverlay,
  persistSitesToMapOverlay,
} from '@/renderer/lib/sitePlanner/persistSitesOverlay';
import { useMapOverlayStore } from '@/renderer/stores/mapOverlayStore';
import { REGISTERED_MESH_PROTOCOLS } from '@/shared/meshProtocol';
import { SITE_PLANNER_OVERLAY_ID, sitePlannerOverlayId } from '@/shared/sitePlanner/types';

import { useSitePlannerStore } from './sitePlannerStore';

function site(id: string, name: string) {
  return {
    id,
    name,
    lat: 40,
    lon: -105,
    antennaHeightM: 5,
    groundElevationM: null,
    frequencyMhz: 915 as const,
    spreadingFactor: 9 as const,
    bandwidthKhz: 125 as const,
    txPowerDbm: 22,
  };
}

function emptySitesByProtocol(): Record<(typeof REGISTERED_MESH_PROTOCOLS)[number], never[]> {
  const out = {} as Record<(typeof REGISTERED_MESH_PROTOCOLS)[number], never[]>;
  for (const protocol of REGISTERED_MESH_PROTOCOLS) {
    out[protocol] = [];
  }
  return out;
}

function emptyLinkSelectionByProtocol(): Record<
  (typeof REGISTERED_MESH_PROTOCOLS)[number],
  never[]
> {
  const out = {} as Record<(typeof REGISTERED_MESH_PROTOCOLS)[number], never[]>;
  for (const protocol of REGISTERED_MESH_PROTOCOLS) {
    out[protocol] = [];
  }
  return out;
}

describe('sitePlannerStore + persistSitesOverlay', () => {
  beforeEach(() => {
    useMapOverlayStore.setState({ layers: [] });
    useSitePlannerStore.setState({
      sitesByProtocol: emptySitesByProtocol(),
      linkSelectionIdsByProtocol: emptyLinkSelectionByProtocol(),
    });
  });

  it('keeps sites isolated per protocol and removes them from the overlay', () => {
    useSitePlannerStore.getState().addSite('meshcore', { lat: 40, lon: -105 });
    useSitePlannerStore.getState().addSite('meshtastic', { lat: 41, lon: -104 });
    expect(useSitePlannerStore.getState().sitesByProtocol.meshcore).toHaveLength(1);
    expect(useSitePlannerStore.getState().sitesByProtocol.meshtastic).toHaveLength(1);

    const meshcoreId = useSitePlannerStore.getState().sitesByProtocol.meshcore[0].id;
    useSitePlannerStore.getState().removeSite('meshcore', meshcoreId);
    expect(useSitePlannerStore.getState().sitesByProtocol.meshcore).toEqual([]);
    expect(useSitePlannerStore.getState().sitesByProtocol.meshtastic).toHaveLength(1);
    expect(
      useMapOverlayStore
        .getState()
        .layers.some((layer) => layer.id === sitePlannerOverlayId('meshcore')),
    ).toBe(false);
    expect(
      useMapOverlayStore
        .getState()
        .layers.some((layer) => layer.id === sitePlannerOverlayId('meshtastic')),
    ).toBe(true);
  });

  it('stores and loads sites per protocol', () => {
    persistSitesToMapOverlay([site('a', 'A')], 'meshcore');
    persistSitesToMapOverlay([site('b', 'B')], 'meshtastic');
    expect(loadSitesFromMapOverlay('meshcore').map((s) => s.id)).toEqual(['a']);
    expect(loadSitesFromMapOverlay('meshtastic').map((s) => s.id)).toEqual(['b']);
    expect(
      useMapOverlayStore
        .getState()
        .layers.map((layer) => layer.id)
        .sort(),
    ).toEqual([sitePlannerOverlayId('meshcore'), sitePlannerOverlayId('meshtastic')].sort());
  });

  it('removes the protocol overlay when the site list is cleared', () => {
    persistSitesToMapOverlay([site('a', 'A')], 'meshcore');
    persistSitesToMapOverlay([], 'meshcore');
    expect(loadSitesFromMapOverlay('meshcore')).toEqual([]);
    expect(
      useMapOverlayStore
        .getState()
        .layers.some((layer) => layer.id === sitePlannerOverlayId('meshcore')),
    ).toBe(false);
  });

  it('migrates the legacy app-wide overlay into the first protocol that loads it', () => {
    useMapOverlayStore.getState().addLayer({
      id: SITE_PLANNER_OVERLAY_ID,
      name: 'Site plan',
      geojson: {
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            properties: {
              kind: 'meshClientSitePlanner',
              siteId: 'legacy',
              name: 'Legacy',
              antennaHeightM: 5,
              groundElevationM: null,
              frequencyMhz: 915,
              spreadingFactor: 9,
              bandwidthKhz: 125,
              txPowerDbm: 22,
            },
            geometry: { type: 'Point', coordinates: [-105, 40] },
          },
        ],
      },
      visible: true,
      opacity: 0.85,
    });
    expect(loadSitesFromMapOverlay('reticulum').map((s) => s.id)).toEqual(['legacy']);
    expect(
      useMapOverlayStore.getState().layers.some((layer) => layer.id === SITE_PLANNER_OVERLAY_ID),
    ).toBe(false);
    expect(loadSitesFromMapOverlay('meshcore')).toEqual([]);
  });
});
