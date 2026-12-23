import { MAX_MESHCORE_OBSERVER_ANALYZERS } from '@/shared/meshcoreObserver';
import { MQTT_MAX_RECONNECT_ATTEMPTS } from '@/shared/meshtasticMqttReconnect';

import {
  COLORADO_MESH_HOST,
  EASTMESH_HOST,
  LETSMESH_HOST_EU,
  LETSMESH_HOST_US,
  MESHATSE_HOST,
  MESHCORE_CA_HOST_PRIMARY,
  MESHMAPPER_HOST,
  WAEV_HOST,
} from './letsMeshJwt';
import { MESHCORE_MQTT_DEFAULTS } from './meshcoreMqttDefaults';
import { applyMeshcoreMqttPreset, type MeshcoreMqttPreset } from './meshcoreMqttPresets';
import { normalizeMeshcoreIataTopicPrefix } from './meshcoreMqttTopicPrefix';
import {
  MESHCORE_OBSERVER_CHANGED_EVENT,
  MESHCORE_OBSERVER_OVERFLOW_STORAGE_KEY,
  MESHCORE_OBSERVER_STORAGE_KEY,
  readStoredMeshcoreObserver,
  readStoredMeshcoreObserverOverflowAnalyzers,
} from './meshcoreObserverFlags';
import { setRendererStorageItem } from './rendererStorage';
import type { MQTTSettings } from './types';

/** Analyzers that accept a login signed with the radio's own key, so none needs an account. */
export const MESHCORE_OBSERVER_ANALYZERS = [
  { id: 'letsmesh-us', preset: 'letsmesh', server: LETSMESH_HOST_US },
  { id: 'letsmesh-eu', preset: 'letsmesh', server: LETSMESH_HOST_EU },
  { id: 'meshmapper', preset: 'meshmapper', server: MESHMAPPER_HOST },
  { id: 'coloradomesh', preset: 'coloradomesh', server: COLORADO_MESH_HOST },
  { id: 'waev', preset: 'waev', server: WAEV_HOST },
  { id: 'meshatse', preset: 'meshatse', server: MESHATSE_HOST },
  { id: 'meshcoreca', preset: 'meshcoreca', server: MESHCORE_CA_HOST_PRIMARY },
  { id: 'eastmesh', preset: 'eastmesh', server: EASTMESH_HOST },
] as const satisfies readonly { id: string; preset: MeshcoreMqttPreset; server: string }[];

export type MeshcoreObserverAnalyzer = (typeof MESHCORE_OBSERVER_ANALYZERS)[number];
export type MeshcoreObserverAnalyzerId = MeshcoreObserverAnalyzer['id'];

export interface MeshcoreObserverSettings {
  enabled: boolean;
  /** `meshcore/{IATA}`, or empty until the user picks an area. */
  topicPrefix: string;
  analyzers: MeshcoreObserverAnalyzerId[];
}

function isMeshcoreObserverAnalyzerId(id: unknown): id is MeshcoreObserverAnalyzerId {
  return MESHCORE_OBSERVER_ANALYZERS.some((analyzer) => analyzer.id === id);
}

/** The last released build only reads the first three analyzers from the main record. */
const ROLLBACK_MESHCORE_OBSERVER_ANALYZER_LIMIT = 3;

function normalizeMeshcoreObserverAnalyzers(
  values: readonly unknown[],
): MeshcoreObserverAnalyzerId[] {
  return [...new Set(values)]
    .filter(isMeshcoreObserverAnalyzerId)
    .slice(0, MAX_MESHCORE_OBSERVER_ANALYZERS);
}

export function loadMeshcoreObserverSettings(): MeshcoreObserverSettings {
  const stored = readStoredMeshcoreObserver();
  const base: unknown[] = Array.isArray(stored?.analyzers) ? stored.analyzers : [];
  const overflow = readStoredMeshcoreObserverOverflowAnalyzers();
  return {
    enabled: stored?.enabled === true,
    topicPrefix:
      typeof stored?.topicPrefix === 'string'
        ? (normalizeMeshcoreIataTopicPrefix(stored.topicPrefix) ?? '')
        : '',
    analyzers: normalizeMeshcoreObserverAnalyzers([...base, ...overflow]),
  };
}

export function saveMeshcoreObserverSettings(settings: MeshcoreObserverSettings): void {
  const analyzers = normalizeMeshcoreObserverAnalyzers(settings.analyzers);
  setRendererStorageItem(
    MESHCORE_OBSERVER_STORAGE_KEY,
    JSON.stringify({
      ...settings,
      analyzers: analyzers.slice(0, ROLLBACK_MESHCORE_OBSERVER_ANALYZER_LIMIT),
    }),
  );
  setRendererStorageItem(
    MESHCORE_OBSERVER_OVERFLOW_STORAGE_KEY,
    JSON.stringify(analyzers.slice(ROLLBACK_MESHCORE_OBSERVER_ANALYZER_LIMIT)),
  );
  window.dispatchEvent(new Event(MESHCORE_OBSERVER_CHANGED_EVENT));
}

/** Switch the observer off and keep its other choices. */
export function turnOffMeshcoreObserver(): void {
  const settings = loadMeshcoreObserverSettings();
  if (settings.enabled) saveMeshcoreObserverSettings({ ...settings, enabled: false });
}

/** Enough chosen to start: an area and at least one analyzer. */
export function meshcoreObserverReady(settings: MeshcoreObserverSettings): boolean {
  return settings.topicPrefix !== '' && settings.analyzers.length > 0;
}

export function meshcoreObserverMqttSettings(
  analyzer: MeshcoreObserverAnalyzer,
  topicPrefix: string,
): MQTTSettings {
  return applyMeshcoreMqttPreset(analyzer.preset, {
    ...MESHCORE_MQTT_DEFAULTS,
    server: analyzer.server,
    topicPrefix,
    meshcorePacketLoggerEnabled: true,
    // An observer runs unattended, so it rides out long broker outages.
    maxRetries: MQTT_MAX_RECONNECT_ATTEMPTS,
  });
}
