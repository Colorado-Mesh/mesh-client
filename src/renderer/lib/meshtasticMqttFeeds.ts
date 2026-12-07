import {
  MAX_MESHTASTIC_MQTT_ENABLED_FEEDS,
  MAX_MESHTASTIC_MQTT_FEEDS,
  MESHTASTIC_MQTT_CONNECTION_ID_MAX_LENGTH,
} from '@/shared/meshtasticMqttConnections';

import { errLikeToLogString } from './errLikeToLogString';
import {
  MESHTASTIC_MQTT_FEED_DEFAULTS,
  MESHTASTIC_MQTT_FEED_PRESETS,
  type MeshtasticMqttFeedPreset,
} from './meshtasticMqttFeedPresets';
import { MESHTASTIC_MQTT_FEEDS_STORAGE_KEY } from './meshtasticMqttFeedStorageKey';
import {
  canEnableMqttFeed,
  createMqttFeedSaveQueue,
  isRecord,
  isStoredMqttFeedBase,
  loadMqttFeedPasswords,
  mergeMqttFeedSettings,
  MQTT_FEED_NAME_MAX_LENGTH,
  mqttFeedOverrideWarning,
  normalizeMqttFeedName,
  patchMqttFeedInList,
  removeMqttFeedFromList,
  saveMqttFeedsAtomically,
  toStoredMqttFeed,
} from './mqttFeedStorage';
import { parseStoredJson } from './parseStoredJson';
import { MESHTASTIC_MQTT_FEEDS_SECRET_KEY } from './secureSecretStorage';
import type { MQTTSettings } from './types';

export { MESHTASTIC_MQTT_FEEDS_SECRET_KEY };

export { MESHTASTIC_MQTT_FEEDS_STORAGE_KEY };
export const MESHTASTIC_MQTT_FEED_NAME_MAX_LENGTH = MQTT_FEED_NAME_MAX_LENGTH;

/**
 * Publish-only Meshtastic uplink broker. The bidirectional primary broker stays in MQTT settings.
 * `enabled` doubles as auto-connect (same as MeshCore feeds): enabled feeds connect on launch, on
 * switching to the Meshtastic tab, and on mesh profile restore (`tryAutoLaunchMqtt('meshtastic')`),
 * not on radio connect; disabled feeds stay saved but idle.
 */
export interface MeshtasticMqttFeed {
  id: string;
  name: string;
  preset: MeshtasticMqttFeedPreset;
  settings: MQTTSettings;
  /** Also publish the cleartext JSON mirror (only when the packet's channel allows it). */
  publishJsonMirror: boolean;
  enabled: boolean;
}

interface StoredMeshtasticMqttFeed {
  id: string;
  name: string;
  preset: MeshtasticMqttFeedPreset;
  settings: Omit<MQTTSettings, 'password'>;
  publishJsonMirror: boolean;
  enabled: boolean;
}

interface MeshtasticMqttFeedsDocument {
  version: 1;
  feeds: StoredMeshtasticMqttFeed[];
}

const FEEDS_DOCUMENT_VERSION = 1;
const KNOWN_PRESETS = new Set<string>(MESHTASTIC_MQTT_FEED_PRESETS);

const saveQueue = createMqttFeedSaveQueue();

function isStoredFeed(v: unknown): v is StoredMeshtasticMqttFeed {
  return (
    isStoredMqttFeedBase(v, {
      knownPresets: KNOWN_PRESETS,
      idMaxLength: MESHTASTIC_MQTT_CONNECTION_ID_MAX_LENGTH,
    }) && typeof v.publishJsonMirror === 'boolean'
  );
}

/** Feeds with their saved credentials merged in. Missing/invalid rows are dropped. */
export function loadMeshtasticMqttFeeds(): MeshtasticMqttFeed[] {
  try {
    const parsed = parseStoredJson<unknown>(
      localStorage.getItem(MESHTASTIC_MQTT_FEEDS_STORAGE_KEY),
      'loadMeshtasticMqttFeeds',
    );
    if (!isRecord(parsed) || !Array.isArray(parsed.feeds)) return [];
    const secrets = loadMqttFeedPasswords(
      MESHTASTIC_MQTT_FEEDS_SECRET_KEY,
      'loadMeshtasticMqttFeeds secrets',
    );
    const seen = new Set<string>();
    const out: MeshtasticMqttFeed[] = [];
    for (const row of parsed.feeds as unknown[]) {
      if (!isStoredFeed(row) || seen.has(row.id)) continue;
      seen.add(row.id);
      out.push({
        ...row,
        settings: mergeMqttFeedSettings(
          MESHTASTIC_MQTT_FEED_DEFAULTS,
          row.settings,
          secrets[row.id]?.password ?? '',
        ),
      });
      if (out.length >= MAX_MESHTASTIC_MQTT_FEEDS) break;
    }
    return out;
  } catch (e) {
    console.debug('[meshtasticMqttFeeds] load failed ' + errLikeToLogString(e));
    return [];
  }
}

