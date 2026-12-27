import { createHash, randomBytes } from 'crypto';
import { EventEmitter } from 'events';
import * as mqtt from 'mqtt';

import type { MQTTSettings, MQTTStatus } from '../renderer/lib/types';
import { meshcoreAnalyzerPacketFields } from '../shared/meshcoreAnalyzerPacket';
import type { MeshcoreMqttChatEnvelopeV1 } from '../shared/meshcoreMqttEnvelope';
import { tryParseMeshcoreMqttChatEnvelope } from '../shared/meshcoreMqttEnvelope';
import {
  MQTT_DEFAULT_RECONNECT_ATTEMPTS,
  MQTT_MAX_RECONNECT_ATTEMPTS,
} from '../shared/meshtasticMqttReconnect';
import type { MqttLinkStatsSnapshot } from '../shared/mqttLinkStats';
import { computeMqttReconnectDelayMs } from '../shared/mqttReconnectSchedule';
import { mqttUsesTls } from '../shared/mqttTls';
import { isTransientNetworkError } from '../shared/networkTransientErrors';
import { sanitizeLogMessage } from './log-service';
import { endMqttClientGracefully, forceEndMqttClient } from './mqtt-client-teardown';
import { attachMqttLinkStats, createMqttLinkStats } from './mqtt-link-stats';
import {
  isMqttPacketTooLargeError,
  MQTT_MAX_PACKET_BYTES,
  mqttPacketTooLargeMessage,
  mqttPayloadByteLength,
  type PacketLimitedMqttClientOptions,
} from './mqtt-packet-limits';

export type { MeshcoreMqttChatEnvelopeV1 } from '../shared/meshcoreMqttEnvelope';

function normalizePrefix(prefix: string): string {
  const p = (prefix || 'msh').trim();
  return p.endsWith('/') ? p.slice(0, -1) : p;
}

export interface MeshcorePacketLogArgs {
  origin: string;
  /** Public key (hex) of the radio that heard the packet, once it has said who it is. */
  publicKey?: string;
  snr: number;
  rssi: number;
  rawHex: string;
}

/**
 * Analyzer feed topic tail (`meshcoretomqtt` layout). Publish-only feeds each own a topic prefix /
 * v1_ pubkey, so the topic is resolved per connection while the payload stays shared.
 */
export function meshcorePacketTopicTail(settings: MQTTSettings): string {
  const base = normalizePrefix(settings.topicPrefix || 'msh');
  const pubKey = /^v1_([0-9a-f]{64})$/i.exec(settings.username ?? '')?.[1]?.toUpperCase();
  return pubKey ? `${base}/${pubKey}/packets` : `${base}/meshcore/packets`;
}

/**
 * Serialize one heard packet the way the reference observers (meshcore-packet-capture,
 * meshcoretomqtt) do: every field comes from the raw frame, clock fields are UTC, and `hash` is
 * the firmware packet hash. Null when the frame cannot be decoded.
 */
export function buildMeshcorePacketLogPayload(
  args: MeshcorePacketLogArgs,
  pubKey?: string,
  now = new Date(),
): string | null {
  const raw = Buffer.from(args.rawHex, 'hex');
  const fields = meshcoreAnalyzerPacketFields(raw);
  if (!fields) return null;
  const timestamp = now.toISOString();
  const [year, month, day] = timestamp.slice(0, 10).split('-');
  const payload: Record<string, string> = {
    origin: args.origin.slice(0, 200),
    ...(pubKey ? { origin_id: pubKey } : {}),
    timestamp,
    type: 'PACKET',
    direction: 'rx',
    time: timestamp.slice(11, 19),
    date: `${day}/${month}/${year}`,
    len: String(fields.len),
    packet_type: String(fields.packetType),
    route: fields.route,
    payload_len: String(fields.payloadLen),
    raw: raw.toString('hex').toUpperCase(),
    SNR: String(args.snr),
    RSSI: String(args.rssi),
    hash: createHash('sha256').update(fields.hashInput).digest('hex').slice(0, 16).toUpperCase(),
    ...(fields.path === undefined ? {} : { path: fields.path }),
  };
  return JSON.stringify(payload);
}

/** v1_ username pubkey used for `origin_id` + per-pubkey topic segments. */
export function meshcoreMqttPubKey(settings: MQTTSettings): string | undefined {
  return /^v1_([0-9a-f]{64})$/i.exec(settings.username ?? '')?.[1]?.toUpperCase();
}

/** Message the broker publishes for us if the connection drops without a goodbye. */
export interface MeshcoreMqttWill {
  topic: string;
  payload: string;
}

/** For debug logs only — actual connect uses the same option-object shape as MQTTManager. */
function buildMeshcoreUrlForLog(settings: MQTTSettings): string {
  const host = settings.server.trim();
  const usesTls = mqttUsesTls(settings);
  if (settings.useWebSocket === true) {
    const wsPath = settings.wsPath ?? '/mqtt';
    const scheme = usesTls ? 'wss' : 'ws';
    return `${scheme}://${host}:${settings.port}${wsPath}`;
  }
  return usesTls ? `mqtts://${host}:${settings.port}` : `mqtt://${host}:${settings.port}`;
}

/** Time allowed for TCP/TLS/WebSocket + MQTT CONNACK (slow networks, captive portals). */
const MESHCORE_MQTT_CONNECT_ACK_MS = 30_000;
/** Send WebSocket-level ping frames so LB/proxy idle timers see traffic at ~10s intervals. */
const MESHCORE_MQTT_WSS_PING_MS = 10_000;
/**
 * A session that lasted this long is considered stable. When the next disconnect occurs after a
 * stable session, retryCount resets to 0 so the full retry budget is available again. Ten
 * minutes avoids a flapping broker resetting the budget on every few-minute reconnect.
 */
