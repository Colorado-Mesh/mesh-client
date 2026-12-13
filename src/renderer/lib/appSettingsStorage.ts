import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';

import { DEFAULT_APP_SETTINGS_SHARED, type MeshcoreReactionWire } from './defaultAppSettings';
import {
  type DisplayUnits,
  type DisplayUnitsSetting,
  isDistanceUnit,
  isPrecipUnit,
  isWindUnit,
  parseDisplayUnitsSetting,
  regionFromLocales,
  resolveDisplayUnits,
  unitsForRegion,
} from './displayUnits';
import { parseStoredJson } from './parseStoredJson';

/** Legacy key historically used by App / Telemetry for °F preference (migration only). */
const USE_FAHRENHEIT_STORAGE_KEY = 'mesh-client:useFahrenheit';

/** Current localStorage key for merged app + diagnostics preference JSON. */
export const APP_SETTINGS_STORAGE_KEY = 'mesh-client:appSettings';

export const LEGACY_APP_SETTINGS_STORAGE_KEY = 'mesh-client:adminSettings';

/**
 * One-time copy from legacy `mesh-client:adminSettings` so existing installs keep settings.
 */
export function migrateLegacyAppSettingsIfNeeded(): void {
  try {
    if (localStorage.getItem(APP_SETTINGS_STORAGE_KEY) != null) return;
    const legacy = localStorage.getItem(LEGACY_APP_SETTINGS_STORAGE_KEY);
    if (legacy == null) return;
    localStorage.setItem(APP_SETTINGS_STORAGE_KEY, legacy);
    localStorage.removeItem(LEGACY_APP_SETTINGS_STORAGE_KEY);
  } catch (e: unknown) {
    console.debug('[renderer/lib/appSettingsStorage] catch:', e);
  }
}

export function getAppSettingsRaw(): string | null {
  // Eager module readers run before secure startup. Read the legacy source without copying
  // any inline credentials; canonical preparation and secure migration own its retirement.
  return (
    localStorage.getItem(APP_SETTINGS_STORAGE_KEY) ??
    localStorage.getItem(LEGACY_APP_SETTINGS_STORAGE_KEY)
  );
}

export function setAppSettingsRaw(json: string): void {
  try {
    migrateLegacyAppSettingsIfNeeded();
    localStorage.setItem(APP_SETTINGS_STORAGE_KEY, json);
  } catch (e: unknown) {
    console.debug('[renderer/lib/appSettingsStorage] catch:', e);
  }
}

export function mergeAppSetting(key: string, value: unknown, parseContext: string): void {
  mergeAppSettingsPartial({ [key]: value }, parseContext);
}

/**
 * Write the displayed distance maximum. False when storage did not keep it, so the
 * caller can put the distance unit back and retry the pair together.
 */
export function commitDistanceFilterMax(
  distanceFilterMax: number,
  distanceFilterExact: number,
): boolean {
  const context = 'AppPanel distance unit flip';
  mergeAppSettingsPartial({ distanceFilterMax, distanceFilterExact }, context);
  let raw: string | null;
  try {
    raw = getAppSettingsRaw();
  } catch (e: unknown) {
    console.debug('[renderer/lib/appSettingsStorage] catch: ' + errLikeToLogString(e));
    return false;
  }
  const parsed = parseStoredJson<Record<string, unknown>>(raw, context);
  return (
    parsed?.distanceFilterMax === distanceFilterMax &&
    parsed.distanceFilterExact === distanceFilterExact
  );
}

/** Whether MeshCore Open wire formats (keyed replies, r: reactions, g: GIFs) are enabled. */
export function isMeshcoreOpenWireCompatEnabled(): boolean {
  const parsed = parseStoredJson<{ meshcoreOpenWireCompatEnabled?: boolean }>(
    getAppSettingsRaw(),
    'isMeshcoreOpenWireCompatEnabled',
  );
  return (
    parsed?.meshcoreOpenWireCompatEnabled ??
    DEFAULT_APP_SETTINGS_SHARED.meshcoreOpenWireCompatEnabled
  );
}

