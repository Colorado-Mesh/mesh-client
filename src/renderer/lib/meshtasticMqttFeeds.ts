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
import { parseStoredJson } from './parseStoredJson';
import {
  getCachedSecureSecret,
  MESHTASTIC_MQTT_FEEDS_SECRET_KEY,
  removeSecureSecret,
  setSecureSecret,
} from './secureSecretStorage';
import type { MQTTSettings } from './types';

export { MESHTASTIC_MQTT_FEEDS_SECRET_KEY };

export { MESHTASTIC_MQTT_FEEDS_STORAGE_KEY };
export const MESHTASTIC_MQTT_FEED_NAME_MAX_LENGTH = 60;

/**
 * Publish-only Meshtastic uplink broker. The bidirectional primary broker stays in MQTT settings.
 * `enabled` doubles as auto-connect (same as MeshCore feeds): enabled feeds connect on launch and
 * on radio connect; disabled feeds stay saved but idle.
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
const KNOWN_PRESETS = new Set<MeshtasticMqttFeedPreset>(MESHTASTIC_MQTT_FEED_PRESETS);

let pendingSave: Promise<void> | null = null;

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function normalizeFeedName(name: string): string {
  return name.trim().slice(0, MESHTASTIC_MQTT_FEED_NAME_MAX_LENGTH);
}

function isStoredFeed(v: unknown): v is StoredMeshtasticMqttFeed {
  if (!isRecord(v)) return false;
  if (
    typeof v.id !== 'string' ||
    v.id.length === 0 ||
    v.id.length > MESHTASTIC_MQTT_CONNECTION_ID_MAX_LENGTH
  ) {
    return false;
  }
  if (typeof v.name !== 'string') return false;
  if (typeof v.enabled !== 'boolean') return false;
  if (typeof v.publishJsonMirror !== 'boolean') return false;
  if (typeof v.preset !== 'string' || !KNOWN_PRESETS.has(v.preset as MeshtasticMqttFeedPreset)) {
    return false;
  }
  if (!isRecord(v.settings)) return false;
  const s = v.settings;
  return (
    typeof s.server === 'string' &&
    typeof s.port === 'number' &&
    Number.isInteger(s.port) &&
    typeof s.topicPrefix === 'string' &&
    (s.username === undefined || typeof s.username === 'string')
  );
}

function mergeFeedSettings(stored: Omit<MQTTSettings, 'password'>, password: string): MQTTSettings {
  return { ...MESHTASTIC_MQTT_FEED_DEFAULTS, ...stored, password };
}

/** Feeds with their saved credentials merged in. Missing/invalid rows are dropped. */
export function loadMeshtasticMqttFeeds(): MeshtasticMqttFeed[] {
  try {
    const parsed = parseStoredJson<unknown>(
      localStorage.getItem(MESHTASTIC_MQTT_FEEDS_STORAGE_KEY),
      'loadMeshtasticMqttFeeds',
    );
    if (!isRecord(parsed) || !Array.isArray(parsed.feeds)) return [];
    const secrets =
      parseStoredJson<Record<string, { password?: string } | undefined>>(
        getCachedSecureSecret(MESHTASTIC_MQTT_FEEDS_SECRET_KEY),
        'loadMeshtasticMqttFeeds secrets',
      ) ?? {};
    const seen = new Set<string>();
    const out: MeshtasticMqttFeed[] = [];
    for (const row of parsed.feeds as unknown[]) {
      if (!isStoredFeed(row) || seen.has(row.id)) continue;
      seen.add(row.id);
      out.push({
        ...row,
        settings: mergeFeedSettings(row.settings, secrets[row.id]?.password ?? ''),
      });
      if (out.length >= MAX_MESHTASTIC_MQTT_FEEDS) break;
    }
    return out;
  } catch (e) {
    console.debug('[meshtasticMqttFeeds] load failed ' + errLikeToLogString(e));
    return [];
  }
}

function toStored(feed: MeshtasticMqttFeed): StoredMeshtasticMqttFeed {
  const settings: Partial<MQTTSettings> = { ...feed.settings };
  // Credential material never belongs in plaintext metadata.
  delete settings.password;
  delete settings.channelPsks;
  return { ...feed, settings: settings as Omit<MQTTSettings, 'password'> };
}

