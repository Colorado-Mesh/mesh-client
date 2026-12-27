import { MAX_MESHCORE_OBSERVER_ANALYZERS } from '@/shared/meshcoreObserver';
import { MESH_PROFILE_DEFAULT_ID } from '@/shared/meshProfileIdentityIds';
import { MQTT_MAX_RECONNECT_ATTEMPTS } from '@/shared/meshtasticMqttReconnect';

import { unsupportedColoradoMeshIata } from './coloradoMeshIata';
import { errLikeToLogString } from './errLikeToLogString';
import {
  CHIMESH_HOST,
  COLORADO_MESH_HOST,
  EASTMESH_HOST,
  LETSMESH_HOST_EU,
  LETSMESH_HOST_US,
  MESHATSE_HOST,
  MESHCORE_CA_HOST_PRIMARY,
  MESHMAPPER_HOST,
  RFLAB_HOST,
  WAEV_HOST,
} from './letsMeshJwt';
import { MESHCORE_MQTT_DEFAULTS } from './meshcoreMqttDefaults';
import { applyMeshcoreMqttPreset, type MeshcoreMqttPreset } from './meshcoreMqttPresets';
import { normalizeMeshcoreIataTopicPrefix } from './meshcoreMqttTopicPrefix';
import {
  dispatchMeshcoreObserverChanged,
  MESHCORE_OBSERVER_OVERFLOW_STORAGE_KEY,
  MESHCORE_OBSERVER_STORAGE_KEY,
  readStoredMeshcoreObserver,
  readStoredMeshcoreObserverOverflowDocument,
} from './meshcoreObserverFlags';
import { getMeshProfileState } from './meshProfiles/meshProfileStore';
import { removeRendererStorageItem, setRendererStorageItem } from './rendererStorage';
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
  { id: 'rflab', preset: 'rflab', server: RFLAB_HOST },
  { id: 'chimesh', preset: 'chimesh', server: CHIMESH_HOST },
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
const OVERFLOW_DOCUMENT_VERSION = 1;

interface StoredOverflowEntry {
  baseAnalyzers: MeshcoreObserverAnalyzerId[];
  analyzers: MeshcoreObserverAnalyzerId[];
  saveToken: string | null;
}

type OverflowProfiles = Record<string, StoredOverflowEntry | undefined>;

let observerSaveSequence = 0;

function nextObserverSaveToken(): string {
  observerSaveSequence += 1;
  return `${Date.now().toString(36)}-${observerSaveSequence.toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 10)}`;
}

function normalizeMeshcoreObserverAnalyzers(
  values: readonly unknown[],
): MeshcoreObserverAnalyzerId[] {
  return [...new Set(values)]
    .filter(isMeshcoreObserverAnalyzerId)
    .slice(0, MAX_MESHCORE_OBSERVER_ANALYZERS);
}

function sameAnalyzerSelection(
  a: readonly MeshcoreObserverAnalyzerId[],
  b: readonly MeshcoreObserverAnalyzerId[],
): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((id) => set.has(id));
}

