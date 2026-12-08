import { create } from 'zustand';

import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';

import {
  APP_SETTINGS_STORAGE_KEY,
  getAppSettingsRaw,
  mergeAppSetting,
} from '../lib/appSettingsStorage';
import { isMapSensorMetric, type MapSensorMetric } from '../lib/environmentSensorDisplay';
import {
  DEFAULT_MAP_BASEMAP_ID,
  isValidMapBasemapId,
  type MapBasemapId,
} from '../lib/mapBasemapUtils';
import { parseStoredJson } from '../lib/parseStoredJson';

interface MapLayerPersisted {
  mapBasemapId?: unknown;
  mapBasemapAutoDayNight?: unknown;
  mapShowNodes?: unknown;
  mapShowWaypoints?: unknown;
  mapShowMgrsGrid?: unknown;
  mapShowIncidents?: unknown;
  mapShowSensors?: unknown;
  mapSensorMetric?: unknown;
  mapShowTakContacts?: unknown;
  mapShowWeatherForecasts?: unknown;
  mapShowRadar?: unknown;
  mapShowWeatherTemperature?: unknown;
  mapShowWeatherWind?: unknown;
  mapShowMeasuredRfLinks?: unknown;
  mapShowBusyPaths?: unknown;
  mapShowHearability?: unknown;
  mapShowWhoCanHearMe?: unknown;
  mapShowAlertSectors?: unknown;
  mapCrisisMode?: unknown;
  mapMeasuredRfMaxAgeHours?: unknown;
}

export function readPersistedBoolean(value: unknown, defaultValue: boolean): boolean {
  return typeof value === 'boolean' ? value : defaultValue;
}

function readPersistedHours(value: unknown, defaultValue: number | null): number | null {
  if (value === null) return null;
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
  return defaultValue;
}

function loadPersisted(): {
  basemapId: MapBasemapId;
  basemapAutoDayNight: boolean;
  showNodes: boolean;
  showWaypoints: boolean;
  showMgrsGrid: boolean;
  showIncidents: boolean;
  showSensors: boolean;
  sensorMetric: MapSensorMetric;
  showTakContacts: boolean;
  showWeatherForecasts: boolean;
  showRadar: boolean;
  showWeatherTemperature: boolean;
  showWeatherWind: boolean;
  showMeasuredRfLinks: boolean;
  showBusyPaths: boolean;
  showHearability: boolean;
  showWhoCanHearMe: boolean;
  showAlertSectors: boolean;
  crisisMode: boolean;
  measuredRfMaxAgeHours: number | null;
} {
  const settings = parseStoredJson<MapLayerPersisted>(
    getAppSettingsRaw(),
    'mapLayerStore loadPersisted',
  );
  return {
    basemapId:
      settings?.mapBasemapId != null && isValidMapBasemapId(settings.mapBasemapId)
        ? settings.mapBasemapId
        : DEFAULT_MAP_BASEMAP_ID,
    basemapAutoDayNight: readPersistedBoolean(settings?.mapBasemapAutoDayNight, false),
    showNodes: readPersistedBoolean(settings?.mapShowNodes, true),
    showWaypoints: readPersistedBoolean(settings?.mapShowWaypoints, true),
    showMgrsGrid: readPersistedBoolean(settings?.mapShowMgrsGrid, false),
    showIncidents: readPersistedBoolean(settings?.mapShowIncidents, true),
    showSensors: readPersistedBoolean(settings?.mapShowSensors, false),
    sensorMetric: isMapSensorMetric(settings?.mapSensorMetric)
      ? settings.mapSensorMetric
      : 'temperature',
    showTakContacts: readPersistedBoolean(settings?.mapShowTakContacts, true),
    showWeatherForecasts: readPersistedBoolean(settings?.mapShowWeatherForecasts, true),
    showRadar: readPersistedBoolean(settings?.mapShowRadar, false),
    showWeatherTemperature: readPersistedBoolean(settings?.mapShowWeatherTemperature, false),
    showWeatherWind: readPersistedBoolean(settings?.mapShowWeatherWind, false),
    showMeasuredRfLinks: readPersistedBoolean(settings?.mapShowMeasuredRfLinks, false),
    showBusyPaths: readPersistedBoolean(settings?.mapShowBusyPaths, false),
    showHearability: readPersistedBoolean(settings?.mapShowHearability, false),
    showWhoCanHearMe: readPersistedBoolean(settings?.mapShowWhoCanHearMe, false),
    showAlertSectors: readPersistedBoolean(settings?.mapShowAlertSectors, true),
    crisisMode: readPersistedBoolean(settings?.mapCrisisMode, false),
    measuredRfMaxAgeHours: readPersistedHours(settings?.mapMeasuredRfMaxAgeHours, null),
  };
}

