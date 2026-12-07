import {
  MAX_MESHCORE_MQTT_ENABLED_PUBLISH_FEEDS,
  MAX_MESHCORE_MQTT_PUBLISH_FEEDS,
} from '@/shared/meshcoreMqttConnections';

import { errLikeToLogString } from './errLikeToLogString';
import { MESHCORE_MQTT_DEFAULTS, MESHCORE_MQTT_FEEDS_STORAGE_KEY } from './meshcoreMqttDefaults';
import type { MeshcoreMqttPreset } from './meshcoreMqttPresets';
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
import { MESHCORE_MQTT_FEEDS_SECRET_KEY } from './secureSecretStorage';

export { MESHCORE_MQTT_FEEDS_SECRET_KEY };
import type { MQTTSettings } from './types';

export { MESHCORE_MQTT_FEEDS_STORAGE_KEY };
export const MESHCORE_MQTT_FEED_NAME_MAX_LENGTH = MQTT_FEED_NAME_MAX_LENGTH;

/** Publish-only packet-analyzer broker. The bidirectional chat broker stays in MQTT settings. */
export interface MeshcoreMqttFeed {
  id: string;
  name: string;
  preset: MeshcoreMqttPreset;
  settings: MQTTSettings;
  enabled: boolean;
}

interface StoredMeshcoreMqttFeed {
  id: string;
  name: string;
  preset: MeshcoreMqttPreset;
  settings: Omit<MQTTSettings, 'password'>;
  enabled: boolean;
}

interface MeshcoreMqttFeedsDocument {
  version: 1;
  /** User-visible chat-broker name; blank means the localized default label. */
  chatName?: string;
  feeds: StoredMeshcoreMqttFeed[];
}

const FEEDS_DOCUMENT_VERSION = 1;
const KNOWN_PRESETS = new Set<string>([
  'letsmesh',
  'coloradomesh',
  'meshmapper',
  'waev',
  'meshatse',
  'meshcoreca',
  'eastmesh',
  'ripple',
  'custom',
]);

const saveQueue = createMqttFeedSaveQueue();

function readStoredDocument(): MeshcoreMqttFeedsDocument | null {
  const parsed = parseStoredJson<unknown>(
    localStorage.getItem(MESHCORE_MQTT_FEEDS_STORAGE_KEY),
    'loadMeshcoreMqttFeeds',
  );
  if (!isRecord(parsed) || !Array.isArray(parsed.feeds)) return null;
  return {
    version: FEEDS_DOCUMENT_VERSION,
    chatName: typeof parsed.chatName === 'string' ? parsed.chatName : undefined,
    feeds: parsed.feeds as StoredMeshcoreMqttFeed[],
  };
}

/** User-editable name for the chat broker (blank falls back to the localized label). */
export function loadMeshcoreMqttChatName(): string {
  return readStoredDocument()?.chatName ?? '';
}

function isStoredFeed(v: unknown): v is StoredMeshcoreMqttFeed {
  return isStoredMqttFeedBase(v, { knownPresets: KNOWN_PRESETS });
}

/** Feeds with their saved credentials merged in. Missing/invalid rows are dropped. */
export function loadMeshcoreMqttFeeds(): MeshcoreMqttFeed[] {
  try {
    const doc = readStoredDocument();
    if (!doc) return [];
    const secrets = loadMqttFeedPasswords(
      MESHCORE_MQTT_FEEDS_SECRET_KEY,
      'loadMeshcoreMqttFeeds secrets',
    );
    return doc.feeds
      .filter(isStoredFeed)
      .slice(0, MAX_MESHCORE_MQTT_PUBLISH_FEEDS)
      .map((feed) => ({
        ...feed,
        settings: mergeMqttFeedSettings(
          MESHCORE_MQTT_DEFAULTS,
          feed.settings,
          secrets[feed.id]?.password ?? '',
        ),
      }));
  } catch (e) {
    console.debug('[meshcoreMqttFeeds] load failed ' + errLikeToLogString(e));
    return [];
  }
}

