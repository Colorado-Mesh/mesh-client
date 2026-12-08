import { randomBytes, randomInt } from 'crypto';
import { EventEmitter } from 'events';
import * as mqtt from 'mqtt';

import type { MQTTSettings, MQTTStatus } from '../renderer/lib/types';
import {
  MAX_MESHTASTIC_MQTT_ENABLED_FEEDS,
  MESHTASTIC_MQTT_PRIMARY_CONNECTION_ID,
} from '../shared/meshtasticMqttConnections';
import {
  MQTT_DEFAULT_RECONNECT_ATTEMPTS,
  MQTT_MAX_RECONNECT_ATTEMPTS,
} from '../shared/meshtasticMqttReconnect';
import { aggregateMqttLinkStats, type MqttLinkStatsSnapshot } from '../shared/mqttLinkStats';
import { computeMqttReconnectDelayMs } from '../shared/mqttReconnectSchedule';
import { mqttUsesTls } from '../shared/mqttTls';
import { isTransientNetworkError } from '../shared/networkTransientErrors';
import {
  buildDecodedJsonMirror,
  buildEncryptedEnvelope,
  buildNodeInfoDataBytes,
  buildPositionDataBytes,
  buildTextDataBytes,
  buildWaypointDataBytes,
  MESHTASTIC_MQTT_BROADCAST_ID,
  type MeshtasticWaypointInput,
} from './meshtastic-mqtt-envelope';
import { forceEndMqttClient } from './mqtt-client-teardown';
import { attachMqttLinkStats, createMqttLinkStats, type MqttLinkStats } from './mqtt-link-stats';
import {
  isMqttPacketTooLargeError,
  MQTT_MAX_PACKET_BYTES,
  type PacketLimitedMqttClientOptions,
} from './mqtt-packet-limits';
import { sanitizeLogMessage } from './sanitize-log-message';

/**
 * Publish-only Meshtastic MQTT uplink feeds (for example Liam Cottle's map).
 *
 * Each feed is its own mqtt.js client that NEVER subscribes: it cannot ingest, echo, or loop
 * traffic, so the primary `MQTTManager` stays the single source of inbound MQTT packets. Feeds
 * live in this sibling esbuild entry so they stay out of the measured main bundle.
 *
 * Failure points: a dead feed never affects the primary broker or the radio; a failed publish is
 * dropped (QoS 0, matching the primary) and logged at most once per window per feed.
 */

const FEED_KEEPALIVE_SEC = 60;
const FEED_CONNECT_ACK_MS = 12_000;
/** Minimum gap between repeated publish-failure warnings for one feed. */
const PUBLISH_WARN_INTERVAL_MS = 60_000;

export interface MeshtasticFeedConnectOptions {
  /** Also publish the cleartext JSON mirror when the packet's channel allows it. */
  publishJsonMirror?: boolean;
}

export interface MeshtasticFeedStatusEvent {
  status: MQTTStatus;
  connectionId: string;
}

export interface MeshtasticFeedErrorEvent {
  error: string;
  connectionId: string;
}

export interface MeshtasticFeedClientIdEvent {
  clientId: string;
  connectionId: string;
}

export interface MeshtasticFeedPublishArgs {
  from: number;
  to: number;
  channelName: string;
  /** Channel PSK the caller resolved (explicit publish PSK, radio/manual map, or default). */
  psk: Buffer;
  dataBytes: Uint8Array;
  /** Whether the packet's channel may be mirrored as cleartext JSON (caller policy). */
  publishJsonMirror: boolean;
  /** Reuse the primary broker's packet id so one logical packet carries one id everywhere. */
  packetId?: number;
}

export interface MeshtasticFeedPublishResult {
  /** Feeds that accepted the publish (connected clients). */
  published: number;
  packetId: number;
}

/** Fields shared by every feed publish wrapper. */
export interface FeedRouting {
  channelName: string;
  psk: Buffer;
  publishJsonMirror: boolean;
  packetId?: number;
}