/** Outbound MeshCore reaction format; decoding recognises every format regardless. */
export function getMeshcoreReactionWire(): MeshcoreReactionWire {
  const parsed = parseStoredJson<{
    meshcoreReactionWire?: unknown;
    meshcoreOpenWireCompatEnabled?: unknown;
  }>(getAppSettingsRaw(), 'getMeshcoreReactionWire');
  const value = parsed?.meshcoreReactionWire;
  if (value === 'official' || value === 'meshcore-open' || value === 'meshcore-one') {
    return value;
  }
  // Migration: the old experimental toggle meant MeshCore Open reactions.
  if (parsed?.meshcoreOpenWireCompatEnabled === true) return 'meshcore-open';
  return DEFAULT_APP_SETTINGS_SHARED.meshcoreReactionWire;
}

/** True once the user (or a migration) stored an explicit reaction-wire choice. */
export function hasExplicitMeshcoreReactionWire(): boolean {
  const parsed = parseStoredJson<{ meshcoreReactionWire?: unknown }>(
    getAppSettingsRaw(),
    'hasExplicitMeshcoreReactionWire',
  );
  const value = parsed?.meshcoreReactionWire;
  return value === 'official' || value === 'meshcore-open' || value === 'meshcore-one';
}

/** Saved MeshCore reach check server origin, or `''` when none is set. */
export function getMeshcoreReachCheckServerUrl(): string {
  const parsed = parseStoredJson<{ meshcoreReachCheckServerUrl?: unknown }>(
    getAppSettingsRaw(),
    'getMeshcoreReachCheckServerUrl',
  );
  const value = parsed?.meshcoreReachCheckServerUrl;
  return typeof value === 'string'
    ? value
    : DEFAULT_APP_SETTINGS_SHARED.meshcoreReachCheckServerUrl;
}

/** Saves an origin already checked with `normalizeReachCheckOrigin`, or `''` to clear it. */
/**
 * Saves the origin and reads it back. False when storage refused the write (full or disabled);
 * the earlier address stays saved.
 */
export function setMeshcoreReachCheckServerUrl(origin: string): boolean {
  mergeAppSetting('meshcoreReachCheckServerUrl', origin, 'setMeshcoreReachCheckServerUrl');
  return getMeshcoreReachCheckServerUrl() === origin;
}

export type StoreForwardHistoryProfile = 'conservative' | 'aggressive';

/** Store & Forward auto-history aggressiveness profile. */
export function getStoreForwardHistoryProfile(): StoreForwardHistoryProfile {
  const parsed = parseStoredJson<{ storeForwardHistoryProfile?: StoreForwardHistoryProfile }>(
    getAppSettingsRaw(),
    'getStoreForwardHistoryProfile',
  );
  const profile = parsed?.storeForwardHistoryProfile;
  if (profile === 'aggressive' || profile === 'conservative') return profile;
  return DEFAULT_APP_SETTINGS_SHARED.storeForwardHistoryProfile;
}

/**
 * Unified display-units preference (system + per-field values).
 * Migrates legacy distanceUnit / useFahrenheit / map weather unit keys when needed.
 */