/**
 * MeshCore dampens flapping brokers by requiring a 10-minute session before replenishing the
 * retry budget. MeshCom keeps the original 30-second threshold so routine short sessions do not
 * exhaust automatic reconnects after a broker recovers.
 */
export const MESHCORE_MQTT_CONNECTION_STABLE_THRESHOLD_MS = 10 * 60_000;
export const MESHCOM_MQTT_CONNECTION_STABLE_THRESHOLD_MS = 30_000;
/**
 * A broker that sends CONNACK(0) and immediately closes the socket (e.g. blocked Area IATA,
 * publish ACL denial, or async JWT rejection) typically drops within a second or two.
 */
const MESHCORE_MQTT_RAPID_DROP_MS = 5_000;
/** Surface an error after this many consecutive rapid post-CONNACK drops instead of hiding in backoff. */
const MESHCORE_MQTT_RAPID_DROP_ERROR_THRESHOLD = 3;

export class MeshcoreMqttAdapter extends EventEmitter {
  private readonly protocol: 'meshcore' | 'meshcom';
  /** `role:connectionId` label so multi-broker pool retry churn is attributable in logs. */
  private connectionLabel: string | null;
  private client: mqtt.MqttClient | null = null;
  private status: MQTTStatus = 'disconnected';
  private clientIdStr = '';
  /** RX/TX publish counters for the Connection panel (display-only). */
  private readonly linkStats = createMqttLinkStats();
  private lastSettings: MQTTSettings | null = null;
  /** Packet-analyzer feeds never subscribe or ingest chat — publish-only like v1_ brokers. */
  private publishOnly = false;
  /** Asked on every connect, so a will always matches the state at that moment. */
  private resolveWill: (() => MeshcoreMqttWill | null) | null = null;
  private connectAckTimer: ReturnType<typeof setTimeout> | null = null;
  private subscribeTimer: ReturnType<typeof setTimeout> | null = null;
  /** True when a watchdog tore the client down — suppress noisy subscribe(err) after. */
  private connectAbortByWatchdog = false;
  /** One-shot: log first inbound MQTT message for broker delivery diagnostics. */
  private firstMessageLogged = false;
  private wssPingTimer: ReturnType<typeof setInterval> | null = null;
  private connectionWatchdogTimer: ReturnType<typeof setInterval> | null = null;
  private lastPacketReceivedAt = 0;
  private pingReqLogged = false;
  private pingRespLogged = false;
  private retryCount = 0;
  private rapidPostConnectDrops = 0;
  private lastTransientError: string | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private lastConnected: number | null = null;
  private disconnectCount = 0;
  private tokenRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  /** True when a token refresh was requested on close — hold reconnect until updateToken() fires. */
  private pendingReconnect = false;
  private pendingReconnectTimer: ReturnType<typeof setTimeout> | null = null;
  /** Short-circuit JWT reconnect backoff after macOS wake. */
  private powerWakeReconnect = false;
  /** A manual session is trying to reclaim a working Observer login after wake. */
  private observerHandoffPending = false;
  /** Grace period before expiry to trigger proactive refresh (5 minutes in ms). */
  private static readonly TOKEN_GRACE_PERIOD_MS = 5 * 60 * 1000;
  /** Proactive refresh schedule (50 minutes in ms = 90% of 60-minute token). */
  private static readonly PROACTIVE_REFRESH_MS = 54 * 60 * 1000;
  /**
   * Safety timeout: if renderer never responds to token refresh request, reconnect anyway.
   * 15s to allow for cold dynamic-import of @michaelhart/meshcore-decoder in the renderer.
   */
  private static readonly PENDING_RECONNECT_TIMEOUT_MS = 15_000;

  /** Event emitted when token needs refresh (before reconnect). */
  static readonly EVENT_TOKEN_REFRESH_NEEDED = 'tokenRefreshNeeded';
  /** Event emitted when proactive token refresh should occur. */
  static readonly EVENT_PROACTIVE_TOKEN_REFRESH = 'proactiveTokenRefresh';

  constructor(
    protocol: 'meshcore' | 'meshcom' = 'meshcore',
    options?: { connectionId?: string; role?: string },
  ) {
    super();
    this.protocol = protocol;
    const connectionId = options?.connectionId?.trim();
    const role = options?.role?.trim();
    this.connectionLabel = connectionId ? (role ? `${role}:${connectionId}` : connectionId) : null;
  }

  private get logTag(): string {
    return this.protocol === 'meshcom' ? '[MeshCom MQTT]' : '[MeshCore MQTT]';
  }

  /** Log prefix keeps the exact `[MeshCore MQTT]` tag first, then optional pool context. */
  private get logPrefix(): string {
    return this.connectionLabel ? `${this.logTag} [${this.connectionLabel}]` : this.logTag;
  }

  private get stableSessionThresholdMs(): number {
    return this.protocol === 'meshcom'
      ? MESHCOM_MQTT_CONNECTION_STABLE_THRESHOLD_MS
      : MESHCORE_MQTT_CONNECTION_STABLE_THRESHOLD_MS;
  }

  getStatus(): MQTTStatus {
    return this.status;
  }

  getClientId(): string {
    return this.clientIdStr;
  }

  getSettings(): MQTTSettings | null {
    return this.lastSettings;
  }

  /** Only a still-unaccepted or immediately rejected wake login needs a fresh attempt. */
  isObserverHandoffPending(): boolean {
    return this.observerHandoffPending;
  }