class FeedConnection {
  status: MQTTStatus = 'disconnected';
  client: mqtt.MqttClient | null = null;
  clientId = '';
  retryCount = 0;
  reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  connectAckTimer: ReturnType<typeof setTimeout> | null = null;
  preferFastReconnect = false;
  suspended = false;
  lastPublishWarnAt = 0;
  readonly linkStats: MqttLinkStats = createMqttLinkStats();

  constructor(
    readonly id: string,
    public settings: MQTTSettings,
    public publishJsonMirror: boolean,
  ) {}
}

export class MeshtasticFeedPool extends EventEmitter {
  private readonly feeds = new Map<string, FeedConnection>();

  /**
   * Connect (or reconnect) one feed. Throws when the enabled-feed cap would be exceeded or the
   * id targets the primary slot; the renderer treats that as a failed connect.
   */
  connect(
    connectionId: string,
    settings: MQTTSettings,
    options: MeshtasticFeedConnectOptions = {},
  ): void {
    if (connectionId === MESHTASTIC_MQTT_PRIMARY_CONNECTION_ID) {
      throw new Error('Meshtastic MQTT feed cannot use the primary connection id');
    }
    const existing = this.feeds.get(connectionId);
    if (!existing && this.feeds.size >= MAX_MESHTASTIC_MQTT_ENABLED_FEEDS) {
      throw new Error(
        `Meshtastic MQTT feed limit reached (${MAX_MESHTASTIC_MQTT_ENABLED_FEEDS} connected feeds)`,
      );
    }
    if (existing) this.teardown(existing);
    const feed = new FeedConnection(connectionId, settings, options.publishJsonMirror === true);
    this.feeds.set(connectionId, feed);
    // Session counters start here (user-facing connect), not in doConnect — reconnect/resume keep counting.
    feed.linkStats.beginSession(mqttUsesTls(feed.settings));
    this.doConnect(feed);
  }

  /** Disconnect one feed, or every feed when `connectionId` is omitted. */
  disconnect(connectionId?: string): void {
    if (connectionId === undefined) {
      for (const feed of [...this.feeds.values()]) this.removeFeed(feed);
      return;
    }
    const feed = this.feeds.get(connectionId);
    if (feed) this.removeFeed(feed);
  }

  isAnyConnected(): boolean {
    for (const feed of this.feeds.values()) {
      if (feed.status === 'connected') return true;
    }
    return false;
  }

  getStatus(connectionId: string): MQTTStatus {
    return this.feeds.get(connectionId)?.status ?? 'disconnected';
  }

  getLinkStats(connectionId: string): MqttLinkStatsSnapshot | null {
    return this.feeds.get(connectionId)?.linkStats.snapshot() ?? null;
  }

  /** Sum of publish counters across every publish-only Meshtastic feed. */
  getAggregatedLinkStats(): MqttLinkStatsSnapshot | null {
    return aggregateMqttLinkStats(
      [...this.feeds.values()].map((feed) => feed.linkStats.snapshot()),
    );
  }

  getClientId(connectionId: string): string | null {
    const id = this.feeds.get(connectionId)?.clientId;
    return id ? id : null;
  }

  /** Ids of feeds with a live broker session. */
  connectedIds(): string[] {
    return [...this.feeds.values()].filter((f) => f.status === 'connected').map((f) => f.id);
  }