function readOverflowProfiles(): OverflowProfiles {
  const doc = readStoredMeshcoreObserverOverflowDocument();
  const profiles = doc?.profiles;
  if (
    doc?.version !== OVERFLOW_DOCUMENT_VERSION ||
    !profiles ||
    typeof profiles !== 'object' ||
    Array.isArray(profiles)
  ) {
    return {};
  }
  const out: OverflowProfiles = {};
  for (const [profileId, raw] of Object.entries(profiles as Record<string, unknown>)) {
    if (!profileId || !raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const entry = raw as Record<string, unknown>;
    out[profileId] = {
      baseAnalyzers: normalizeMeshcoreObserverAnalyzers(
        Array.isArray(entry.baseAnalyzers) ? entry.baseAnalyzers : [],
      ),
      analyzers: normalizeMeshcoreObserverAnalyzers(
        Array.isArray(entry.analyzers) ? entry.analyzers : [],
      ),
      saveToken:
        typeof entry.saveToken === 'string' && entry.saveToken.trim()
          ? entry.saveToken.trim()
          : null,
    };
  }
  return out;
}

function storedObserverProfileId(stored: Record<string, unknown> | null): string | null {
  const raw = stored?.profileId;
  return typeof raw === 'string' && raw.trim() ? raw.trim() : null;
}

function storedObserverSaveToken(stored: Record<string, unknown> | null): string | null {
  const raw = stored?.saveToken;
  return typeof raw === 'string' && raw.trim() ? raw.trim() : null;
}

function currentObserverProfileId(stored: Record<string, unknown> | null): string {
  return (
    getMeshProfileState().activeProfileId ??
    storedObserverProfileId(stored) ??
    MESH_PROFILE_DEFAULT_ID
  );
}

function overflowForProfile(
  stored: Record<string, unknown> | null,
  baseAnalyzers: readonly MeshcoreObserverAnalyzerId[],
  profileIdOverride?: string,
): MeshcoreObserverAnalyzerId[] {
  const storedOwner = storedObserverProfileId(stored);
  const effectiveProfileId =
    profileIdOverride ?? getMeshProfileState().activeProfileId ?? storedOwner;
  if (!effectiveProfileId) return [];
  // The recorded owner must still match the active profile; a stale record restored without
  // ownership metadata never pulls another profile's overflow into the current radio.
  if (storedOwner && storedOwner !== effectiveProfileId) return [];
  const entry = readOverflowProfiles()[effectiveProfileId];
  if (!entry) return [];
  // A new-format main record carries the token of the save that paired with its overflow.
  // If the process/disk kept an older overflow entry, do not merge brokers removed later.
  const mainToken = storedObserverSaveToken(stored);
  if (mainToken != null && entry.saveToken !== mainToken) return [];
  // Legacy rewrites drop metadata. Only reattach retained overflow when the main record still
  // selects the same base set; a changed selection is a conflicting rewrite (do not reactivate).
  if (!sameAnalyzerSelection(entry.baseAnalyzers, baseAnalyzers)) return [];
  return entry.analyzers;
}

export function loadMeshcoreObserverSettings(profileIdOverride?: string): MeshcoreObserverSettings {
  const stored = readStoredMeshcoreObserver();
  const base: unknown[] = Array.isArray(stored?.analyzers) ? stored.analyzers : [];
  const baseAnalyzers = normalizeMeshcoreObserverAnalyzers(base);
  const overflow = overflowForProfile(stored, baseAnalyzers, profileIdOverride);
  return {
    enabled: stored?.enabled === true,
    topicPrefix:
      typeof stored?.topicPrefix === 'string'
        ? (normalizeMeshcoreIataTopicPrefix(stored.topicPrefix) ?? '')
        : '',
    analyzers: normalizeMeshcoreObserverAnalyzers([...baseAnalyzers, ...overflow]),
  };
}

function restoreStoredObserverValue(key: string, previous: string | null): void {
  try {
    if (previous == null) removeRendererStorageItem(key);
    else setRendererStorageItem(key, previous);
  } catch (rollbackError: unknown) {
    console.debug(
      '[meshcoreObserverSettings] rollback failed ' + errLikeToLogString(rollbackError),
    );
  }
}

export function saveMeshcoreObserverSettings(settings: MeshcoreObserverSettings): boolean {
  const analyzers = normalizeMeshcoreObserverAnalyzers(settings.analyzers);
  const baseAnalyzers = analyzers.slice(0, ROLLBACK_MESHCORE_OBSERVER_ANALYZER_LIMIT);
  const overflowAnalyzers = analyzers.slice(ROLLBACK_MESHCORE_OBSERVER_ANALYZER_LIMIT);
  const stored = readStoredMeshcoreObserver();
  const profileId = currentObserverProfileId(stored);
  const saveToken = nextObserverSaveToken();
  const previousMain = localStorage.getItem(MESHCORE_OBSERVER_STORAGE_KEY);
  const previousOverflow = localStorage.getItem(MESHCORE_OBSERVER_OVERFLOW_STORAGE_KEY);

  const profiles = readOverflowProfiles();
  if (overflowAnalyzers.length > 0) {
    profiles[profileId] = { baseAnalyzers, analyzers: overflowAnalyzers, saveToken };
  } else {
    Reflect.deleteProperty(profiles, profileId);
  }
  const overflowDocument = JSON.stringify({
    version: OVERFLOW_DOCUMENT_VERSION,
    profiles,
  });
  const mainDocument = JSON.stringify({
    ...settings,
    analyzers: baseAnalyzers,
    profileId,
    saveToken,
  });

  try {
    setRendererStorageItem(MESHCORE_OBSERVER_STORAGE_KEY, mainDocument);
    setRendererStorageItem(MESHCORE_OBSERVER_OVERFLOW_STORAGE_KEY, overflowDocument);
  } catch (e: unknown) {
    // Restore both keys so a failed second write cannot leave a partially committed selection.
    restoreStoredObserverValue(MESHCORE_OBSERVER_STORAGE_KEY, previousMain);
    restoreStoredObserverValue(MESHCORE_OBSERVER_OVERFLOW_STORAGE_KEY, previousOverflow);
    console.debug('[meshcoreObserverSettings] save failed ' + errLikeToLogString(e));
    return false;
  }
  dispatchMeshcoreObserverChanged();
  return true;
}

/** Switch the observer off and keep its other choices. */
export function turnOffMeshcoreObserver(): void {
  const settings = loadMeshcoreObserverSettings();
  if (settings.enabled) {
    if (!saveMeshcoreObserverSettings({ ...settings, enabled: false })) {
      console.debug('[meshcoreObserverSettings] could not persist observer off');
    }
  }
}

/** Keep the saved choice, but never send a rejected area over a dedicated or shared session. */
export function eligibleMeshcoreObserverAnalyzers(settings: MeshcoreObserverSettings) {
  if (!meshcoreObserverReady(settings)) return [];
  return MESHCORE_OBSERVER_ANALYZERS.filter(
    ({ id }) =>
      settings.analyzers.includes(id) &&
      (id !== 'coloradomesh' || unsupportedColoradoMeshIata(settings.topicPrefix) === null),
  );
}

/** The two choices are filled in. An unsupported area has its own warning in the panel. */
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
