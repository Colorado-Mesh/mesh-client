import { parseStoredJson } from './parseStoredJson';
import { getCachedSecureSecret, removeSecureSecret, setSecureSecret } from './secureSecretStorage';
import type { MQTTSettings } from './types';

/**
 * Shared storage/list helpers for publish-only MQTT feeds (MeshCore analyzer feeds and Meshtastic
 * uplink feeds). Protocol modules keep their own types, presets, limits, and log ids; this module
 * only owns the mechanics that must stay identical between them.
 */

export const MQTT_FEED_NAME_MAX_LENGTH = 60;
const MQTT_FEED_ID_MAX_LENGTH = 64;

/** Fields every publish-only feed carries, regardless of protocol. */
export interface MqttFeedBase {
  id: string;
  name: string;
  enabled: boolean;
  settings: MQTTSettings;
}

/** Saved shape of a feed: credentials never live in the plaintext metadata document. */
export type StoredMqttFeed<T extends { settings: MQTTSettings }> = Omit<T, 'settings'> & {
  settings: Omit<MQTTSettings, 'password'>;
};

export interface StoredMqttFeedBase {
  id: string;
  name: string;
  preset: string;
  enabled: boolean;
  settings: Omit<MQTTSettings, 'password'>;
}

export function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

export function normalizeMqttFeedName(name: string): string {
  return name.trim().slice(0, MQTT_FEED_NAME_MAX_LENGTH);
}

/**
 * Structural validation of one stored feed row. Protocol modules add their own extra checks (for
 * example Meshtastic's `publishJsonMirror`) on top of the narrowed result.
 */
export function isStoredMqttFeedBase(
  v: unknown,
  options: { knownPresets: ReadonlySet<string>; idMaxLength?: number },
): v is StoredMqttFeedBase & Record<string, unknown> {
  if (!isRecord(v)) return false;
  const idMax = options.idMaxLength ?? MQTT_FEED_ID_MAX_LENGTH;
  if (typeof v.id !== 'string' || v.id.length === 0 || v.id.length > idMax) return false;
  if (typeof v.name !== 'string') return false;
  if (typeof v.enabled !== 'boolean') return false;
  if (typeof v.preset !== 'string' || !options.knownPresets.has(v.preset)) return false;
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

export function mergeMqttFeedSettings(
  defaults: MQTTSettings,
  stored: Omit<MQTTSettings, 'password'>,
  password: string,
): MQTTSettings {
  return { ...defaults, ...stored, password };
}

/** Saved feed passwords keyed by feed id. A missing or corrupt secret yields an empty map. */
export function loadMqttFeedPasswords(
  secretKey: string,
  tag: string,
): Record<string, { password?: string } | undefined> {
  return (
    parseStoredJson<Record<string, { password?: string } | undefined>>(
      getCachedSecureSecret(secretKey),
      tag,
    ) ?? {}
  );
}

/**
 * Drop credential material before a feed is written to plaintext metadata. `channelPsks` is
 * Meshtastic-only but can survive a legacy cross-protocol migration, so it is stripped too.
 */
export function toStoredMqttFeed<T extends { settings: MQTTSettings }>(feed: T): StoredMqttFeed<T> {
  const settings: Partial<MQTTSettings> = { ...feed.settings };
  delete settings.password;
  delete settings.channelPsks;
  return { ...feed, settings: settings as Omit<MQTTSettings, 'password'> };
}

/**
 * Write feed credentials and metadata as one unit. Credentials go first so metadata never points
 * at credentials that were not written; on failure both halves are restored so the last saved
 * list stays intact. `onRollbackFailed` lets the caller log with its own `mcL####` id.
 */
export async function saveMqttFeedsAtomically(args: {
  metadataKey: string;
  secretKey: string;
  feeds: readonly Pick<MqttFeedBase, 'id' | 'settings'>[];
  metadata: unknown;
  onRollbackFailed: (error: unknown) => void;
}): Promise<void> {
  const { metadataKey, secretKey, feeds, metadata, onRollbackFailed } = args;
  const previousMetadata = localStorage.getItem(metadataKey);
  const previousSecrets = getCachedSecureSecret(secretKey);
  const passwords: Record<string, { password: string }> = {};
  for (const feed of feeds) passwords[feed.id] = { password: feed.settings.password };

  try {
    if (feeds.length === 0) await removeSecureSecret(secretKey);
    else await setSecureSecret(secretKey, JSON.stringify(passwords));
    localStorage.setItem(metadataKey, JSON.stringify(metadata));
  } catch (e) {
    try {
      if (previousSecrets == null) await removeSecureSecret(secretKey);
      else await setSecureSecret(secretKey, previousSecrets);
      if (previousMetadata == null) localStorage.removeItem(metadataKey);
      else localStorage.setItem(metadataKey, previousMetadata);
    } catch (rollbackError) {
      // catch-no-log-ok reported through onRollbackFailed, which logs with the caller's mcL id
      onRollbackFailed(rollbackError);
    }
    throw e instanceof Error ? e : new Error(String(e));
  }
}

/** Serializes saves so a slow credential write can never be overtaken by a newer one. */
export function createMqttFeedSaveQueue(): {
  enqueue: (run: () => Promise<void>) => Promise<void>;
  flush: () => Promise<void>;
} {
  let pending: Promise<void> | null = null;
  return {
    enqueue(run) {
      const previous = pending ?? Promise.resolve();
      const result = previous.catch(() => undefined).then(run);
      const tracked = result.finally(() => {
        // A newer save may have replaced this one; only clear our own reference.
        if (pending === tracked) pending = null;
      });
      pending = tracked;
      return tracked;
    },
    async flush() {
      await pending;
    },
  };
}

/** Enabled feeds are bounded because each one holds a live socket. */
export function canEnableMqttFeed(feeds: readonly { enabled: boolean }[], max: number): boolean {
  return feeds.filter((feed) => feed.enabled).length < max;
}

/** Patch one feed in a list. Raw name input is kept (length-capped); callers trim on blur. */
export function patchMqttFeedInList<T extends { id: string; name: string }>(
  feeds: readonly T[],
  id: string,
  patch: Partial<T>,
): T[] {
  return feeds.map((feed) => {
    if (feed.id !== id) return feed;
    const name =
      patch.name !== undefined ? patch.name.slice(0, MQTT_FEED_NAME_MAX_LENGTH) : feed.name;
    return { ...feed, ...patch, name };
  });
}

export function removeMqttFeedFromList<T extends { id: string }>(
  feeds: readonly T[],
  id: string,
): T[] {
  return feeds.filter((feed) => feed.id !== id);
}

/**
 * Two enabled feeds on the same broker (server and port) duplicate every publish. The same topic
 * on different brokers is the intended fan-out and must not warn.
 */
export function mqttFeedOverrideWarning(
  feeds: readonly Pick<MqttFeedBase, 'id' | 'enabled' | 'settings'>[],
  candidate: Pick<MqttFeedBase, 'id' | 'enabled' | 'settings'>,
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