export interface MapLayerState {
  basemapId: MapBasemapId;
  /** When true, OSM-family maps keep osm tile cache and toggle dark CSS by local clock. */
  basemapAutoDayNight: boolean;
  showNodes: boolean;
  showWaypoints: boolean;
  showMgrsGrid: boolean;
  showIncidents: boolean;
  showSensors: boolean;
  sensorMetric: MapSensorMetric;
  showTakContacts: boolean;
  showWeatherForecasts: boolean;
  showRadar: boolean;
  showWeatherTemperature: boolean;
  showWeatherWind: boolean;
  showMeasuredRfLinks: boolean;
  showBusyPaths: boolean;
  showHearability: boolean;
  showWhoCanHearMe: boolean;
  showAlertSectors: boolean;
  /** High-contrast crisis chrome; forces incidents on. No RF side effects. */
  crisisMode: boolean;
  /** Hours window for measured RF edges; null = no age filter. */
  measuredRfMaxAgeHours: number | null;
  layersPanelOpen: boolean;
  setBasemapId: (id: MapBasemapId) => void;
  setBasemapAutoDayNight: (enabled: boolean) => void;
  setShowNodes: (enabled: boolean) => void;
  setShowWaypoints: (enabled: boolean) => void;
  setShowMgrsGrid: (enabled: boolean) => void;
  setShowIncidents: (enabled: boolean) => void;
  setShowSensors: (enabled: boolean) => void;
  setSensorMetric: (metric: MapSensorMetric) => void;
  setShowTakContacts: (enabled: boolean) => void;
  setShowWeatherForecasts: (enabled: boolean) => void;
  setShowRadar: (enabled: boolean) => void;
  setShowWeatherTemperature: (enabled: boolean) => void;
  setShowWeatherWind: (enabled: boolean) => void;
  setShowMeasuredRfLinks: (enabled: boolean) => void;
  setShowBusyPaths: (enabled: boolean) => void;
  setShowHearability: (enabled: boolean) => void;
  setShowWhoCanHearMe: (enabled: boolean) => void;
  setShowAlertSectors: (enabled: boolean) => void;
  setCrisisMode: (enabled: boolean) => void;
  setMeasuredRfMaxAgeHours: (hours: number | null) => void;
  setLayersPanelOpen: (open: boolean) => void;
  hydrateFromDatabase: () => Promise<void>;
}

const initial = loadPersisted();

function persistBasemapToDatabase(basemapId: MapBasemapId): void {
  void window.electronAPI.appSettings.set('mapBasemapId', basemapId).catch((e: unknown) => {
    console.warn(
      'mcL1417 [mapLayerStore] appSettings.set mapBasemapId failed ' + errLikeToLogString(e),
    );
  });
}