  /**
   * The pool matched a recovered Observer login to the same signed radio and endpoint.
   * Both roles are publish-only on v1 brokers. Keep the accepted socket's credentials,
   * refresh deadline and watchdog, but use the manual owner's routing and retry policy.
   */
  adoptManualRole(manual: MeshcoreMqttAdapter): void {
    if (!this.lastSettings || !manual.lastSettings || this.status !== 'connected') {
      throw new Error('MeshCore MQTT: missing session during Observer handoff');
    }
    this.lastSettings = {
      ...this.lastSettings,
      topicPrefix: manual.lastSettings.topicPrefix,
      meshcorePacketLoggerEnabled: manual.isPacketLoggerEnabled(),
      maxRetries: manual.lastSettings.maxRetries,
    };
    this.retryCount = Math.max(this.retryCount, manual.retryCount);
    this.connectionLabel = manual.connectionLabel;
    this.publishOnly = manual.publishOnly;
    this.resolveWill = manual.resolveWill;
  }

  private get retryLimit(): number {
    return Math.max(
      1,
      Math.min(
        this.lastSettings?.maxRetries ?? MQTT_DEFAULT_RECONNECT_ATTEMPTS,
        MQTT_MAX_RECONNECT_ATTEMPTS,
      ),
    );
  }

  /**
   * A rejected wake login has released its slot, so its normal socket retry is inactive.
   * Give the renderer another chance to sign without reopening the expired login.
   */
  watchWakeToken(isCurrent: () => boolean): void {
    if (!this.observerHandoffPending || this.status !== 'error') return;
    this.clearTokenRefreshTimer();
    this.tokenRefreshTimer = setTimeout(() => {
      this.tokenRefreshTimer = null;
      if (!isCurrent() || !this.lastSettings || this.status !== 'error') return;
      if (this.retryCount >= this.retryLimit) {
        this.setError('MQTT token refresh timed out. Reconnect to try again.');
        return;
      }
      this.retryCount++;
      this.emit(MeshcoreMqttAdapter.EVENT_TOKEN_REFRESH_NEEDED, this.lastSettings.server);
    }, MeshcoreMqttAdapter.PENDING_RECONNECT_TIMEOUT_MS);
  }

  getTokenInfo(serverHost: string): { token: string; expiresAt: number } | null {
    const settings = this.lastSettings;
    if (!settings?.server || settings.server !== serverHost) return null;
    const expiresAt = settings.tokenExpiresAt;
    if (!expiresAt || !settings.password) return null;
    return { token: settings.password, expiresAt };
  }

  /**
   * Apply a refreshed JWT. `expectedServer` guards against a late refresh response landing on a
   * session that has since switched brokers (or reused the same connection id).
   *
   * MQTT 3.1.1 sends credentials only at CONNECT, so a live session must reconnect to apply the
   * new password — storing it and only rescheduling the proactive timer left overnight feeds on
   * the expired JWT until keepalive drop.
   */
  updateToken(token: string, expiresAt: number, expectedServer?: string): void {
    if (!this.lastSettings) {
      this.clearTokenRefreshTimer();
      return;
    }
    if (expectedServer !== undefined && this.lastSettings.server !== expectedServer) {
      console.debug(
        `${this.logPrefix} ignoring token for a different broker`,
        sanitizeLogMessage(expectedServer),
      );
      return;
    }
    this.lastSettings.password = token;
    this.lastSettings.tokenExpiresAt = expiresAt;
    this.clearTokenRefreshTimer();
    // A wake reply can land between a socket error and its close. Replace that socket
    // in place, preserving the retry budget and any backoff already scheduled.
    if (
      this.pendingReconnect ||
      (this.observerHandoffPending && this.status === 'disconnected' && !this.reconnectTimer)
    ) {
      this.pendingReconnect = false;
      if (this.pendingReconnectTimer) {
        clearTimeout(this.pendingReconnectTimer);
        this.pendingReconnectTimer = null;
      }
      console.debug(`${this.logPrefix} Token updated, triggering pending reconnect`);
      this._doConnect(this.lastSettings);
      return;
    }
    if (this.status === 'connected' || this.status === 'connecting') {
      console.debug(`${this.logPrefix} Token updated, reconnecting to apply JWT`);
      this._doConnect(this.lastSettings);
    }
  }

  private clearTokenRefreshTimer(): void {
    if (this.tokenRefreshTimer) {
      clearTimeout(this.tokenRefreshTimer);
      this.tokenRefreshTimer = null;
    }
  }

  private scheduleTokenRefresh(): void {
    this.clearTokenRefreshTimer();
    const expiresAt = this.lastSettings?.tokenExpiresAt;
    if (!expiresAt || this.status !== 'connected') return;
    const now = Date.now();
    const timeUntilExpiry = expiresAt - now;
    // Schedule proactive refresh at fixed offset before expiry (5 min), cap at 54 min max
    const refreshAt = Math.max(0, timeUntilExpiry - MeshcoreMqttAdapter.TOKEN_GRACE_PERIOD_MS);
    const scheduleMs = Math.min(refreshAt, MeshcoreMqttAdapter.PROACTIVE_REFRESH_MS);
    if (scheduleMs <= 0) {
      console.debug(
        `${this.logPrefix} token already within grace period, skipping proactive refresh schedule`,
      );
      return;
    }
    console.debug(
      `${this.logPrefix} scheduling proactive token refresh`,
      `in ${Math.round(scheduleMs / 1000 / 60)}min (expires in ${Math.round(timeUntilExpiry / 1000 / 60)}min)`,
    );
    this.tokenRefreshTimer = setTimeout(() => {
      if (this.status !== 'connected' || !this.lastSettings) return;
      console.debug(`${this.logPrefix} proactive token refresh fired`);
      this.emit(MeshcoreMqttAdapter.EVENT_PROACTIVE_TOKEN_REFRESH, this.lastSettings.server);
    }, scheduleMs);
  }