export function getDisplayUnitsSetting(): DisplayUnitsSetting {
  const storageAvailable = typeof window !== 'undefined';
  const region = regionFromLocales();
  const regionUnits = unitsForRegion(region);

  if (!storageAvailable) {
    return { system: 'auto', ...regionUnits };
  }

  const raw = parseStoredJson<Record<string, unknown>>(
    getAppSettingsRaw(),
    'getDisplayUnitsSetting',
  );
  const parsed = parseDisplayUnitsSetting(raw?.displayUnits);
  if (parsed) return parsed;

  const hasLegacyDistance = isDistanceUnit(raw?.distanceUnit);
  let legacyFahrenheit: boolean | undefined;
  try {
    const stored = localStorage.getItem(USE_FAHRENHEIT_STORAGE_KEY);
    if (stored === 'true') legacyFahrenheit = true;
    else if (stored === 'false') legacyFahrenheit = false;
  } catch (e: unknown) {
    console.debug('[renderer/lib/appSettingsStorage] catch:', e);
  }
  const hasLegacyWind = isWindUnit(raw?.mapWeatherWindUnit);
  const hasLegacyPrecip = isPrecipUnit(raw?.mapWeatherPrecipUnit);
  const hasLegacy =
    hasLegacyDistance || legacyFahrenheit !== undefined || hasLegacyWind || hasLegacyPrecip;

  if (hasLegacy) {
    return {
      system: 'custom',
      distance: isDistanceUnit(raw?.distanceUnit) ? raw.distanceUnit : regionUnits.distance,
      temperature:
        legacyFahrenheit === true
          ? 'f'
          : legacyFahrenheit === false
            ? 'c'
            : regionUnits.temperature,
      wind: isWindUnit(raw?.mapWeatherWindUnit) ? raw.mapWeatherWindUnit : regionUnits.wind,
      precip: isPrecipUnit(raw?.mapWeatherPrecipUnit)
        ? raw.mapWeatherPrecipUnit
        : regionUnits.precip,
    };
  }

  return { system: 'auto', ...regionUnits };
}

/** Resolved display units for the current locale / preference. */
export function getDisplayUnits(): DisplayUnits {
  return resolveDisplayUnits(getDisplayUnitsSetting(), regionFromLocales());
}

/** App → distance unit (miles or km). */
export function getDistanceUnit(): 'miles' | 'km' {
  return getDisplayUnits().distance;
}

/** Persisted app choice; absence stays distinct when preserving native configuration. */
export function getShareMyLocationPreference(): boolean | undefined {
  const parsed = parseStoredJson<{ shareMyLocation?: unknown }>(
    getAppSettingsRaw(),
    'isShareMyLocationEnabled',
  );
  return typeof parsed?.shareMyLocation === 'boolean' ? parsed.shareMyLocation : undefined;
}

export function isShareMyLocationEnabled(): boolean {
  return getShareMyLocationPreference() === true;
}

/** Whether chat location share also sends a Meshtastic Waypoint packet. */
export function isShareLocationSendWaypointEnabled(): boolean {
  const parsed = parseStoredJson<{ shareLocationSendWaypoint?: boolean }>(
    getAppSettingsRaw(),
    'isShareLocationSendWaypointEnabled',
  );
  return parsed?.shareLocationSendWaypoint ?? DEFAULT_APP_SETTINGS_SHARED.shareLocationSendWaypoint;
}

/** Whether RRC badges/sounds fire for every room msg/action (false = IRC-style mention/DM). */
export function isRrcUnreadAllRoomMessagesEnabled(): boolean {
  const parsed = parseStoredJson<{ rrcUnreadAllRoomMessages?: unknown }>(
    getAppSettingsRaw(),
    'isRrcUnreadAllRoomMessagesEnabled',
  );
  return typeof parsed?.rrcUnreadAllRoomMessages === 'boolean'
    ? parsed.rrcUnreadAllRoomMessages
    : DEFAULT_APP_SETTINGS_SHARED.rrcUnreadAllRoomMessages;
}

/** Whether Chat shows the MECP compose button (App → MECP; default off). */
export function isMecpComposeEnabled(): boolean {
  const parsed = parseStoredJson<{ mecpComposeEnabled?: boolean }>(
    getAppSettingsRaw(),
    'isMecpComposeEnabled',
  );
  return parsed?.mecpComposeEnabled ?? DEFAULT_APP_SETTINGS_SHARED.mecpComposeEnabled;
}

/** Whether Chat shows the SARNEG encode mode toggle (App → SARNEG; default off). */
export function isSarnegComposeEnabled(): boolean {
  const parsed = parseStoredJson<{ sarnegComposeEnabled?: boolean }>(
    getAppSettingsRaw(),
    'isSarnegComposeEnabled',
  );
  return parsed?.sarnegComposeEnabled === true;
}