export const useMapLayerStore = create<MapLayerState>((set, get) => ({
  basemapId: initial.basemapId,
  basemapAutoDayNight: initial.basemapAutoDayNight,
  showNodes: initial.showNodes,
  showWaypoints: initial.showWaypoints,
  showMgrsGrid: initial.showMgrsGrid,
  showIncidents: initial.showIncidents,
  showSensors: initial.showSensors,
  sensorMetric: initial.sensorMetric,
  showTakContacts: initial.showTakContacts,
  showWeatherForecasts: initial.showWeatherForecasts,
  showRadar: initial.showRadar,
  showWeatherTemperature: initial.showWeatherTemperature,
  showWeatherWind: initial.showWeatherWind,
  showMeasuredRfLinks: initial.showMeasuredRfLinks,
  showBusyPaths: initial.showBusyPaths,
  showHearability: initial.showHearability,
  showWhoCanHearMe: initial.showWhoCanHearMe,
  showAlertSectors: initial.showAlertSectors,
  crisisMode: initial.crisisMode,
  measuredRfMaxAgeHours: initial.measuredRfMaxAgeHours,
  layersPanelOpen: false,
  setBasemapId: (basemapId) => {
    mergeAppSetting('mapBasemapId', basemapId, 'mapLayerStore setBasemapId');
    persistBasemapToDatabase(basemapId);
    // Non-OSM / custom picks win over auto day/night presentation.
    const clearAuto = basemapId !== 'osm' && basemapId !== 'dark';
    if (clearAuto && get().basemapAutoDayNight) {
      mergeAppSetting('mapBasemapAutoDayNight', false, 'mapLayerStore setBasemapId clearAuto');
      set({ basemapId, basemapAutoDayNight: false });
      return;
    }
    set({ basemapId });
  },
  setBasemapAutoDayNight: (basemapAutoDayNight) => {
    mergeAppSetting(
      'mapBasemapAutoDayNight',
      basemapAutoDayNight,
      'mapLayerStore setBasemapAutoDayNight',
    );
    set({ basemapAutoDayNight });
  },
  setShowNodes: (showNodes) => {
    mergeAppSetting('mapShowNodes', showNodes, 'mapLayerStore setShowNodes');
    set({ showNodes });
  },
  setShowWaypoints: (showWaypoints) => {
    mergeAppSetting('mapShowWaypoints', showWaypoints, 'mapLayerStore setShowWaypoints');
    set({ showWaypoints });
  },
  setShowMgrsGrid: (showMgrsGrid) => {
    mergeAppSetting('mapShowMgrsGrid', showMgrsGrid, 'mapLayerStore setShowMgrsGrid');
    set({ showMgrsGrid });
  },
  setShowIncidents: (showIncidents) => {
    mergeAppSetting('mapShowIncidents', showIncidents, 'mapLayerStore setShowIncidents');
    set({ showIncidents });
  },
  setShowSensors: (showSensors) => {
    mergeAppSetting('mapShowSensors', showSensors, 'mapLayerStore setShowSensors');
    set({ showSensors });
  },
  setSensorMetric: (sensorMetric) => {
    mergeAppSetting('mapSensorMetric', sensorMetric, 'mapLayerStore setSensorMetric');
    set({ sensorMetric });
  },
  setShowTakContacts: (showTakContacts) => {
    mergeAppSetting('mapShowTakContacts', showTakContacts, 'mapLayerStore setShowTakContacts');
    set({ showTakContacts });
  },
  setShowWeatherForecasts: (showWeatherForecasts) => {
    mergeAppSetting(
      'mapShowWeatherForecasts',
      showWeatherForecasts,
      'mapLayerStore setShowWeatherForecasts',
    );
    set({ showWeatherForecasts });
  },
  setShowRadar: (showRadar) => {
    mergeAppSetting('mapShowRadar', showRadar, 'mapLayerStore setShowRadar');
    set({ showRadar });
  },
  setShowWeatherTemperature: (showWeatherTemperature) => {
    mergeAppSetting(
      'mapShowWeatherTemperature',
      showWeatherTemperature,
      'mapLayerStore setShowWeatherTemperature',
    );
    set({ showWeatherTemperature });
  },
  setShowWeatherWind: (showWeatherWind) => {
    mergeAppSetting('mapShowWeatherWind', showWeatherWind, 'mapLayerStore setShowWeatherWind');
    set({ showWeatherWind });
  },
  setShowMeasuredRfLinks: (showMeasuredRfLinks) => {
    mergeAppSetting(
      'mapShowMeasuredRfLinks',
      showMeasuredRfLinks,
      'mapLayerStore setShowMeasuredRfLinks',
    );
    set({ showMeasuredRfLinks });
  },
  setShowBusyPaths: (showBusyPaths) => {
    mergeAppSetting('mapShowBusyPaths', showBusyPaths, 'mapLayerStore setShowBusyPaths');
    set({ showBusyPaths });
  },
  setShowHearability: (showHearability) => {
    mergeAppSetting('mapShowHearability', showHearability, 'mapLayerStore setShowHearability');
    set({ showHearability });
  },
  setShowWhoCanHearMe: (showWhoCanHearMe) => {
    mergeAppSetting('mapShowWhoCanHearMe', showWhoCanHearMe, 'mapLayerStore setShowWhoCanHearMe');
    set({ showWhoCanHearMe });
  },
  setShowAlertSectors: (showAlertSectors) => {
    mergeAppSetting('mapShowAlertSectors', showAlertSectors, 'mapLayerStore setShowAlertSectors');
    set({ showAlertSectors });
  },
  setCrisisMode: (crisisMode) => {
    mergeAppSetting('mapCrisisMode', crisisMode, 'mapLayerStore setCrisisMode');
    if (crisisMode) {
      mergeAppSetting('mapShowIncidents', true, 'mapLayerStore setCrisisMode incidents');
      set({ crisisMode, showIncidents: true });
      return;
    }
    set({ crisisMode });
  },
  setMeasuredRfMaxAgeHours: (measuredRfMaxAgeHours) => {
    mergeAppSetting(
      'mapMeasuredRfMaxAgeHours',
      measuredRfMaxAgeHours,
      'mapLayerStore setMeasuredRfMaxAgeHours',
    );
    set({ measuredRfMaxAgeHours });
  },
  setLayersPanelOpen: (layersPanelOpen) => {
    set({ layersPanelOpen });
  },
  hydrateFromDatabase: async () => {
    try {
      const db = await window.electronAPI.appSettings.getAll();
      const fromDb = db.mapBasemapId;
      if (fromDb != null && isValidMapBasemapId(fromDb)) {
        if (get().basemapId !== fromDb) {
          mergeAppSetting('mapBasemapId', fromDb, 'mapLayerStore hydrateFromDatabase');
          set({ basemapId: fromDb });
        }
        return;
      }
      persistBasemapToDatabase(get().basemapId);
    } catch (e) {
      console.warn('mcL1418 [mapLayerStore] hydrateFromDatabase failed ' + errLikeToLogString(e));
    }
  },
}));

// Keep basemap selection in sync across renderer windows (main window <-> Live Map pop-out).
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e: StorageEvent) => {
    if (e.key !== null && e.key !== APP_SETTINGS_STORAGE_KEY) return;
    const settings = parseStoredJson<MapLayerPersisted>(
      e.newValue ?? getAppSettingsRaw(),
      'mapLayerStore storage sync',
    );
    const patch: Partial<MapLayerState> = {};
    const next = settings?.mapBasemapId;
    if (
      next != null &&
      isValidMapBasemapId(next) &&
      useMapLayerStore.getState().basemapId !== next
    ) {
      patch.basemapId = next;
    }
    if (typeof settings?.mapBasemapAutoDayNight === 'boolean') {
      const auto = settings.mapBasemapAutoDayNight;
      if (useMapLayerStore.getState().basemapAutoDayNight !== auto) {
        patch.basemapAutoDayNight = auto;
      }
    }
    if (Object.keys(patch).length > 0) useMapLayerStore.setState(patch);
  });
}
