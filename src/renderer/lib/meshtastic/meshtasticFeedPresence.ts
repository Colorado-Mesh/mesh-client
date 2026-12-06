import { errLikeToLogString } from '../errLikeToLogString';
import {
  type MeshtasticChannelConfigForMqtt,
  resolveMeshtasticMqttPublishFieldsForChannel,
} from '../meshtasticMqttPublish';

/** Refresh cadence while a publish-only feed is connected (maps expire stale nodes). */
export const MESHTASTIC_FEED_PRESENCE_INTERVAL_MS = 10 * 60 * 1000;

export interface MeshtasticFeedPresenceSelf {
  nodeNum: number;
  longName: string;
  shortName: string;
  latitude: number | null;
  longitude: number | null;
  altitude?: number;
}

export interface MeshtasticFeedPresenceInput {
  self: MeshtasticFeedPresenceSelf;
  channelConfigs: MeshtasticChannelConfigForMqtt[];
  manualPsks: string[];
}

const COORD_SCALE = 1e7;

/**
 * Reduce a 1e-7 degree coordinate to the channel's position precision (firmware semantics:
 * keep the top `bits` bits, then center in the cell). 0 means position sharing is off.
 */
export function truncateMeshtasticPositionI(valueI: number, bits: number): number {
  if (bits >= 32) return valueI | 0;
  const mask = (-1 << (32 - bits)) | 0;
  const half = 1 << (31 - bits);
  return ((valueI & mask) + half) | 0;
}

/**
 * Announce this client (NodeInfo, then Position when the channel allows it) to publish-only
 * uplink feeds so it appears on feed-backed maps. Feeds only: the primary broker is untouched.
 * Uplink-disabled channel 0 → nothing is sent; precision 0 → NodeInfo only (no location leak).
 */
export async function publishMeshtasticFeedPresence(
  input: MeshtasticFeedPresenceInput,
): Promise<void> {
  const { self, channelConfigs, manualPsks } = input;
  if (self.nodeNum <= 0) return;
  const channel = channelConfigs.find((c) => c.index === 0);
  if (!channel?.uplinkEnabled) return;
  const fields = resolveMeshtasticMqttPublishFieldsForChannel(0, channelConfigs, manualPsks);
  if (!fields.channelName) return;

  try {
    await window.electronAPI.mqtt.publishNodeInfo({
      from: self.nodeNum,
      longName: self.longName,
      shortName: self.shortName,
      channelName: fields.channelName,
      pskBase64: fields.pskBase64,
      publishJsonMirror: fields.publishJsonMirror,
      feedsOnly: true,
    });
    const bits = channel.positionPrecision ?? 0;
    if (bits <= 0 || self.latitude == null || self.longitude == null) return;
    await window.electronAPI.mqtt.publishPosition({
      from: self.nodeNum,
      channel: 0,
      channelName: fields.channelName,
      latitudeI: truncateMeshtasticPositionI(Math.round(self.latitude * COORD_SCALE), bits),
      longitudeI: truncateMeshtasticPositionI(Math.round(self.longitude * COORD_SCALE), bits),
      ...(self.altitude !== undefined && bits >= 32 ? { altitude: Math.round(self.altitude) } : {}),
      pskBase64: fields.pskBase64,
      publishJsonMirror: fields.publishJsonMirror,
      feedsOnly: true,
    });
  } catch (e) {
    console.debug('[meshtasticFeedPresence] publish skipped ' + errLikeToLogString(e));
  }
}