  /**
   * Publish one packet to every connected feed using each feed's own topic prefix. Feeds that are
   * connecting, reconnecting, or errored are skipped (publishing is best-effort uplink).
   *
   * Privacy: feeds are public-map endpoints (often plaintext MQTT with the public default channel
   * key), so only broadcast packets are uplinked. Direct messages (and any other non-broadcast
   * destination) are never fanned out; they reach only the primary broker.
   */
  publish(args: MeshtasticFeedPublishArgs): MeshtasticFeedPublishResult {
    const packetId = args.packetId ?? randomInt(0, 0x100000000);
    if (args.to >>> 0 !== MESHTASTIC_MQTT_BROADCAST_ID) return { published: 0, packetId };
    const shared = { ...args, packetId };
    let published = 0;
    for (const feed of this.feeds.values()) {
      if (feed.status !== 'connected' || !feed.client?.connected) continue;
      try {
        this.publishToFeed(feed, shared);
        published++;
      } catch (e) {
        // catch-no-log-ok logged (rate-limited, sanitized) by warnPublishFailed
        this.warnPublishFailed(feed, e);
      }
    }
    return { published, packetId };
  }

  publishText(
    args: FeedRouting & {
      from: number;
      destination?: number;
      text: string;
      emoji?: number;
      replyId?: number;
    },
  ): MeshtasticFeedPublishResult {
    return this.publish({
      ...args,
      from: args.from >>> 0,
      to: (args.destination ?? MESHTASTIC_MQTT_BROADCAST_ID) >>> 0,
      dataBytes: buildTextDataBytes(args),
    });
  }

  publishNodeInfo(
    args: FeedRouting & {
      from: number;
      longName: string;
      shortName: string;
      hwModel?: number;
    },
  ): MeshtasticFeedPublishResult {
    return this.publish({
      ...args,
      to: MESHTASTIC_MQTT_BROADCAST_ID,
      dataBytes: buildNodeInfoDataBytes(args),
    });
  }

  publishPosition(
    args: FeedRouting & {
      from: number;
      latitudeI: number;
      longitudeI: number;
      altitude?: number;
    },
  ): MeshtasticFeedPublishResult {
    return this.publish({
      ...args,
      to: MESHTASTIC_MQTT_BROADCAST_ID,
      dataBytes: buildPositionDataBytes(args),
    });
  }

  publishWaypoint(
    args: FeedRouting & { from: number; to: number; waypoint: MeshtasticWaypointInput },
  ): MeshtasticFeedPublishResult {
    return this.publish({
      ...args,
      from: args.from >>> 0,
      to: args.to >>> 0,
      dataBytes: buildWaypointDataBytes(args.waypoint),
    });
  }

  /** Close sockets before the OS suspends; resume reconnects only feeds that were active. */
  handlePowerSuspend(): void {
    for (const feed of this.feeds.values()) {
      feed.suspended = true;
      this.clearTimers(feed);
      this.endClient(feed);
      this.setStatus(feed, 'disconnected');
    }
  }

  handlePowerResume(): void {
    for (const feed of this.feeds.values()) {
      if (!feed.suspended) continue;
      feed.suspended = false;
      feed.retryCount = 0;
      this.doConnect(feed);
    }
  }

  private publishToFeed(feed: FeedConnection, args: MeshtasticFeedPublishArgs): void {
    const client = feed.client;
    if (!client) return;
    const topicPrefix = feed.settings.topicPrefix;
    const built = buildEncryptedEnvelope({
      from: args.from,
      to: args.to,
      channelName: args.channelName,
      psk: args.psk,
      dataBytes: args.dataBytes,
      topicPrefix,
      packetId: args.packetId,
    });
    client.publish(built.topic, built.payload, (err?: Error) => {
      if (err) this.warnPublishFailed(feed, err);
    });
    if (!feed.publishJsonMirror || !args.publishJsonMirror) return;
    try {
      const mirror = buildDecodedJsonMirror({
        fromId: args.from >>> 0,
        toId: args.to >>> 0,
        channelHash: built.channelHash,
        channelName: args.channelName,
        gatewayId: built.gatewayId,
        packetId: built.packetId,
        dataBytes: args.dataBytes,
        topicPrefix,
      });
      if (mirror) client.publish(mirror.topic, mirror.payload, { qos: 0 });
    } catch (e) {
      // catch-no-log-ok logged (rate-limited, sanitized) by warnPublishFailed
      // The encrypted uplink is already sent; only the optional mirror is skipped.
      this.warnPublishFailed(feed, e);
    }
  }