function saveNow(
  feeds: readonly MeshcoreMqttFeed[],
  document: MeshcoreMqttFeedsDocument,
): Promise<void> {
  return saveMqttFeedsAtomically({
    metadataKey: MESHCORE_MQTT_FEEDS_STORAGE_KEY,
    secretKey: MESHCORE_MQTT_FEEDS_SECRET_KEY,
    feeds,
    metadata: document,
    onRollbackFailed: (rollbackError) => {
      console.warn(
        'mcL1513 [meshcoreMqttFeeds] rollback failed ' + errLikeToLogString(rollbackError),
      );
    },
  });
}

/**
 * Persist analyzer-feed metadata and credentials. The promise rejects when either write fails
 * and the previous saved document is restored, so callers can keep the draft and retry.
 * Omit `chatName` to keep the stored chat-broker name unchanged.
 */
export function persistMeshcoreMqttFeeds(
  feeds: readonly MeshcoreMqttFeed[],
  chatName?: string,
): Promise<void> {
  const limited = feeds.slice(0, MAX_MESHCORE_MQTT_PUBLISH_FEEDS);
  const storedChatName =
    chatName === undefined ? readStoredDocument()?.chatName : normalizeMqttFeedName(chatName);
  const document: MeshcoreMqttFeedsDocument = {
    version: FEEDS_DOCUMENT_VERSION,
    ...(storedChatName ? { chatName: storedChatName } : {}),
    feeds: limited.map((feed) => toStoredMqttFeed(feed)),
  };
  return saveQueue.enqueue(() => saveNow(limited, document));
}

/** Resolves once the latest credential write settles (tests / shutdown); rejects on failure. */
export function flushMeshcoreMqttFeedsSave(): Promise<void> {
  return saveQueue.flush();
}

/** Enabled feeds are bounded because each one holds a live socket. */
export function canEnableMeshcoreMqttFeed(feeds: readonly MeshcoreMqttFeed[]): boolean {
  return canEnableMqttFeed(feeds, MAX_MESHCORE_MQTT_ENABLED_PUBLISH_FEEDS);
}

export function createMeshcoreMqttFeed(args: {
  name: string;
  preset: MeshcoreMqttPreset;
  settings: MQTTSettings;
  id?: string;
}): MeshcoreMqttFeed | null {
  const name = normalizeMqttFeedName(args.name);
  if (!name) return null;
  return {
    id: args.id ?? crypto.randomUUID(),
    name,
    preset: args.preset,
    settings: { ...args.settings, meshcorePacketLoggerEnabled: true, autoLaunch: false },
    enabled: false,
  };
}

export function updateMeshcoreMqttFeed(
  feeds: readonly MeshcoreMqttFeed[],
  id: string,
  patch: Partial<Pick<MeshcoreMqttFeed, 'name' | 'preset' | 'settings' | 'enabled'>>,
): MeshcoreMqttFeed[] {
  return patchMqttFeedInList<MeshcoreMqttFeed>(feeds, id, patch);
}

export function deleteMeshcoreMqttFeed(
  feeds: readonly MeshcoreMqttFeed[],
  id: string,
): MeshcoreMqttFeed[] {
  return removeMqttFeedFromList(feeds, id);
}

/** Packet-analyzer topic an adapter publishes to (used to warn on duplicate feeds). */
export function meshcorePacketTopic(
  settings: Pick<MQTTSettings, 'topicPrefix' | 'username'>,
): string {
  const base = (settings.topicPrefix || 'msh').replace(/\/$/, '');
  const pubKey = /^v1_([0-9a-f]{64})$/i.exec(settings.username)?.[1]?.toUpperCase();
  return pubKey ? `${base}/${pubKey}/packets` : `${base}/meshcore/packets`;
}

/**
 * Two enabled feeds on the same broker duplicate every publish. The same topic on different
 * brokers is the intended analyzer fan-out, so it must not warn.
 */
export function meshcoreFeedOverrideWarning(
  feeds: readonly MeshcoreMqttFeed[],
  candidate: Pick<MeshcoreMqttFeed, 'id' | 'enabled' | 'settings'>,
): boolean {
  return mqttFeedOverrideWarning(feeds, candidate);
}
