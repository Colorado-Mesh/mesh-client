import { create } from 'zustand';

import {
  loadSitesFromMapOverlay,
  persistSitesToMapOverlay,
} from '@/renderer/lib/sitePlanner/persistSitesOverlay';
import {
  SITE_PLANNER_BANDWIDTHS_KHZ,
  SITE_PLANNER_SPREADING_FACTORS,
  type SitePlannerFrequencyMhz,
} from '@/shared/sitePlanner/linkBudget';
import type { SitePlannerDefaults, SitePlannerSite } from '@/shared/sitePlanner/types';

export interface SitePlannerState {
  sites: SitePlannerSite[];
  defaults: SitePlannerDefaults;
  linkSelectionIds: string[];
  hydrateFromOverlay: () => void;
  setDefaults: (partial: Partial<SitePlannerDefaults>) => void;
  addSite: (partial: Pick<SitePlannerSite, 'lat' | 'lon'> & Partial<SitePlannerSite>) => void;
  removeSite: (id: string) => void;
  toggleLinkSelection: (id: string) => void;
  clearLinkSelection: () => void;
}

const DEFAULTS: SitePlannerDefaults = {
  antennaHeightM: 5,
  frequencyMhz: 915,
  spreadingFactor: 9,
  bandwidthKhz: 125,
  txPowerDbm: 22,
};

function newSiteId(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `site-${Date.now()}`;
}

function commitSites(sites: SitePlannerSite[]): void {
  persistSitesToMapOverlay(sites);
}

export const useSitePlannerStore = create<SitePlannerState>((set) => ({
  sites: [],
  defaults: DEFAULTS,
  linkSelectionIds: [],
  hydrateFromOverlay: () => {
    set({ sites: loadSitesFromMapOverlay() });
  },
  setDefaults: (partial) => {
    set((state) => ({ defaults: { ...state.defaults, ...partial } }));
  },
  addSite: (partial) => {
    set((state) => {
      const defaults = state.defaults;
      const site: SitePlannerSite = {
        id: partial.id ?? newSiteId(),
        name: partial.name ?? `Site ${state.sites.length + 1}`,
        lat: partial.lat,
        lon: partial.lon,
        antennaHeightM: partial.antennaHeightM ?? defaults.antennaHeightM,
        groundElevationM: partial.groundElevationM ?? null,
        frequencyMhz: partial.frequencyMhz ?? defaults.frequencyMhz,
        spreadingFactor: partial.spreadingFactor ?? defaults.spreadingFactor,
        bandwidthKhz: partial.bandwidthKhz ?? defaults.bandwidthKhz,
        txPowerDbm: partial.txPowerDbm ?? defaults.txPowerDbm,
      };
      const sites = [...state.sites, site];
      commitSites(sites);
      return { sites };
    });
  },
  removeSite: (id) => {
    set((state) => {
      const sites = state.sites.filter((site) => site.id !== id);
      const linkSelectionIds = state.linkSelectionIds.filter((entry) => entry !== id);
      commitSites(sites);
      return { sites, linkSelectionIds };
    });
  },
  toggleLinkSelection: (id) => {
    set((state) => {
      if (state.linkSelectionIds.includes(id)) {
        return { linkSelectionIds: state.linkSelectionIds.filter((entry) => entry !== id) };
      }
      return { linkSelectionIds: [...state.linkSelectionIds, id].slice(-2) };
    });
  },
  clearLinkSelection: () => {
    set({ linkSelectionIds: [] });
  },
}));

export const SITE_PLANNER_SF_OPTIONS = SITE_PLANNER_SPREADING_FACTORS;
export const SITE_PLANNER_BW_OPTIONS = SITE_PLANNER_BANDWIDTHS_KHZ;
export const SITE_PLANNER_FREQ_OPTIONS: SitePlannerFrequencyMhz[] = [433, 868, 915];