  private warnPublishFailed(feed: FeedConnection, e: unknown): void {
    const now = Date.now();
    if (now - feed.lastPublishWarnAt < PUBLISH_WARN_INTERVAL_MS) return;
    feed.lastPublishWarnAt = now;
    console.warn(
      'mcL1585 [Meshtastic MQTT feed] publish failed:',
      sanitizeLogMessage(feed.id),
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
  }

  private setStatus(feed: FeedConnection, status: MQTTStatus): void {
    if (feed.status === status) return;
    feed.status = status;
    const event: MeshtasticFeedStatusEvent = { status, connectionId: feed.id };
    this.emit('status', event);
  }

  private setError(feed: FeedConnection, message: string): void {
    this.clearTimers(feed);
    this.endClient(feed);
    feed.linkStats.noteDisconnected();
    feed.status = 'error';
    this.emit('status', {
      status: 'error',
      connectionId: feed.id,
    } satisfies MeshtasticFeedStatusEvent);
    this.emit('error', {
      error: message,
      connectionId: feed.id,
    } satisfies MeshtasticFeedErrorEvent);
  }

  private clearTimers(feed: FeedConnection): void {
    if (feed.reconnectTimer) {
      clearTimeout(feed.reconnectTimer);
      feed.reconnectTimer = null;
    }
    if (feed.connectAckTimer) {
      clearTimeout(feed.connectAckTimer);
      feed.connectAckTimer = null;
    }
  }

  private endClient(feed: FeedConnection): void {
    if (feed.client) {
      forceEndMqttClient(feed.client);
      feed.client = null;
    }
  }

  private teardown(feed: FeedConnection): void {
    this.clearTimers(feed);
    this.endClient(feed);
  }

  private removeFeed(feed: FeedConnection): void {
    this.teardown(feed);
    feed.linkStats.noteDisconnected();
    this.feeds.delete(feed.id);
    feed.status = 'disconnected';
    this.emit('status', {
      status: 'disconnected',
      connectionId: feed.id,
    } satisfies MeshtasticFeedStatusEvent);
  }

  private buildConnectOptions(feed: FeedConnection): PacketLimitedMqttClientOptions {
    const { settings } = feed;
    const host = settings.server.trim();
    const usesTls = mqttUsesTls(settings);
    const rejectUnauthorized = usesTls ? !settings.tlsInsecure : false;
    const common = {
      maximumPacketSize: MQTT_MAX_PACKET_BYTES,
      host,
      port: settings.port,
      clientId: feed.clientId,
      username: settings.username || undefined,
      password: settings.password || undefined,
      clean: true,
      keepalive: FEED_KEEPALIVE_SEC,
      connectTimeout: FEED_CONNECT_ACK_MS,
      reconnectPeriod: 0,
      protocolVersion: 4 as const, // force MQTT 3.1.1; avoids v5 negotiation issues
      rejectUnauthorized,
    };
    if (settings.useWebSocket === true) {
      return {
        ...common,
        protocol: usesTls ? 'wss' : 'ws',
        path: settings.wsPath ?? '/mqtt',
        wsOptions: { family: 4, maxPayload: MQTT_MAX_PACKET_BYTES },
      };
    }
    return { ...common, protocol: usesTls ? 'mqtts' : 'mqtt' };
  }

  private doConnect(feed: FeedConnection): void {
    this.clearTimers(feed);
    this.endClient(feed);
    this.setStatus(feed, 'connecting');
    feed.clientId =
      feed.settings.clientId?.trim() || `meshtastic-feed-${randomBytes(4).toString('hex')}`;

    const client = mqtt.connect(this.buildConnectOptions(feed));
    feed.client = client;
    // mqtt.js can emit close/error after end(true); a replaced client's handlers must not
    // touch its successor's state (same identity gate as MQTTManager).
    const isCurrent = () => feed.client === client;
    attachMqttLinkStats(client, feed.linkStats, isCurrent);

    console.debug(
      '[Meshtastic MQTT feed] connect start',
      sanitizeLogMessage(feed.id),
      sanitizeLogMessage(`${feed.settings.server}:${feed.settings.port}`),
    );

    client.on('error', (err: Error & { code?: string | number }) => {
      if (!isCurrent()) return;
      if (isMqttPacketTooLargeError(err)) {
        this.setError(feed, 'Broker sent an oversized MQTT packet; feed disabled until reconnect');
        return;
      }
      if (err.message === 'connack timeout') feed.preferFastReconnect = true;
      if (isTransientNetworkError(err)) {
        console.warn(
          'mcL1581 [Meshtastic MQTT feed] network error (will reconnect):',
          sanitizeLogMessage(feed.id),
          sanitizeLogMessage(err.message),
        );
        return;
      }
      console.error(
        'mcL1582 [Meshtastic MQTT feed] fatal connection error:',
        sanitizeLogMessage(feed.id),
        sanitizeLogMessage(err.message),
      );
      this.setError(feed, err.message);
    });

    feed.connectAckTimer = setTimeout(() => {
      feed.connectAckTimer = null;
      if (!isCurrent() || feed.status !== 'connecting') return;
      console.error(
        'mcL1584 [Meshtastic MQTT feed] no CONNACK within',
        `${FEED_CONNECT_ACK_MS / 1000}s`,
        sanitizeLogMessage(feed.id),
      );
      feed.preferFastReconnect = true;
      // Ending the client routes through the normal `close` handler and its retry budget.
      forceEndMqttClient(client);
    }, FEED_CONNECT_ACK_MS);

    client.on('connect', () => {
      if (!isCurrent()) return;
      if (feed.connectAckTimer) {
        clearTimeout(feed.connectAckTimer);
        feed.connectAckTimer = null;
      }
      feed.retryCount = 0;
      this.setStatus(feed, 'connected');
      this.emit('clientId', {
        clientId: feed.clientId,
        connectionId: feed.id,
      } satisfies MeshtasticFeedClientIdEvent);
    });

    client.on('close', () => {
      if (!isCurrent()) return;
      this.clearTimers(feed);
      if (feed.status === 'disconnected' || feed.status === 'error' || feed.suspended) return;
      const maxRetries = Math.max(
        1,
        Math.min(
          feed.settings.maxRetries ?? MQTT_DEFAULT_RECONNECT_ATTEMPTS,
          MQTT_MAX_RECONNECT_ATTEMPTS,
        ),
      );
      if (feed.retryCount >= maxRetries) {
        console.warn(
          'mcL1586 [Meshtastic MQTT feed] retries exhausted:',
          sanitizeLogMessage(feed.id),
        );
        this.setError(
          feed,
          `Connection lost after ${maxRetries} reconnect attempt${maxRetries === 1 ? '' : 's'}`,
        );
        return;
      }
      feed.retryCount++;
      const delay = computeMqttReconnectDelayMs({
        protocol: 'meshtastic',
        attempt: feed.retryCount,
        meshtasticConnackFastReconnect: feed.preferFastReconnect,
      });
      feed.preferFastReconnect = false;
      console.warn(
        `mcL1583 [Meshtastic MQTT feed] reconnecting in ${delay}ms (attempt ${feed.retryCount}/${maxRetries}):`,
        sanitizeLogMessage(feed.id),
      );
      feed.linkStats.noteDisconnected();
      this.setStatus(feed, 'disconnected');
      feed.reconnectTimer = setTimeout(() => {
        feed.reconnectTimer = null;
        if (this.feeds.get(feed.id) === feed) this.doConnect(feed);
      }, delay);
    });

    client.on('offline', () => {
      if (!isCurrent()) return;
      if (feed.status === 'disconnected' || feed.status === 'error') return;
      this.setStatus(feed, 'connecting');
    });
  }
}