async function saveNow(
  feeds: readonly MeshtasticMqttFeed[],
  document: MeshtasticMqttFeedsDocument,
): Promise<void> {
  const previousMetadata = localStorage.getItem(MESHTASTIC_MQTT_FEEDS_STORAGE_KEY);
  const previousSecrets = getCachedSecureSecret(MESHTASTIC_MQTT_FEEDS_SECRET_KEY);
  const passwords: Record<string, { password: string }> = {};
  for (const feed of feeds) passwords[feed.id] = { password: feed.settings.password };

  try {
    // Credentials first: metadata must never point at credentials that were not written.
    if (feeds.length === 0) await removeSecureSecret(MESHTASTIC_MQTT_FEEDS_SECRET_KEY);
    else await setSecureSecret(MESHTASTIC_MQTT_FEEDS_SECRET_KEY, JSON.stringify(passwords));
    localStorage.setItem(MESHTASTIC_MQTT_FEEDS_STORAGE_KEY, JSON.stringify(document));
  } catch (e) {
    // Restore both halves so a failed write leaves the last saved list intact.
    try {
      if (previousSecrets == null) await removeSecureSecret(MESHTASTIC_MQTT_FEEDS_SECRET_KEY);
      else await setSecureSecret(MESHTASTIC_MQTT_FEEDS_SECRET_KEY, previousSecrets);
      if (previousMetadata == null) localStorage.removeItem(MESHTASTIC_MQTT_FEEDS_STORAGE_KEY);
      else localStorage.setItem(MESHTASTIC_MQTT_FEEDS_STORAGE_KEY, previousMetadata);
    } catch (rollbackError) {
      console.warn(
        'mcL1579 [meshtasticMqttFeeds] rollback failed ' + errLikeToLogString(rollbackError),
      );
    }
    throw e instanceof Error ? e : new Error(String(e));
  }
}

/**
 * Persist uplink-feed metadata and credentials. The promise rejects when either write fails and
 * the previous saved document is restored, so callers can keep the draft and retry.
 */
export function persistMeshtasticMqttFeeds(feeds: readonly MeshtasticMqttFeed[]): Promise<void> {
  const limited = feeds.slice(0, MAX_MESHTASTIC_MQTT_FEEDS);
  const document: MeshtasticMqttFeedsDocument = {
    version: FEEDS_DOCUMENT_VERSION,
    feeds: limited.map(toStored),
  };
  const previous = pendingSave ?? Promise.resolve();
  const run = previous.catch(() => undefined).then(() => saveNow(limited, document));
  const tracked = run.finally(() => {
    // A newer save may have replaced this one; only clear our own reference.
    if (pendingSave === tracked) pendingSave = null;
  });
  pendingSave = tracked;
  return tracked;
}

/** Resolves once the latest credential write settles (tests / shutdown); rejects on failure. */
export async function flushMeshtasticMqttFeedsSave(): Promise<void> {
  await pendingSave;
}

/** Enabled feeds are bounded because each one holds a live socket. */
export function canEnableMeshtasticMqttFeed(feeds: readonly MeshtasticMqttFeed[]): boolean {
  return feeds.filter((feed) => feed.enabled).length < MAX_MESHTASTIC_MQTT_ENABLED_FEEDS;
}

export function createMeshtasticMqttFeed(args: {
  name: string;
  preset: MeshtasticMqttFeedPreset;
  settings: MQTTSettings;
  publishJsonMirror?: boolean;
  id?: string;
}): MeshtasticMqttFeed | null {
  const name = normalizeFeedName(args.name);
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
  return feeds.map((feed) => {
    if (feed.id !== id) return feed;
    // Keep raw input (including trailing spaces) while the user is typing; trim on blur.
    const name =
      patch.name !== undefined
        ? patch.name.slice(0, MESHTASTIC_MQTT_FEED_NAME_MAX_LENGTH)
        : feed.name;
    return { ...feed, ...patch, name };
  });
}

export function deleteMeshtasticMqttFeed(
  feeds: readonly MeshtasticMqttFeed[],
  id: string,
): MeshtasticMqttFeed[] {
  return feeds.filter((feed) => feed.id !== id);
}

/** Enabled feeds on one broker duplicate every uplink publish. */
export function meshtasticFeedOverrideWarning(
  feeds: readonly MeshtasticMqttFeed[],
  candidate: Pick<MeshtasticMqttFeed, 'id' | 'enabled' | 'settings'>,
): boolean {
  if (!candidate.enabled) return false;
  return feeds.some(
    (feed) =>
      feed.id !== candidate.id &&
      feed.enabled &&
      feed.settings.server.trim().toLowerCase() ===
        candidate.settings.server.trim().toLowerCase() &&
      feed.settings.port === candidate.settings.port,
  );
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