/** Incident Command auto-decode of received SARNEG (App → SARNEG; default off). */
export function isSarnegIncidentAutoDecode(): boolean {
  const parsed = parseStoredJson<{ sarnegIncidentAutoDecode?: boolean }>(
    getAppSettingsRaw(),
    'isSarnegIncidentAutoDecode',
  );
  return parsed?.sarnegIncidentAutoDecode === true;
}

export interface WeatherFilterSettings {
  hideInChannels: boolean;
  pattern: string;
}

/** Chat weather filter: hide weather posts in channels and the optional custom pattern. */
export interface WordFilterSettings {
  enabled: boolean;
  words: string[];
}

/** Chat word filter: enable flag and blocked word list. */
export function getWordFilterSettings(): WordFilterSettings {
  const parsed = parseStoredJson<{
    wordFilterEnabled?: unknown;
    wordFilterWords?: unknown;
  }>(getAppSettingsRaw(), 'getWordFilterSettings');
  const wordsRaw = parsed?.wordFilterWords;
  const words = Array.isArray(wordsRaw)
    ? wordsRaw.filter((w): w is string => typeof w === 'string')
    : DEFAULT_APP_SETTINGS_SHARED.wordFilterWords;
  return {
    enabled:
      typeof parsed?.wordFilterEnabled === 'boolean'
        ? parsed.wordFilterEnabled
        : DEFAULT_APP_SETTINGS_SHARED.wordFilterEnabled,
    words,
  };
}

export function getWeatherFilterSettings(): WeatherFilterSettings {
  const parsed = parseStoredJson<{
    weatherFilterHideInChannels?: unknown;
    weatherFilterPattern?: unknown;
  }>(getAppSettingsRaw(), 'getWeatherFilterSettings');
  return {
    hideInChannels:
      typeof parsed?.weatherFilterHideInChannels === 'boolean'
        ? parsed.weatherFilterHideInChannels
        : DEFAULT_APP_SETTINGS_SHARED.weatherFilterHideInChannels,
    pattern:
      typeof parsed?.weatherFilterPattern === 'string'
        ? parsed.weatherFilterPattern
        : DEFAULT_APP_SETTINGS_SHARED.weatherFilterPattern,
  };
}

/** Whether forecast places missing offline may be looked up online (App → Weather; default off). */
export function isWeatherOnlinePlaceLookupEnabled(): boolean {
  const parsed = parseStoredJson<{ weatherOnlinePlaceLookup?: unknown }>(
    getAppSettingsRaw(),
    'isWeatherOnlinePlaceLookupEnabled',
  );
  return typeof parsed?.weatherOnlinePlaceLookup === 'boolean'
    ? parsed.weatherOnlinePlaceLookup
    : DEFAULT_APP_SETTINGS_SHARED.weatherOnlinePlaceLookup;
}

export function isInternetWeatherEnabled(): boolean {
  const parsed = parseStoredJson<{ internetWeatherEnabled?: unknown }>(
    getAppSettingsRaw(),
    'isInternetWeatherEnabled',
  );
  return typeof parsed?.internetWeatherEnabled === 'boolean'
    ? parsed.internetWeatherEnabled
    : DEFAULT_APP_SETTINGS_SHARED.internetWeatherEnabled;
}

export function setInternetWeatherEnabled(enabled: boolean): void {
  mergeAppSetting('internetWeatherEnabled', enabled, 'setInternetWeatherEnabled');
}

/** @deprecated Prefer getDisplayUnits(); kept as a thin wrapper during migration. */
// fallow-ignore-next-line unused-export -- temporary migration shim for callers not yet moved
export function getWeatherUnits(): {
  wind: 'kmh' | 'mph' | 'ms' | 'kn';
  precip: 'mm' | 'in';
} {
  const units = getDisplayUnits();
  return { wind: units.wind, precip: units.precip };
}