function saveNow(
  feeds: readonly MeshtasticMqttFeed[],
  document: MeshtasticMqttFeedsDocument,
): Promise<void> {
  return saveMqttFeedsAtomically({
    metadataKey: MESHTASTIC_MQTT_FEEDS_STORAGE_KEY,
    secretKey: MESHTASTIC_MQTT_FEEDS_SECRET_KEY,
    feeds,
    metadata: document,
    onRollbackFailed: (rollbackError) => {
      console.warn(
        'mcL1579 [meshtasticMqttFeeds] rollback failed ' + errLikeToLogString(rollbackError),
      );
    },
  });
}

/**
 * Persist uplink-feed metadata and credentials. The promise rejects when either write fails and
 * the previous saved document is restored, so callers can keep the draft and retry.
 */
export function persistMeshtasticMqttFeeds(feeds: readonly MeshtasticMqttFeed[]): Promise<void> {
  const limited = feeds.slice(0, MAX_MESHTASTIC_MQTT_FEEDS);
  const document: MeshtasticMqttFeedsDocument = {
    version: FEEDS_DOCUMENT_VERSION,
    feeds: limited.map((feed) => toStoredMqttFeed(feed)),
  };
  return saveQueue.enqueue(() => saveNow(limited, document));
}

/** Resolves once the latest credential write settles (tests / shutdown); rejects on failure. */
export function flushMeshtasticMqttFeedsSave(): Promise<void> {
  return saveQueue.flush();
}

/** Enabled feeds are bounded because each one holds a live socket. */
export function canEnableMeshtasticMqttFeed(feeds: readonly MeshtasticMqttFeed[]): boolean {
  return canEnableMqttFeed(feeds, MAX_MESHTASTIC_MQTT_ENABLED_FEEDS);
}

export function createMeshtasticMqttFeed(args: {
  name: string;
  preset: MeshtasticMqttFeedPreset;
  settings: MQTTSettings;
  publishJsonMirror?: boolean;
  id?: string;
}): MeshtasticMqttFeed | null {
  const name = normalizeMqttFeedName(args.name);
  if (!name) return null;
  return {
    id: args.id ?? crypto.randomUUID(),
    name,
    preset: args.preset,
    settings: { ...args.settings, autoLaunch: false },
    publishJsonMirror: args.publishJsonMirror === true,
    enabled: false,
  };
}

export function updateMeshtasticMqttFeed(
  feeds: readonly MeshtasticMqttFeed[],
  id: string,
  patch: Partial<
    Pick<MeshtasticMqttFeed, 'name' | 'preset' | 'settings' | 'enabled' | 'publishJsonMirror'>
  >,
): MeshtasticMqttFeed[] {
  return patchMqttFeedInList<MeshtasticMqttFeed>(feeds, id, patch);
}

export function deleteMeshtasticMqttFeed(
  feeds: readonly MeshtasticMqttFeed[],
  id: string,
): MeshtasticMqttFeed[] {
  return removeMqttFeedFromList(feeds, id);
}

/** Enabled feeds on one broker duplicate every uplink publish. */
export function meshtasticFeedOverrideWarning(
  feeds: readonly MeshtasticMqttFeed[],
  candidate: Pick<MeshtasticMqttFeed, 'id' | 'enabled' | 'settings'>,
): boolean {
  return mqttFeedOverrideWarning(feeds, candidate);
}

/**
 * True when a feed points at the same broker as the primary connection. The primary already
 * uplinks there, so an enabled feed would double-publish.
 */
export function meshtasticFeedDuplicatesPrimary(
  primary: Pick<MQTTSettings, 'server' | 'port'>,
  feed: Pick<MeshtasticMqttFeed, 'enabled' | 'settings'>,
): boolean {
  return (
    feed.enabled &&
    feed.settings.server.trim() !== '' &&
    feed.settings.server.trim().toLowerCase() === primary.server.trim().toLowerCase() &&
    feed.settings.port === primary.port
  );
}
