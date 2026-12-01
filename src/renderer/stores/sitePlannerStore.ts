import { create } from 'zustand';

import {
  loadSitesFromMapOverlay,
  persistSitesToMapOverlay,
} from '@/renderer/lib/sitePlanner/persistSitesOverlay';
import type { MeshProtocol } from '@/shared/meshProtocol';
import { REGISTERED_MESH_PROTOCOLS } from '@/shared/meshProtocol';
import {
  SITE_PLANNER_BANDWIDTHS_KHZ,
  SITE_PLANNER_SPREADING_FACTORS,
  type SitePlannerFrequencyMhz,
} from '@/shared/sitePlanner/linkBudget';
import type { SitePlannerDefaults, SitePlannerSite } from '@/shared/sitePlanner/types';

export interface SitePlannerState {
  sitesByProtocol: Record<MeshProtocol, SitePlannerSite[]>;
  linkSelectionIdsByProtocol: Record<MeshProtocol, string[]>;
  defaultsByProtocol: Record<MeshProtocol, SitePlannerDefaults>;
  hydrateProtocol: (protocol: MeshProtocol) => void;
  setDefaults: (protocol: MeshProtocol, partial: Partial<SitePlannerDefaults>) => void;
  addSite: (
    protocol: MeshProtocol,
    partial: Pick<SitePlannerSite, 'lat' | 'lon'> & Partial<SitePlannerSite>,
  ) => void;
  removeSite: (protocol: MeshProtocol, id: string) => void;
  toggleLinkSelection: (protocol: MeshProtocol, id: string) => void;
  clearLinkSelection: (protocol: MeshProtocol) => void;
}

const DEFAULTS: SitePlannerDefaults = {
  antennaHeightM: 5,
  frequencyMhz: 915,
  spreadingFactor: 9,
  bandwidthKhz: 125,
  txPowerDbm: 22,
};

function emptySitesByProtocol(): Record<MeshProtocol, SitePlannerSite[]> {
  const out = {} as Record<MeshProtocol, SitePlannerSite[]>;
  for (const protocol of REGISTERED_MESH_PROTOCOLS) {
    out[protocol] = [];
  }
  return out;
}

function emptyLinkSelectionByProtocol(): Record<MeshProtocol, string[]> {
  const out = {} as Record<MeshProtocol, string[]>;
  for (const protocol of REGISTERED_MESH_PROTOCOLS) {
    out[protocol] = [];
  }
  return out;
}

function defaultsByProtocol(): Record<MeshProtocol, SitePlannerDefaults> {
  const out = {} as Record<MeshProtocol, SitePlannerDefaults>;
  for (const protocol of REGISTERED_MESH_PROTOCOLS) {
    out[protocol] = { ...DEFAULTS };
  }
  return out;
}

function newSiteId(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `site-${Date.now()}`;
}

export const useSitePlannerStore = create<SitePlannerState>((set) => ({
  sitesByProtocol: emptySitesByProtocol(),
  linkSelectionIdsByProtocol: emptyLinkSelectionByProtocol(),
  defaultsByProtocol: defaultsByProtocol(),
  hydrateProtocol: (protocol) => {
    const sites = loadSitesFromMapOverlay(protocol);
    set((state) => ({
      sitesByProtocol: { ...state.sitesByProtocol, [protocol]: sites },
    }));
  },
  setDefaults: (protocol, partial) => {
    set((state) => ({
      defaultsByProtocol: {
        ...state.defaultsByProtocol,
        [protocol]: { ...state.defaultsByProtocol[protocol], ...partial },
      },
    }));
  },
  addSite: (protocol, partial) => {
    set((state) => {
      const defaults = state.defaultsByProtocol[protocol];
      const previous = state.sitesByProtocol[protocol] ?? [];
      const site: SitePlannerSite = {
        id: partial.id ?? newSiteId(),
        name: partial.name ?? `Site ${previous.length + 1}`,
        lat: partial.lat,
        lon: partial.lon,
        antennaHeightM: partial.antennaHeightM ?? defaults.antennaHeightM,
        groundElevationM: partial.groundElevationM ?? null,
        frequencyMhz: partial.frequencyMhz ?? defaults.frequencyMhz,
        spreadingFactor: partial.spreadingFactor ?? defaults.spreadingFactor,
        bandwidthKhz: partial.bandwidthKhz ?? defaults.bandwidthKhz,
        txPowerDbm: partial.txPowerDbm ?? defaults.txPowerDbm,
      };
      const sites = [...previous, site];
      persistSitesToMapOverlay(sites, protocol);
      return {
        sitesByProtocol: { ...state.sitesByProtocol, [protocol]: sites },
      };
    });
  },
  removeSite: (protocol, id) => {
    set((state) => {
      const previous = state.sitesByProtocol[protocol] ?? [];
      const sites = previous.filter((site) => site.id !== id);
      const linkSelectionIds = (state.linkSelectionIdsByProtocol[protocol] ?? []).filter(
        (entry) => entry !== id,
      );
      persistSitesToMapOverlay(sites, protocol);
      return {
        sitesByProtocol: { ...state.sitesByProtocol, [protocol]: sites },
        linkSelectionIdsByProtocol: {
          ...state.linkSelectionIdsByProtocol,
          [protocol]: linkSelectionIds,
        },
      };
    });
  },
  toggleLinkSelection: (protocol, id) => {
    set((state) => {
      const current = state.linkSelectionIdsByProtocol[protocol] ?? [];
      const linkSelectionIds = current.includes(id)
        ? current.filter((entry) => entry !== id)
        : [...current, id].slice(-2);
      return {
        linkSelectionIdsByProtocol: {
          ...state.linkSelectionIdsByProtocol,
          [protocol]: linkSelectionIds,
        },
      };
    });
  },
  clearLinkSelection: (protocol) => {
    set((state) => ({
      linkSelectionIdsByProtocol: {
        ...state.linkSelectionIdsByProtocol,
        [protocol]: [],
      },
    }));
  },
}));

export const SITE_PLANNER_SF_OPTIONS = SITE_PLANNER_SPREADING_FACTORS;
export const SITE_PLANNER_BW_OPTIONS = SITE_PLANNER_BANDWIDTHS_KHZ;
export const SITE_PLANNER_FREQ_OPTIONS: SitePlannerFrequencyMhz[] = [433, 868, 915];