export function getRadarPreferences(): {
  provider: 'auto' | 'rainviewer' | 'iem-nexrad';
  opacity: number;
  showCoverage: boolean;
} {
  const parsed = parseStoredJson<{
    mapWeatherRadarProvider?: unknown;
    mapWeatherRadarOpacity?: unknown;
    mapWeatherRadarCoverage?: unknown;
  }>(getAppSettingsRaw(), 'getRadarPreferences');
  const provider =
    parsed?.mapWeatherRadarProvider === 'auto' ||
    parsed?.mapWeatherRadarProvider === 'rainviewer' ||
    parsed?.mapWeatherRadarProvider === 'iem-nexrad'
      ? parsed.mapWeatherRadarProvider
      : DEFAULT_APP_SETTINGS_SHARED.mapWeatherRadarProvider;
  const rawOpacity =
    typeof parsed?.mapWeatherRadarOpacity === 'number' &&
    Number.isFinite(parsed.mapWeatherRadarOpacity)
      ? parsed.mapWeatherRadarOpacity
      : DEFAULT_APP_SETTINGS_SHARED.mapWeatherRadarOpacity;
  const opacity = Math.min(0.9, Math.max(0.2, rawOpacity));
  const showCoverage =
    typeof parsed?.mapWeatherRadarCoverage === 'boolean'
      ? parsed.mapWeatherRadarCoverage
      : DEFAULT_APP_SETTINGS_SHARED.mapWeatherRadarCoverage;
  return { provider, opacity, showCoverage };
}

export interface OperationalAlertSettings {
  /** null = protocol capability defaults. */
  nodeSilenceAlertMinutes: number | null;
  nodeBatteryLowThreshold: number;
  notifyOnLinkDown: boolean;
  /** Sound (+ optional desktop toast) when an RF link recovers after loss (default on). */
  notifyOnLinkUp: boolean;
  /** Desktop + sound for new error-severity diagnostic rows (default off). */
  notifyOnDiagnosticErrors: boolean;
  /** Standing banner + window attention for unseen MAYDAY/URGENT (Incident Command station). */
  mecpStandingAlertEnabled: boolean;
  /** Repeat interval for unseen MAYDAY/URGENT alerts; null = off. Requires the standing alert. */
  mecpRepeatAlertMinutes: number | null;
}

export const MECP_REPEAT_ALERT_MAX_MINUTES = 60;

/** Watched-node silence / battery, RF link-down and unseen-MECP repeat settings (App tab). */
function clampRepeatAlertMinutes(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 1
    ? Math.min(MECP_REPEAT_ALERT_MAX_MINUTES, Math.floor(value))
    : DEFAULT_APP_SETTINGS_SHARED.mecpRepeatAlertMinutes;
}

function positiveNumberOrDefault(value: unknown, fallback: number, max?: number): number;
function positiveNumberOrDefault(
  value: unknown,
  fallback: number | null,
  max?: number,
): number | null;
function positiveNumberOrDefault(
  value: unknown,
  fallback: number | null,
  max?: number,
): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return fallback;
  if (max != null && value > max) return fallback;
  return value;
}

