import { MESHTASTIC_MQTT_PRIMARY_CONNECTION_ID } from '@/shared/meshtasticMqttConnections';

import { errLikeToLogString } from './errLikeToLogString';
import { loadMeshtasticMqttFeeds, type MeshtasticMqttFeed } from './meshtasticMqttFeeds';
import type { MQTTSettings } from './types';

export interface MeshtasticMqttFeedConnectFailure {
  feedId: string;
  message: string;
}

/** Wire settings for one publish-only feed (`role: 'feed'` + the feed id as connection id). */
export function buildMeshtasticMqttFeedConnectSettings(
  feed: MeshtasticMqttFeed,
): MQTTSettings & { connectionId: string; role: 'feed'; publishJsonMirror: boolean } {
  if (feed.id === MESHTASTIC_MQTT_PRIMARY_CONNECTION_ID) {
    throw new Error('Meshtastic MQTT feed id must not be the primary connection id');
  }
  return {
    ...feed.settings,
    // Feeds never auto-launch on their own; `enabled` + startup connect handle that.
    autoLaunch: false,
    mqttTransportProtocol: 'meshtastic',
    connectionId: feed.id,
    role: 'feed',
    publishJsonMirror: feed.publishJsonMirror,
  };
}

/**
 * Connect one feed. Startup attempts skip feeds that were removed or disabled meanwhile; an
 * explicit one-off connect (Connection panel) supplies its own `isStillCurrent`.
 */
export async function connectMeshtasticMqttFeed(
  feed: MeshtasticMqttFeed,
  options?: { isStillCurrent?: () => boolean },
): Promise<boolean> {
  const stillCurrent =
    options?.isStillCurrent ??
    (() => loadMeshtasticMqttFeeds().some((current) => current.id === feed.id && current.enabled));
  if (!stillCurrent()) {
    console.debug('[meshtasticMqttFeedConnect] feed removed or disabled before connect; skipping');
    return false;
  }
  await window.electronAPI.mqtt.connect(buildMeshtasticMqttFeedConnectSettings(feed));
  return true;
}

export async function disconnectMeshtasticMqttFeed(feedId: string): Promise<void> {
  await window.electronAPI.mqtt.disconnect('meshtastic', feedId);
}

/**
 * Connect every enabled feed. One failing broker must not block the others; failures are
 * collected so the caller can surface them together.
 */
export async function connectEnabledMeshtasticMqttFeeds(
  feeds: readonly MeshtasticMqttFeed[],
): Promise<{ connected: number; failures: MeshtasticMqttFeedConnectFailure[] }> {
  const failures: MeshtasticMqttFeedConnectFailure[] = [];
  let connected = 0;
  for (const feed of feeds) {
    if (!feed.enabled) continue;
    try {
      if (await connectMeshtasticMqttFeed(feed)) connected += 1;
    } catch (e) {
      failures.push({ feedId: feed.id, message: e instanceof Error ? e.message : String(e) });
      console.warn(
        'mcL1587 [meshtasticMqttFeedConnect] feed connect failed ' + errLikeToLogString(e),
      );
    }
  }
  return { connected, failures };
}