  private clearConnectTimers(): void {
    if (this.connectAckTimer) {
      clearTimeout(this.connectAckTimer);
      this.connectAckTimer = null;
    }
    if (this.subscribeTimer) {
      clearTimeout(this.subscribeTimer);
      this.subscribeTimer = null;
    }
  }

  private clearWssPing(): void {
    if (this.wssPingTimer) {
      clearInterval(this.wssPingTimer);
      this.wssPingTimer = null;
    }
  }

  private clearConnectionWatchdog(): void {
    if (this.connectionWatchdogTimer) {
      clearInterval(this.connectionWatchdogTimer);
      this.connectionWatchdogTimer = null;
    }
  }

  private startConnectionWatchdog(): void {
    this.clearConnectionWatchdog();
    const keepaliveSec = this.lastSettings?.keepalive ?? 30;
    const timeoutMs = keepaliveSec * 1500; // 1.5× keepalive, mirrors broker's own threshold
    this.connectionWatchdogTimer = setInterval(() => {
      if (this.status !== 'connected' || !this.client || this.lastPacketReceivedAt === 0) return;
      if (Date.now() - this.lastPacketReceivedAt > timeoutMs) {
        console.warn(
          `mcL0232 ${this.logPrefix} connection watchdog: no packets received, forcing reconnect`,
        );
        this.client.end(true);
      }
    }, 15_000);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private setError(message: string, awaitingWakeToken = false): void {
    this.observerHandoffPending = awaitingWakeToken;
    this.status = 'error';
    this.linkStats.noteDisconnected();
    this.emit('status', 'error');
    this.emit('error', message);
  }

  private rejectOversizedMqttPacket(): void {
    const message = mqttPacketTooLargeMessage();
    console.error(`mcL0233 ${this.logPrefix}`, message);
    // Clear settings before ending the transport so neither close nor power-resume paths
    // reconnect automatically to a broker that violated the packet limit.
    this.disconnect();
    this.setError(message);
  }

  disconnect(): void {
    const stale = this.detachClient();
    if (stale) forceEndMqttClient(stale);
    this.finishDisconnect();
  }

  /** Whether the broker would announce this session as offline if it were simply cut. */
  hasWill(): boolean {
    return this.client?.options.will !== undefined;
  }

  /** Like {@link disconnect}, but messages already published still reach the broker. */
  async disconnectGracefully(): Promise<void> {
    const live = this.status === 'connected';
    const stale = this.detachClient();
    this.finishDisconnect();
    if (!stale) return;
    if (live) await endMqttClientGracefully(stale);
    else forceEndMqttClient(stale);
  }

  private detachClient(): mqtt.MqttClient | null {
    this.clearTokenRefreshTimer();
    this.clearConnectTimers();
    this.clearWssPing();
    this.clearConnectionWatchdog();
    this.clearReconnectTimer();
    this.connectAbortByWatchdog = false;
    this.pendingReconnect = false;
    if (this.pendingReconnectTimer) {
      clearTimeout(this.pendingReconnectTimer);
      this.pendingReconnectTimer = null;
    }
    this.retryCount = 0;
    this.rapidPostConnectDrops = 0;
    this.lastTransientError = null;
    this.lastConnected = null;
    this.publishOnly = false;
    this.observerHandoffPending = false;
    this.resolveWill = null;
    const stale = this.client;
    this.client = null;
    return stale;
  }

  private finishDisconnect(): void {
    this.lastSettings = null;
    this.setStatus('disconnected');
  }

  connect(
    settings: MQTTSettings,
    options?: {
      publishOnly?: boolean;
      observerHandoff?: boolean;
      will?: () => MeshcoreMqttWill | null;
    },
  ): void {
    const topicPrefix = settings.topicPrefix ?? '';
    if (topicPrefix.includes('+') || topicPrefix.includes('#')) {
      this.disconnect();
      this.setError(
        `MQTT topicPrefix must not contain wildcard characters '+' or '#': ${topicPrefix}`,
      );
      return;
    }
    // Reclaiming a slot with a late credential continues the current wake attempt.
    const priorRetries = options?.observerHandoff ? this.retryCount : 0;
    this.disconnect();
    this.publishOnly = options?.publishOnly === true;
    this.observerHandoffPending = options?.observerHandoff === true;
    this.resolveWill = options?.will ?? null;
    this.lastSettings = settings;
    this.linkStats.beginSession(mqttUsesTls(settings));
    this.retryCount = priorRetries;
    this._doConnect(settings);
  }

  private _doConnect(settings: MQTTSettings): void {
    // Clear any stale connectAckTimer from a previous _doConnect call so the old watchdog
    // cannot tear down the new client 30s later (Bug 3 fix).
    this.clearConnectTimers();
    if (this.client) {
      // Stale-client `close` handlers return early after replacement, so apply the same
      // stability rule here (e.g. proactive JWT reconnect via updateToken) and drop the
      // prior CONNACK timestamp so the successor cannot inherit it.
      if (this.lastConnected != null) {
        // A late token can replace a still-connecting wake socket. Keep the handoff in
        // that case, but a renewal of an accepted login is a normal reconnect.
        this.observerHandoffPending = false;
        const sessionDuration = Date.now() - this.lastConnected;
        if (sessionDuration >= this.stableSessionThresholdMs) {
          this.retryCount = 0;
          this.rapidPostConnectDrops = 0;
        }
      }
      this.lastConnected = null;
      // Detach before end: even a synchronous close belongs to the previous socket.
      // A graceful goodbye prevents the broker announcing the login renewal as offline.
      const stale = this.client;
      this.client = null;
      if (stale.options.will) void endMqttClientGracefully(stale);
      else forceEndMqttClient(stale);
    }
    const isV1Username = /^v1_[0-9a-f]{64}$/i.test(settings.username ?? '');
    const clientId = isV1Username
      ? settings.username
      : settings.clientId?.trim() || `meshcore-mqtt-${randomBytes(4).toString('hex')}`;
    const usesTls = mqttUsesTls(settings);
    const rejectUnauthorizedTls = usesTls ? !settings.tlsInsecure : false;
    const logUrl = buildMeshcoreUrlForLog(settings);

    // Match MQTTManager: WebSocket uses mqtt.connect({ protocol, host, port, path, … }) — not
    // mqtt.connect(urlString, opts), which can hang or mis-handle TLS in Node mqtt.js.
    // Use MQTT keepalive for both WebSocket and raw TCP; letsmesh brokers time out at 65s so we
    // default to 30s to stay well inside that window.
    // WebSocket-level pings (MESHCORE_MQTT_WSS_PING_MS) additionally keep LB/proxy paths alive.
    const keepaliveSec = settings.keepalive ?? 30;
    const wsEnabled = settings.useWebSocket === true;
    const wsPath = settings.wsPath ?? '/mqtt';
    const wsScheme = usesTls ? 'wss' : 'ws';
    const will = this.resolveWill?.() ?? null;
    let connectOpts: PacketLimitedMqttClientOptions = {
      maximumPacketSize: MQTT_MAX_PACKET_BYTES,
      clientId,
      username: settings.username || undefined,
      password: settings.password || undefined,
      clean: true,
      keepalive: keepaliveSec,
      reconnectPeriod: 0,
      connectTimeout: MESHCORE_MQTT_CONNECT_ACK_MS,
      protocolVersion: 4,
      ...(will ? { will: { ...will, qos: 0, retain: false } } : {}),
    };
    if (wsEnabled) {
      connectOpts = {
        ...connectOpts,
        protocol: wsScheme,
        host: settings.server.trim(),
        port: settings.port,
        path: wsPath,
        rejectUnauthorized: rejectUnauthorizedTls,
        // Prefer IPv4 when DNS returns AAAA first but the path is broken (reduces WSS hangs).
        wsOptions: { family: 4, maxPayload: MQTT_MAX_PACKET_BYTES },
      };
    } else {
      connectOpts = {
        ...connectOpts,
        host: settings.server.trim(),
        port: settings.port,
        protocol: usesTls ? 'mqtts' : 'mqtt',
        rejectUnauthorized: rejectUnauthorizedTls,
      };
    }

    console.debug(
      `${this.logPrefix} connect start`,
      sanitizeLogMessage(logUrl),
      'ws:',
      settings.useWebSocket,
      'usesTls:',
      usesTls,
      'wsPath:',
      wsPath,
      'keepaliveSec:',
      keepaliveSec,
      'tlsInsecure:',
      settings.tlsInsecure === true,
    );
    this.firstMessageLogged = false;
    this.pingReqLogged = false;
    this.pingRespLogged = false;
    this.setStatus('connecting');
    this.connectAbortByWatchdog = false;
    this.client = mqtt.connect(connectOpts);
    // Capture this session's client so listeners from an already-replaced (stale) client
    // — mqtt.js can still emit after end() — cannot touch lastPacketReceivedAt or consume
    // the new session's first-ping logs.
    const sessionClient = this.client;
    let loginRejected = false;
    attachMqttLinkStats(sessionClient, this.linkStats, () => this.client === sessionClient);
    sessionClient.on('error', (err: Error & { code?: unknown }) => {
      if (this.client !== sessionClient) return;
      if (isMqttPacketTooLargeError(err)) {
        this.rejectOversizedMqttPacket();
        return;
      }
      this.clearConnectTimers();
      const message = err instanceof Error ? err.message : String(err);
      const sanitized = sanitizeLogMessage(message);
      // Match Meshtastic mqtt-manager: keepalive/connack/network blips reconnect via
      // 'close' — do not treat them as fatal overnight-log errors.
      const isTransient = isTransientNetworkError(err);
      if (isTransient) {
        this.lastTransientError = sanitized;
        const isMsgTransient =
          err.message === 'Keepalive timeout' || err.message === 'connack timeout';
        const isInitialDrop =
          this.retryCount === 0 ||
          (this.lastConnected !== null &&
            Date.now() - this.lastConnected >= this.stableSessionThresholdMs);
        if (isMsgTransient) {
          if (isInitialDrop) {
            console.warn(
              `mcL1518 ${this.logPrefix} Connection timeout (will reconnect):`,
              sanitized,
            );
          } else {
            console.debug(
              `${this.logPrefix} Connection timeout (will reconnect, retry ${this.retryCount}):`,
              sanitized,
            );
          }
        } else if (isInitialDrop) {
          console.warn(`mcL1519 ${this.logPrefix} Network error (will reconnect):`, sanitized);
        } else {
          console.debug(
            `${this.logPrefix} Network error (will reconnect, retry ${this.retryCount}):`,
            sanitized,
          );
        }
        // Match Meshtastic mqtt-manager: transient blips reconnect via 'close' — do not
        // forward to the renderer (sticky ConnectionPanel mqttError banner).
        if (this.status === 'connecting') {
          this.setStatus('disconnected');
        }
        return;
      }
      // mqtt.js reports MQTT 3.1.1 CONNACK failures as numeric codes. Code 3 means
      // server unavailable. Socket and DNS errors also keep their normal retry budget.
      if (err.code === 1 || err.code === 2 || err.code === 4 || err.code === 5) {
        loginRejected = true;
      }
      console.error(`mcL0234 ${this.logPrefix} client error`, sanitized);
      this.emit('error', message);
      // Unblock the UI immediately — 'close' may arrive many seconds later.
      if (this.status === 'connecting') {
        this.setStatus('disconnected');
      }
    });
    this.connectAckTimer = setTimeout(() => {
      this.connectAckTimer = null;
      if (this.client !== sessionClient) return;
      if (this.status !== 'connecting' || !this.client) return;
      this.connectAbortByWatchdog = true;
      const msg = `MeshCore MQTT: timed out before MQTT session (no CONNACK within ${MESHCORE_MQTT_CONNECT_ACK_MS / 1000}s). Check host, port, WebSocket path /mqtt, TLS, and network (firewall, VPN, DNS).`;
      console.error(`mcL0235 ${this.logPrefix}`, sanitizeLogMessage(msg));
      this.emit('error', msg);
      // Leave this.client set so the session close handler still matches and
      // schedules its bounded retry. Nulling first makes close return early,
      // leaks the ping/watchdog timers, and sticks MQTT until a manual connect.
      this.setStatus('disconnected');
      forceEndMqttClient(sessionClient);
    }, MESHCORE_MQTT_CONNECT_ACK_MS);
    sessionClient.on('connect', () => {
      if (this.client !== sessionClient) return;
      if (this.connectAckTimer) {
        clearTimeout(this.connectAckTimer);
        this.connectAckTimer = null;
      }
      // retryCount is NOT reset here — it resets only after a stable session (>= 30s) in the
      // close handler. Resetting on CONNACK alone caused perpetual "attempt 1/N" loops because
      // some brokers (LetsMesh) send CONNACK(0) then validate JWT asynchronously and close
      // immediately, causing retryCount to reset on every cycle.
      console.debug(
        `${this.logPrefix} CONNACK received`,
        new Date().toISOString(),
        `retryCount=${this.retryCount}`,
      );
      this.clientIdStr = this.client?.options?.clientId ?? '';
      this.lastConnected = Date.now();
      this.observerHandoffPending = false;
      this.lastPacketReceivedAt = Date.now();
      this.lastTransientError = null;
      this.setStatus('connected');
      this.startConnectionWatchdog();
      this.emit('clientId', this.clientIdStr);
      // LetsMesh/Colorado brokers (v1_ username) are publish-only — skip subscribe.
      if (!isV1Username && !this.publishOnly) {
        // Add small delay before resubscribing to allow broker to stabilize
        this.subscribeTimer = setTimeout(() => {
          this.subscribeTimer = null;
          if (this.client !== sessionClient || this.status !== 'connected' || this.publishOnly) {
            return;
          }
          const base = normalizePrefix(settings.topicPrefix || 'msh');
          const subTopic = `${base}/#`;
          sessionClient.subscribe(subTopic, (err: Error | null) => {
            if (err) {
              if (this.connectAbortByWatchdog) {
                this.connectAbortByWatchdog = false;
                return;
              }
              // Cascade after transport teardown (e.g. keepalive) — user already got `error`.
              if (/^connection closed$/i.test(err.message.trim())) {
                console.debug(
                  `${this.logPrefix} subscribe skipped (connection closed)`,
                  sanitizeLogMessage(subTopic),
                );
                return;
              }
              const detail = `Subscribe to ${subTopic} failed: ${err.message}`;
              console.warn(
                `mcL0236 ${this.logPrefix} subscribe warning`,
                sanitizeLogMessage(detail),
              );
              this.emit('subscribeWarning', detail);
              return;
            }
            console.debug(`${this.logPrefix} subscribe callback OK`, sanitizeLogMessage(subTopic));
          });
        }, 500);
      }
      // WebSocket-level pings keep LB/proxy paths alive independent of MQTT keepalive
      if (settings.useWebSocket) {
        // Ping every 10s so intermediary idle timers stay reset
        this.clearWssPing();
        this.wssPingTimer = setInterval(() => {
          const s = this.client?.stream as { ping?: () => void } | undefined;
          try {
            s?.ping?.();
          } catch (e: unknown) {
            console.debug(
              '[main/meshcore-mqtt-adapter] catch:',
              sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
            );
          }
        }, MESHCORE_MQTT_WSS_PING_MS);
      }
      // Schedule proactive token refresh
      this.scheduleTokenRefresh();
    });
    sessionClient.on('packetsend', (packet) => {
      if (this.client !== sessionClient) return;
      if (packet.cmd === 'pingreq' && !this.pingReqLogged) {
        this.pingReqLogged = true;
        console.debug(
          `${this.logPrefix} PINGREQ sent (first this session)`,
          new Date().toISOString(),
        );
      }
    });
    sessionClient.on('packetreceive', (packet) => {
      if (this.client !== sessionClient) return;
      this.lastPacketReceivedAt = Date.now();
      if (packet.cmd === 'pingresp' && !this.pingRespLogged) {
        this.pingRespLogged = true;
        console.debug(
          `${this.logPrefix} PINGRESP received (first this session)`,
          new Date().toISOString(),
        );
      }
    });
    sessionClient.on('message', (topic, payload) => {
      if (this.client !== sessionClient) return;
      // Analyzer feeds are publish-only: never surface inbound chat from a duplicate broker.
      if (this.publishOnly) return;
      if (mqttPayloadByteLength(payload) > MQTT_MAX_PACKET_BYTES) {
        this.rejectOversizedMqttPacket();
        return;
      }
      if (!this.firstMessageLogged) {
        this.firstMessageLogged = true;
        console.debug(
          `${this.logPrefix} first message received on topic`,
          sanitizeLogMessage(topic),
        );
      }
      const buf = payload instanceof Buffer ? payload : Buffer.from(payload);
      let text: string;
      try {
        text = buf.toString('utf8');
      } catch (e: unknown) {
        console.debug(
          '[main/meshcore-mqtt-adapter] catch:',
          sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
        );

        return;
      }
      const env = tryParseMeshcoreMqttChatEnvelope(text.trim());
      if (!env) {
        console.debug(`${this.logPrefix} MQTT message not a chat envelope, skipping`);
        return;
      }
      this.emit('chatMessage', { topic, ...env });
    });
    sessionClient.on('close', () => {
      // A stale client's close must not clear the successor's timers or schedule a
      // reconnect over it: connect() reassigns lastSettings right after disconnect(),
      // so the skipReconnect guard below would not catch it.
      if (this.client !== sessionClient) return;
      this.clearWssPing();
      this.clearConnectionWatchdog();
      this.clearConnectTimers();
      this.clearReconnectTimer();
      const now = Date.now();
      this.disconnectCount++;
      // Consume this session's CONNACK timestamp: a reconnect that closes before its own
      // CONNACK must measure 0s, not the age of a previous session (else it looks stable).
      const connectedAt = this.lastConnected;
      this.lastConnected = null;
      const sessionDuration = connectedAt ? now - connectedAt : 0;
      const connAckNote = connectedAt ? '' : ', no CONNACK';
      console.debug(
        `${this.logPrefix} connection closed after`,
        Math.round(sessionDuration / 1000),
        's (disconnect #',
        this.disconnectCount,
        connAckNote + ')',
        new Date().toISOString(),
      );
      // Intentional disconnect() clears lastSettings; do not treat transient `disconnected`
      // from the error handler (connack/keepalive during `connecting`) as user-initiated.
      const skipReconnect = this.status === 'error' || !this.lastSettings;
      if (this.status === 'connected' || this.status === 'connecting') {
        this.setStatus('disconnected');
      }
      if (skipReconnect) return;

      // Bug 1b fix: reset retry budget only when the session was genuinely stable (>= 30s).
      // Resetting on CONNACK alone allowed brokers that send CONNACK then immediately drop
      // (e.g. async JWT validation) to trap the adapter in a perpetual "attempt 1/N" loop.
      const isStableSession = sessionDuration >= this.stableSessionThresholdMs;
      if (isStableSession) {
        this.retryCount = 0;
      }

      // Detect brokers that accept CONNACK(0) then immediately kick on first publish (e.g.
      // unsupported Area IATA or ACL denial) instead of staying silently in hours-long backoff.
      const isRapidPostConnectDrop =
        connectedAt !== null && sessionDuration < MESHCORE_MQTT_RAPID_DROP_MS;
      if (isRapidPostConnectDrop) {
        this.rapidPostConnectDrops += 1;
      } else {
        this.rapidPostConnectDrops = 0;
      }
      if (this.rapidPostConnectDrops >= MESHCORE_MQTT_RAPID_DROP_ERROR_THRESHOLD) {
        console.warn(
          `mcL1668 ${this.logPrefix} Broker closed the connection right after connecting (${this.rapidPostConnectDrops}x) — stopping retries`,
        );
        this.setError(
          'Broker closed the connection right after connecting (repeatedly). Check Area IATA, topic prefix, or broker access.',
        );
        return;
      }

      const maxRetries = this.retryLimit;

      if (this.retryCount >= maxRetries) {
        const detail = `Connection lost after ${maxRetries} reconnect attempt${maxRetries === 1 ? '' : 's'}`;
        const causeSuffix = this.lastTransientError
          ? ` (last error: ${this.lastTransientError})`
          : '';
        console.warn(`mcL1670 ${this.logPrefix} ${detail}${causeSuffix}`);
        this.setError(detail);
        return;
      }

      // Only an explicit refusal can release the slot early. Once acknowledged,
      // a wake login follows the same rapid-drop threshold as any other session.
      if (this.observerHandoffPending && loginRejected && this.resolveWill?.()) {
        this.clearTokenRefreshTimer();
        this.setError('MQTT session failed to resume. Observer will reconnect separately.', true);
        return;
      }
      this.retryCount++;

      const isJwtBroker = !!this.lastSettings?.tokenExpiresAt;
      console.debug(
        `${this.logPrefix} close: session=${Math.round(sessionDuration / 1000)}s stable=${isStableSession} attempt=${this.retryCount}/${maxRetries} jwtBroker=${isJwtBroker}`,
      );

      if (isJwtBroker) {
        const delay = this.powerWakeReconnect
          ? 500
          : computeMqttReconnectDelayMs({
              protocol: 'meshcore',
              attempt: this.retryCount,
            });
        this.powerWakeReconnect = false;
        if (this.retryCount === 1) {
          console.warn(
            `mcL0237 ${this.logPrefix} JWT broker: waiting ${delay}ms before token refresh (attempt ${this.retryCount}/${maxRetries})`,
          );
        } else {
          console.debug(
            `${this.logPrefix} JWT broker: waiting ${delay}ms before token refresh (attempt ${this.retryCount}/${maxRetries})`,
          );
        }
        this.reconnectTimer = setTimeout(() => {
          this.reconnectTimer = null;
          if (!this.lastSettings) return;
          console.debug(`${this.logPrefix} JWT broker: requesting fresh token before reconnect`);
          this.pendingReconnect = true;
          this.emit(MeshcoreMqttAdapter.EVENT_TOKEN_REFRESH_NEEDED, this.lastSettings.server ?? '');
          this.pendingReconnectTimer = setTimeout(() => {
            if (this.pendingReconnect && this.lastSettings) {
              console.warn(
                `mcL0238 ${this.logPrefix} Token refresh timed out, reconnecting with existing token`,
              );
              this.pendingReconnect = false;
              this.pendingReconnectTimer = null;
              this._doConnect(this.lastSettings);
            }
          }, MeshcoreMqttAdapter.PENDING_RECONNECT_TIMEOUT_MS);
        }, delay);
        return;
      }

      const delay = computeMqttReconnectDelayMs({
        protocol: 'meshcore',
        attempt: this.retryCount,
        meshcoreNonJwtFirstReconnectImmediate: this.retryCount === 1,
      });
      if (this.retryCount === 1) {
        console.warn(
          `mcL0239 ${this.logPrefix} Reconnecting in ${delay}ms (attempt ${this.retryCount}/${maxRetries})`,
        );
      } else {
        console.debug(
          `${this.logPrefix} Reconnecting in ${delay}ms (attempt ${this.retryCount}/${maxRetries})`,
        );
      }
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = null;
        if (this.lastSettings) {
          this._doConnect(this.lastSettings);
        }
      }, delay);
    });
    sessionClient.on('offline', () => {
      if (this.client !== sessionClient) return;
      console.warn(`mcL0240 ${this.logPrefix} client offline`);
      if (this.status === 'connected' || this.status === 'connecting') {
        this.setStatus('disconnected');
      }
    });
  }

  private setStatus(s: MQTTStatus): void {
    this.status = s;
    if (s !== 'connected') this.linkStats.noteDisconnected();
    this.emit('status', s);
  }

  getLinkStats(): MqttLinkStatsSnapshot {
    return this.linkStats.snapshot();
  }

  publishChat(envelope: MeshcoreMqttChatEnvelopeV1): void {
    if (!this.client || this.status !== 'connected' || !this.lastSettings) {
      throw new Error('MeshCore MQTT not connected');
    }
    const base = normalizePrefix(this.lastSettings.topicPrefix || 'msh');
    const v1Pattern = /^v1_([0-9a-f]{64})$/i;
    const pubKey = v1Pattern.exec(this.lastSettings.username ?? '')?.[1]?.toUpperCase();
    const topic = pubKey ? `${base}/${pubKey}/chat` : `${base}/meshcore/chat`;
    const payload = JSON.stringify(pubKey ? { origin_id: pubKey, ...envelope } : envelope);
    this.client.publish(topic, payload, { qos: 0 });
  }

  /**
   * Publish an already-serialized analyzer message (heard packet or observer status). The pool
   * builds the JSON once and fans it out.
   */
  publishAnalyzer(topic: string, payloadJson: string): void {
    if (!this.client || this.status !== 'connected') {
      throw new Error('MeshCore MQTT not connected');
    }
    this.client.publish(topic, payloadJson, { qos: 0 });
  }

  /** True when this session forwards RX packet summaries (analyzer feed enabled). */
  isPacketLoggerEnabled(): boolean {
    return this.lastSettings?.meshcorePacketLoggerEnabled === true;
  }

  /** Topic this connection would publish analyzer packets to (diagnostics / duplicate checks). */
  getPacketLogTopic(): string | null {
    return this.lastSettings ? meshcorePacketTopicTail(this.lastSettings) : null;
  }

  /** Pause watchdog while macOS is suspended (timers freeze and cause false positives). */
  handlePowerSuspend(): void {
    this.clearConnectionWatchdog();
    this.clearReconnectTimer();
    if (this.pendingReconnectTimer) {
      clearTimeout(this.pendingReconnectTimer);
      this.pendingReconnectTimer = null;
    }
  }

  /** Reset watchdog baseline and reconnect after wake when settings remain active. */
  handlePowerResume({ observerHandoff = false }: { observerHandoff?: boolean } = {}): void {
    this.lastPacketReceivedAt = Date.now();
    this.clearConnectionWatchdog();
    this.clearTokenRefreshTimer();
    if (!this.lastSettings) return;
    console.debug(`${this.logPrefix} power resume — scheduling reconnect`);
    this.retryCount = 0;
    this.rapidPostConnectDrops = 0;
    this.lastTransientError = null;
    this.lastConnected = null;
    this.powerWakeReconnect = true;
    this.observerHandoffPending = observerHandoff;
    this.clearReconnectTimer();
    if (this.pendingReconnectTimer) {
      clearTimeout(this.pendingReconnectTimer);
      this.pendingReconnectTimer = null;
    }
    this.pendingReconnect = false;
    if (this.client) {
      const stale = this.client;
      this.client = null;
      forceEndMqttClient(stale);
    }
    if (this.status === 'error') {
      this.status = 'disconnected';
    }
    if (this.status === 'connected' || this.status === 'connecting') {
      this.setStatus('disconnected');
    }
    const settings = this.lastSettings;
    if (settings.tokenExpiresAt) {
      this.pendingReconnect = true;
      this.emit(MeshcoreMqttAdapter.EVENT_TOKEN_REFRESH_NEEDED, settings.server ?? '');
      this.pendingReconnectTimer = setTimeout(() => {
        if (this.pendingReconnect && this.lastSettings) {
          console.warn(
            `mcL0241 ${this.logPrefix} power resume token refresh timed out — reconnecting`,
          );
          this.pendingReconnect = false;
          this.pendingReconnectTimer = null;
          this._doConnect(this.lastSettings);
        }
      }, 5_000);
    } else {
      this._doConnect(settings);
    }
  }
}