function booleanOrDefault(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

/** Watched-node silence / battery, RF link-down and unseen-MECP repeat settings (App tab). */
export function getOperationalAlertSettings(): OperationalAlertSettings {
  const parsed = parseStoredJson<{
    nodeSilenceAlertMinutes?: unknown;
    nodeBatteryLowThreshold?: unknown;
    notifyOnLinkDown?: unknown;
    notifyOnLinkUp?: unknown;
    notifyOnDiagnosticErrors?: unknown;
    mecpRepeatAlertMinutes?: unknown;
    mecpStandingAlertEnabled?: unknown;
  }>(getAppSettingsRaw(), 'getOperationalAlertSettings');
  const mecpRepeatAlertMinutes = clampRepeatAlertMinutes(parsed?.mecpRepeatAlertMinutes);
  // Users who opted into repeats before the standing toggle existed keep their station mode.
  const mecpStandingAlertEnabled = booleanOrDefault(
    parsed?.mecpStandingAlertEnabled,
    mecpRepeatAlertMinutes != null || DEFAULT_APP_SETTINGS_SHARED.mecpStandingAlertEnabled,
  );
  return {
    mecpStandingAlertEnabled,
    mecpRepeatAlertMinutes,
    nodeSilenceAlertMinutes: positiveNumberOrDefault(
      parsed?.nodeSilenceAlertMinutes,
      DEFAULT_APP_SETTINGS_SHARED.nodeSilenceAlertMinutes,
    ),
    nodeBatteryLowThreshold: positiveNumberOrDefault(
      parsed?.nodeBatteryLowThreshold,
      DEFAULT_APP_SETTINGS_SHARED.nodeBatteryLowThreshold,
      100,
    ),
    notifyOnLinkDown: booleanOrDefault(
      parsed?.notifyOnLinkDown,
      DEFAULT_APP_SETTINGS_SHARED.notifyOnLinkDown,
    ),
    notifyOnLinkUp: booleanOrDefault(
      parsed?.notifyOnLinkUp,
      DEFAULT_APP_SETTINGS_SHARED.notifyOnLinkUp,
    ),
    notifyOnDiagnosticErrors: booleanOrDefault(
      parsed?.notifyOnDiagnosticErrors,
      DEFAULT_APP_SETTINGS_SHARED.notifyOnDiagnosticErrors,
    ),
  };
}

/** Whether the Reticulum sidecar should start when the Reticulum connection panel mounts. */
export function isReticulumAutostartEnabled(): boolean {
  const parsed = parseStoredJson<{ reticulumAutostart?: boolean }>(
    getAppSettingsRaw(),
    'isReticulumAutostartEnabled',
  );
  return parsed?.reticulumAutostart ?? DEFAULT_APP_SETTINGS_SHARED.reticulumAutostart;
}

export function setReticulumAutostartEnabled(enabled: boolean): void {
  mergeAppSetting('reticulumAutostart', enabled, 'setReticulumAutostartEnabled');
  void window.electronAPI.appSettings
    .set('reticulumAutostart', enabled ? '1' : '0')
    .catch((e: unknown) => {
      console.warn(
        'mcL0779 [appSettingsStorage] persist reticulumAutostart failed ' + errLikeToLogString(e),
      );
    });
}

/** Whether an announce from a peer should retry that peer's failed LXMF messages. */
export function isReticulumAutoResendOnAnnounceEnabled(): boolean {
  const parsed = parseStoredJson<{ reticulumAutoResendOnAnnounce?: boolean }>(
    getAppSettingsRaw(),
    'isReticulumAutoResendOnAnnounceEnabled',
  );
  return typeof parsed?.reticulumAutoResendOnAnnounce === 'boolean'
    ? parsed.reticulumAutoResendOnAnnounce
    : DEFAULT_APP_SETTINGS_SHARED.reticulumAutoResendOnAnnounce;
}

export function setReticulumAutoResendOnAnnounceEnabled(enabled: boolean): void {
  mergeAppSetting(
    'reticulumAutoResendOnAnnounce',
    enabled,
    'setReticulumAutoResendOnAnnounceEnabled',
  );
  void window.electronAPI.appSettings
    .set('reticulumAutoResendOnAnnounce', enabled ? '1' : '0')
    .catch((e: unknown) => {
      console.warn(
        'mcL0780 [appSettingsStorage] persist reticulumAutoResendOnAnnounce failed ' +
          errLikeToLogString(e),
      );
    });
}

/** Merge keys into existing app settings without dropping unrelated persisted fields. */
export function mergeAppSettingsPartial(
  partial: Record<string, unknown>,
  parseContext: string,
): void {
  try {
    migrateLegacyAppSettingsIfNeeded();
    const raw = localStorage.getItem(APP_SETTINGS_STORAGE_KEY);
    const existing = parseStoredJson<Record<string, unknown>>(raw, parseContext) ?? {};
    localStorage.setItem(APP_SETTINGS_STORAGE_KEY, JSON.stringify({ ...existing, ...partial }));
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('mesh-client:appSettings'));
    }
  } catch (e) {
    console.warn(
      'mcL0781 [appSettingsStorage] mergeAppSettingsPartial failed ' + errLikeToLogString(e),
    );
  }
}
