import { EventEmitter } from 'events';

import type { MQTTSettings, MQTTStatus } from '../renderer/lib/types';
import { COLORADO_MESH_HOST, deviceSigningWsPathForHost } from '../shared/meshcoreMqttBrokers';
import {
  MAX_MESHCORE_MQTT_CONNECTIONS,
  MAX_MESHCORE_MQTT_ENABLED_PUBLISH_FEEDS,
  MESHCORE_MQTT_CHAT_CONNECTION_ID,
  type MeshcoreMqttConnectionRole,
  type MeshcoreMqttTokenRefreshEvent,
} from '../shared/meshcoreMqttConnections';
import type { MeshcoreMqttChatEnvelopeV1 } from '../shared/meshcoreMqttEnvelope';
import {
  isColoradoMeshObserverAreaAllowed,
  isMeshcoreObserverConnectionId,
  MESHCORE_OBSERVER_STALE_MS,
  MESHCORE_OBSERVER_STATUS_INTERVAL_MS,
  type MeshcoreObserverConfig,
  type MeshcoreObserverState,
} from '../shared/meshcoreObserver';
import { aggregateMqttLinkStats, type MqttLinkStatsSnapshot } from '../shared/mqttLinkStats';
import { mqttUsesTls } from '../shared/mqttTls';
import { sanitizeLogMessage } from './log-service';
import {
  buildMeshcorePacketLogPayload,
  MeshcoreMqttAdapter as MeshcoreMqttAdapterClass,
  meshcoreMqttPubKey,
  type MeshcoreMqttWill,
  type MeshcorePacketLogArgs,
  meshcorePacketTopicTail,
} from './meshcore-mqtt-adapter';
import {
  buildMeshcoreObserverStatus,
  parseMeshcoreObserverConfig,
} from './meshcore-observer-status';

export type MeshcoreMqttRole = MeshcoreMqttConnectionRole;

export { MAX_MESHCORE_MQTT_CONNECTIONS, MESHCORE_MQTT_CHAT_CONNECTION_ID };
/** Re-export so MeshCom can construct an adapter from the sibling pool chunk (out of index.js budget). */
export { MeshcoreMqttAdapterClass as MeshcoreMqttAdapter };

interface PoolEntry {
  adapter: MeshcoreMqttAdapterClass;
  role: MeshcoreMqttRole;
  publishOnly: boolean;
  /** A refused JWT backs off without accepting replies until we issue the next request. */
  refreshRequestId?: number | 'scheduled';
  waitingForSlot?: boolean;
}

export interface MeshcoreMqttStatusEvent {
  status: MQTTStatus;
  connectionId: string;
  role: MeshcoreMqttRole;
}

export interface MeshcoreMqttTextEvent {
  connectionId: string;
  role: MeshcoreMqttRole;
}

export interface MeshcoreMqttErrorEvent extends MeshcoreMqttTextEvent {
  error: string;
}

export interface MeshcoreMqttWarningEvent extends MeshcoreMqttTextEvent {
  warning: string;
}

export interface MeshcoreMqttClientIdEvent extends MeshcoreMqttTextEvent {
  clientId: string;
}

export type { MeshcoreMqttTokenRefreshEvent };

function brokerLogin(settings: MQTTSettings, involvesObserver: boolean): string {
  // Ordinary custom brokers can distinguish usernames by case, even v1-shaped ones.
  const key = involvesObserver && meshcoreMqttPubKey(settings);
  return key ? `v1_${key}` : (settings.username ?? '');
}

function sameBroker(a: MQTTSettings | null, b: MQTTSettings, involvesObserver: boolean): boolean {
  if (!a) return false;
  return (
    a.server.trim().toLowerCase() === b.server.trim().toLowerCase() &&
    a.port === b.port &&
    brokerLogin(a, involvesObserver) === brokerLogin(b, involvesObserver) &&
    mqttUsesTls(a) === mqttUsesTls(b) &&
    (a.useWebSocket === true) === (b.useWebSocket === true) &&
    (a.wsPath ?? '/mqtt') === (b.wsPath ?? '/mqtt')
  );
}

/** Same broker endpoint, regardless of topic/username. Duplicate feeds here waste a socket. */
function sameEndpoint(a: MQTTSettings | null, b: MQTTSettings): boolean {
  if (!a) return false;
  return a.server.trim().toLowerCase() === b.server.trim().toLowerCase() && a.port === b.port;
}

/**
 * True when a session can speak for the observed radio at one of the chosen analyzers. Whoever
 * opened it does not matter: chat, a feed, or the observer itself.
 */
function matchesObserver(settings: MQTTSettings | null, config: MeshcoreObserverConfig): boolean {
  if (!settings || meshcoreMqttPubKey(settings) !== config.publicKey) return false;
  const host = settings.server.trim().toLowerCase();
  const path = deviceSigningWsPathForHost(host);
  return (
    config.servers.includes(host) &&
    path !== null &&
    settings.port === 443 &&
    settings.useWebSocket === true &&
    mqttUsesTls(settings) &&
    !settings.tlsInsecure &&
    (settings.wsPath ?? '/mqtt') === path
  );
}

function servesObserver(entry: PoolEntry, config: MeshcoreObserverConfig): boolean {
  return matchesObserver(entry.adapter.getSettings(), config);
}

/**
 * Worth telling at once: new radio details, and the first counters, which arrive a moment after the
 * radio connects. Later counters wait for the next heartbeat.
 */
function observerDetailsChanged(
  a: MeshcoreObserverConfig | null,
  b: MeshcoreObserverConfig,
): boolean {
  return (
    a?.origin !== b.origin ||
    a.topicPrefix !== b.topicPrefix ||
    a.model !== b.model ||
    a.firmwareVersion !== b.firmwareVersion ||
    a.radio !== b.radio ||
    (a.stats === undefined && b.stats !== undefined)
  );
}

/**
 * Best status first, for an analyzer more than one session could serve. A live session waiting in
 * reconnect backoff (`disconnected`) beats a terminal `error` peer so the peer cannot mask an
 * observer-owned retry timer as an error and trigger a 30-minute reset.
 */
const STATUS_ORDER: MQTTStatus[] = ['connected', 'connecting', 'disconnected', 'error'];

interface ObserverRun {
  config: MeshcoreObserverConfig;
  receivedAt: number;
  packetsShared: number;
  lastPacketAt: number | null;
  lastStatusAt: number | null;
}

/**
 * Owns every MeshCore MQTT session: one bidirectional chat connection plus N publish-only
 * packet-analyzer feeds. Each adapter is single-session, so multi-broker support is a map of
 * independent adapters — chat routing and packet fan-out live here.
 *
 * Also runs the observer (off by default): it uploads heard packets and the radio's status to the
 * analyzers in its config, through whichever session holds each broker.
 */
export class MeshcoreMqttPool extends EventEmitter {
  private readonly entries = new Map<string, PoolEntry>();
  private nextRefreshId = 0;
  /** Called when two enabled feeds would publish identical data to the same broker/topic. */
  private onDuplicateFeedWarning?: (message: string) => void;
  private observer: ObserverRun | null = null;
  private observerTimer: ReturnType<typeof setInterval> | null = null;
  private clientVersion = 'mesh-client';
  /** Sessions still delivering a last message; quit waits for them. */
  private readonly ending = new Set<Promise<void>>();

  setDuplicateFeedWarningHandler(handler: (message: string) => void): void {
    this.onDuplicateFeedWarning = handler;
  }

  getConnectionIds(): string[] {
    return [...this.entries.keys()];
  }

  getRole(connectionId: string): MeshcoreMqttRole | null {
    return this.entries.get(connectionId)?.role ?? null;
  }

  /** Sessions that still hold a socket or retry budget; terminal `error` entries do not. */
  private activeSessionCount(excludeId?: string): number {
    let count = 0;
    for (const [id, entry] of this.entries) {
      if (id === excludeId) continue;
      if (entry.adapter.getStatus() !== 'error') count += 1;
    }
    return count;
  }

  private activeFeedCount(excludeId?: string): number {
    let count = 0;
    for (const [id, entry] of this.entries) {
      if (id === excludeId) continue;
      if (entry.role === 'feed' && entry.adapter.getStatus() !== 'error') count += 1;
    }
    return count;
  }

  private hasRoom(id: string, role: MeshcoreMqttRole): boolean {
    return (
      this.activeSessionCount(id) < MAX_MESHCORE_MQTT_CONNECTIONS &&
      (role !== 'feed' || this.activeFeedCount(id) < MAX_MESHCORE_MQTT_ENABLED_PUBLISH_FEEDS)
    );
  }

  connect(
    connectionId: string,
    settings: MQTTSettings,
    options: { role: MeshcoreMqttRole; publishOnly?: boolean; observerHandoff?: boolean },
  ): void {
    if (isMeshcoreObserverConnectionId(connectionId)) {
      if (!this.observerNeedsSession(settings)) return;
    } else {
      this.yieldObserverSession(settings);
    }
    const existing = this.entries.get(connectionId);
    // Replacing a live session or reconnecting a terminal-error entry both consume a slot.
    const addsActiveSession = !existing || existing.adapter.getStatus() === 'error';
    if (
      options.observerHandoff &&
      existing &&
      addsActiveSession &&
      !this.hasRoom(connectionId, options.role)
    ) {
      existing.waitingForSlot = true;
      return;
    }
    if (
      addsActiveSession &&
      this.activeSessionCount(connectionId) >= MAX_MESHCORE_MQTT_CONNECTIONS
    ) {
      throw new Error(
        `MeshCore MQTT connection limit reached (${MAX_MESHCORE_MQTT_CONNECTIONS}). Disconnect another broker first.`,
      );
    }
    if (
      options.role === 'feed' &&
      addsActiveSession &&
      this.activeFeedCount(connectionId) >= MAX_MESHCORE_MQTT_ENABLED_PUBLISH_FEEDS
    ) {
      throw new Error(
        `MeshCore MQTT feed limit reached (${MAX_MESHCORE_MQTT_ENABLED_PUBLISH_FEEDS} analyzer feeds). Disconnect another feed first.`,
      );
    }
    for (const [id, entry] of this.entries) {
      if (id === connectionId) continue;
      // A terminal peer owns no login. A live connection with certificate checks disabled
      // still owns its client ID, even though Observer must never share that connection.
      const involvesObserver =
        isMeshcoreObserverConnectionId(connectionId) || isMeshcoreObserverConnectionId(id);
      if (involvesObserver && entry.adapter.getStatus() === 'error') continue;
      const other = entry.adapter.getSettings();
      if (sameBroker(other, settings, involvesObserver)) {
        throw new Error(
          `MeshCore MQTT: ${settings.server.trim()}:${settings.port} with this username is already connected.`,
        );
      }
      if (!involvesObserver && sameEndpoint(other, settings)) {
        this.onDuplicateFeedWarning?.(
          `MeshCore MQTT: another connection already targets ${settings.server.trim()}:${settings.port}; packets may be published twice.`,
        );
      }
    }

    const publishOnly = options.publishOnly === true;
    if (existing && (existing.publishOnly !== publishOnly || existing.role !== options.role)) {
      // Role changes switch subscribe behaviour, so the adapter must be recreated.
      existing.adapter.disconnect();
      existing.adapter.removeAllListeners();
      this.entries.delete(connectionId);
    }

    let entry = this.entries.get(connectionId);
    if (!entry) {
      const adapter = new MeshcoreMqttAdapterClass('meshcore', {
        connectionId,
        role: options.role,
      });
      this.attachForwarders(connectionId, adapter, options.role);
      entry = { adapter, role: options.role, publishOnly };
      this.entries.set(connectionId, entry);
    }
    entry.role = options.role;
    entry.publishOnly = publishOnly;
    delete entry.refreshRequestId;
    delete entry.waitingForSlot;
    entry.adapter.connect(settings, {
      publishOnly,
      observerHandoff: options.observerHandoff,
      will: () => this.observerWill(connectionId),
    });
  }

  private attachForwarders(
    connectionId: string,
    adapter: MeshcoreMqttAdapterClass,
    role: MeshcoreMqttRole,
  ): void {
    const base: MeshcoreMqttTextEvent = { connectionId, role };
    adapter.on('status', (status: MQTTStatus) => {
      if (status === 'error') {
        const entry = this.entries.get(connectionId);
        if (entry?.adapter === adapter) {
          if (adapter.isObserverHandoffPending()) this.watchWakeRequest(connectionId, entry);
          else delete entry.refreshRequestId;
        }
      }
      this.emit('status', { ...base, status } satisfies MeshcoreMqttStatusEvent);
      if (status === 'connected') this.announceObserver(connectionId);
      if (status === 'error' || status === 'disconnected') {
        // A disconnect emits its status just before the entry is removed.
        queueMicrotask(() => {
          this.resumeWaitingLogins();
        });
      }
    });
    adapter.on('error', (error: string) => {
      this.emit('error', { ...base, error } satisfies MeshcoreMqttErrorEvent);
    });
    adapter.on('subscribeWarning', (warning: string) => {
      this.emit('warning', { ...base, warning } satisfies MeshcoreMqttWarningEvent);
    });
    adapter.on('clientId', (clientId: string) => {
      this.emit('clientId', { ...base, clientId } satisfies MeshcoreMqttClientIdEvent);
    });
    adapter.on('chatMessage', (message: unknown) => {
      // Publish-only feeds never emit chat; the chat adapter is the single ingest source.
      this.emit('chatMessage', message);
    });
    adapter.on(MeshcoreMqttAdapterClass.EVENT_PROACTIVE_TOKEN_REFRESH, (serverHost: string) => {
      this.requestRefresh(connectionId, adapter, 'proactiveTokenRefresh', serverHost);
    });
    adapter.on(MeshcoreMqttAdapterClass.EVENT_TOKEN_REFRESH_NEEDED, (serverHost: string) => {
      this.requestRefresh(connectionId, adapter, 'tokenRefreshNeeded', serverHost);
    });
  }

  private requestRefresh(
    connectionId: string,
    adapter: MeshcoreMqttAdapterClass,
    event: 'proactiveTokenRefresh' | 'tokenRefreshNeeded',
    serverHost: string,
  ): void {
    const entry = this.entries.get(connectionId);
    const settings = adapter.getSettings();
    if (entry?.adapter !== adapter || !settings) return;
    const publicKey = meshcoreMqttPubKey(settings);
    entry.refreshRequestId = ++this.nextRefreshId;
    if (adapter.getStatus() === 'error') this.watchWakeRequest(connectionId, entry);
    this.emit(event, {
      connectionId,
      serverHost,
      requestId: entry.refreshRequestId,
      ...(publicKey ? { publicKey } : {}),
    } satisfies MeshcoreMqttTokenRefreshEvent);
  }

  private watchWakeRequest(id: string, entry: PoolEntry): void {
    // A cached rejection can still have a refresh in flight. A fresh rejection
    // consumed its request already, but the same bounded timer can request another.
    if (entry.refreshRequestId === undefined && entry.adapter.getSettings()?.tokenExpiresAt) {
      entry.refreshRequestId = 'scheduled';
    }
    const requestId = entry.refreshRequestId;
    if (requestId === undefined) return;
    entry.adapter.watchWakeToken(
      () => this.entries.get(id) === entry && entry.refreshRequestId === requestId,
    );
  }

  disconnect(connectionId?: string): void {
    if (connectionId) {
      const entry = this.entries.get(connectionId);
      if (!entry) return;
      this.closeEntry(connectionId, entry);
      return;
    }
    for (const [id, entry] of [...this.entries]) this.closeEntry(id, entry);
    this.stopObserver();
  }

  /** Close one session. One that spoke for the observer reports it offline first. */
  private closeEntry(connectionId: string, entry: PoolEntry): void {
    const config = this.observer?.config;
    // Emit the terminal disconnected status through the pool before dropping the forwarder.
    if (config && servesObserver(entry, config)) {
      this.publishObserverStatus('offline', config, entry);
      this.endGracefully(entry);
    } else if (entry.adapter.hasWill()) {
      this.endGracefully(entry);
    } else {
      entry.adapter.disconnect();
    }
    entry.adapter.removeAllListeners();
    this.entries.delete(connectionId);
  }

  private endGracefully(entry: PoolEntry): void {
    const ended = entry.adapter.disconnectGracefully();
    this.ending.add(ended);
    void ended.finally(() => this.ending.delete(ended));
  }

  /** Resolves once every last message has left (at most a second). */
  async settleGracefulEnds(): Promise<void> {
    await Promise.all(this.ending);
  }

  /** App name and version the analyzers show for this observer. */
  setClientVersion(clientVersion: string): void {
    this.clientVersion = clientVersion;
  }

  /**
   * Start, update, renew or (with `null`) stop the observer. Sessions that no longer speak for it
   * report offline under the config they ran with; the ones it opened itself are closed.
   */
  setObserver(value: unknown): void {
    const next = parseMeshcoreObserverConfig(value);
    const previous = this.observer?.config ?? null;
    // A session's last will names the area it was opened for, so a new area needs a new one.
    const moved = previous !== null && previous.topicPrefix !== next?.topicPrefix;
    for (const [id, entry] of [...this.entries]) {
      // Manual feeds can recover independently because publishPacketLog checks the
      // hearing radio's key. Chat has no per-message key, so cancel stale chat logins.
      if (next && entry.role === 'chat' && entry.adapter.isObserverHandoffPending()) {
        const settings = entry.adapter.getSettings();
        if (!settings || meshcoreMqttPubKey(settings) !== next.publicKey) {
          this.closeEntry(id, entry);
          continue;
        }
      }
      if (next && !moved && servesObserver(entry, next)) continue;
      if (previous && servesObserver(entry, previous)) {
        this.publishObserverStatus('offline', previous, entry);
      }
      if (!isMeshcoreObserverConnectionId(id)) continue;
      this.endGracefully(entry);
      entry.adapter.removeAllListeners();
      this.entries.delete(id);
    }
    if (!next) {
      this.stopObserver();
      return;
    }
    const sameRadio = previous?.publicKey === next.publicKey;
    this.observer = {
      packetsShared: 0,
      lastPacketAt: null,
      lastStatusAt: null,
      ...(sameRadio ? this.observer : {}),
      config: next,
      receivedAt: Date.now(),
    };
    this.observerTimer ??= setInterval(() => {
      this.beatObserver();
    }, MESHCORE_OBSERVER_STATUS_INTERVAL_MS);
    for (const [id, entry] of this.entries) {
      if (!servesObserver(entry, next)) continue;
      const alreadyKnown = previous !== null && servesObserver(entry, previous);
      // A shared connection survives renderer reload. Replay its status on adoption so the
      // new renderer's RF publish gate opens without waiting for a broker reconnect.
      if (!alreadyKnown && entry.adapter.getStatus() === 'connected') {
        this.emit('status', {
          connectionId: id,
          role: entry.role,
          status: 'connected',
        } satisfies MeshcoreMqttStatusEvent);
      }
      if (!alreadyKnown || observerDetailsChanged(previous, next)) this.announceObserver(id);
    }
  }

  private stopObserver(): void {
    this.observer = null;
    if (this.observerTimer) clearInterval(this.observerTimer);
    this.observerTimer = null;
  }

  private beatObserver(): void {
    if (!this.observer) return;
    if (Date.now() - this.observer.receivedAt > MESHCORE_OBSERVER_STALE_MS) {
      console.debug('[MeshCore MQTT] observer config not renewed; reporting offline');
      this.setObserver(null);
      return;
    }
    for (const id of this.entries.keys()) this.announceObserver(id);
  }

  private announceObserver(connectionId: string): void {
    const entry = this.entries.get(connectionId);
    const observer = this.observer;
    if (!entry || !observer || !servesObserver(entry, observer.config)) return;
    if (this.publishObserverStatus('online', observer.config, entry)) {
      observer.lastStatusAt = Date.now();
    }
  }

  private publishObserverStatus(
    status: 'online' | 'offline',
    config: MeshcoreObserverConfig,
    entry: PoolEntry,
  ): boolean {
    if (entry.adapter.getStatus() !== 'connected') return false;
    entry.adapter.publishAnalyzer(
      `${config.topicPrefix}/${config.publicKey}/status`,
      buildMeshcoreObserverStatus(status, config, this.clientVersion),
    );
    return true;
  }

  private observerWill(connectionId: string): MeshcoreMqttWill | null {
    const entry = this.entries.get(connectionId);
    const config = this.observer?.config;
    if (!entry || !config || !servesObserver(entry, config)) return null;
    return {
      topic: `${config.topicPrefix}/${config.publicKey}/status`,
      payload: buildMeshcoreObserverStatus('offline', config, this.clientVersion),
    };
  }

  /**
   * False when the observer is off, the login was prepared for another radio or analyzer, or a
   * session that is up or still retrying already serves this broker.
   */
  private observerNeedsSession(settings: MQTTSettings): boolean {
    const config = this.observer?.config;
    const host = settings.server.trim().toLowerCase();
    if (!config || !matchesObserver(settings, config)) {
      console.debug('[MeshCore MQTT] observer session no longer wanted; skipping connect');
      return false;
    }
    for (const entry of this.entries.values()) {
      if (entry.adapter.getStatus() === 'error' || !servesObserver(entry, config)) continue;
      if (entry.adapter.getSettings()?.server.trim().toLowerCase() === host) return false;
    }
    return true;
  }

  /** Hand the broker to chat or a feed. Return whether a live observer gave up its login. */
  private yieldObserverSession(settings: MQTTSettings): boolean {
    const config = this.observer?.config;
    if (!config || !matchesObserver(settings, config)) return false;
    let yielded = false;
    for (const [id, entry] of [...this.entries]) {
      if (!isMeshcoreObserverConnectionId(id)) continue;
      const own = entry.adapter.getSettings();
      if (own?.server.trim().toLowerCase() !== settings.server.trim().toLowerCase()) continue;
      if (!matchesObserver(own, config)) continue;
      yielded ||= entry.adapter.getStatus() !== 'error';
      this.endGracefully(entry);
      entry.adapter.removeAllListeners();
      this.entries.delete(id);
    }
    return yielded;
  }

  getObserverState(): MeshcoreObserverState {
    const observer = this.observer;
    const servers: Record<string, MQTTStatus> = {};
    const sharedServers: string[] = [];
    const retryingServers: string[] = [];
    for (const host of observer?.config.servers ?? []) {
      const servingEntries = [...this.entries.entries()].filter(
        ([id, entry]) =>
          observer &&
          servesObserver(entry, observer.config) &&
          // A failed manual feed or chat owns no session. Only the observer's own terminal
          // error should make it wait for Retry or the 30-minute timer.
          (entry.adapter.getStatus() !== 'error' || isMeshcoreObserverConnectionId(id)) &&
          entry.adapter.getSettings()?.server.trim().toLowerCase() === host,
      );
      const serving = servingEntries.map(([, entry]) => entry.adapter.getStatus());
      servers[host] = STATUS_ORDER.find((status) => serving.includes(status)) ?? 'disconnected';
      if (servingEntries.some(([id]) => !isMeshcoreObserverConnectionId(id))) {
        sharedServers.push(host);
      }
      if (
        servers[host] === 'disconnected' &&
        servingEntries.some(([, entry]) => entry.adapter.getStatus() === 'disconnected')
      ) {
        retryingServers.push(host);
      }
    }
    return {
      active: observer !== null,
      packetsShared: observer?.packetsShared ?? 0,
      lastPacketAt: observer?.lastPacketAt ?? null,
      lastStatusAt: observer?.lastStatusAt ?? null,
      servers,
      ...(sharedServers.length > 0 ? { sharedServers } : {}),
      ...(retryingServers.length > 0 ? { retryingServers } : {}),
    };
  }

  getStatus(connectionId: string): MQTTStatus {
    return this.entries.get(connectionId)?.adapter.getStatus() ?? 'disconnected';
  }

  /** Activity counters for one feed (the chat connection when omitted); null when unknown. */
  getLinkStats(connectionId?: string): MqttLinkStatsSnapshot | null {
    const id = connectionId ?? MESHCORE_MQTT_CHAT_CONNECTION_ID;
    return this.entries.get(id)?.adapter.getLinkStats() ?? null;
  }

  /** Sum of publish counters across every MeshCore MQTT session (chat + feeds). */
  getAggregatedLinkStats(): MqttLinkStatsSnapshot | null {
    return aggregateMqttLinkStats(
      [...this.entries.values()].map((entry) => entry.adapter.getLinkStats()),
    );
  }

  getStatuses(): Record<string, MQTTStatus> {
    const statuses: Record<string, MQTTStatus> = {};
    for (const [id, entry] of this.entries) statuses[id] = entry.adapter.getStatus();
    return statuses;
  }

  getChatStatus(): MQTTStatus {
    for (const entry of this.entries.values()) {
      if (entry.role === 'chat') return entry.adapter.getStatus();
    }
    return 'disconnected';
  }

  isAnyConnected(): boolean {
    for (const entry of this.entries.values()) {
      if (entry.adapter.getStatus() === 'connected') return true;
    }
    return false;
  }

  getClientId(connectionId?: string): string {
    if (connectionId) return this.entries.get(connectionId)?.adapter.getClientId() ?? '';
    const chat = this.findChatEntry();
    if (chat?.adapter.getStatus() === 'connected') return chat.adapter.getClientId();
    for (const entry of this.entries.values()) {
      if (entry.adapter.getStatus() === 'connected') return entry.adapter.getClientId();
    }
    return chat?.adapter.getClientId() ?? '';
  }

  getTokenInfo(connectionId: string): { token: string; expiresAt: number } | null {
    const entry = this.entries.get(connectionId);
    const server = entry?.adapter.getSettings()?.server;
    if (!entry || !server) return null;
    return entry.adapter.getTokenInfo(server);
  }

  updateToken(
    connectionId: string,
    token: string,
    expiresAt: number,
    expectedServer?: string,
    requestId?: number,
  ): void {
    const entry = this.entries.get(connectionId);
    if (!entry || entry.waitingForSlot || entry.refreshRequestId !== requestId) return;
    const settings = entry.adapter.getSettings();
    if (!settings || (expectedServer !== undefined && expectedServer !== settings.server)) return;
    if (expiresAt <= Date.now()) return;
    delete entry.refreshRequestId;
    entry.adapter.updateToken(token, expiresAt, expectedServer);
    if (
      requestId !== undefined &&
      entry.adapter.isObserverHandoffPending() &&
      entry.adapter.getStatus() === 'error'
    ) {
      this.resumeManualLogin(connectionId, entry);
    }
  }

  /** Keep a working v1 socket during wake recovery. A second CONNECT with its
   * client ID would evict Observer before we knew whether the login succeeded. */
  private adoptConnectedObserver(id: string, entry: PoolEntry, settings: MQTTSettings): boolean {
    const config = this.observer?.config;
    if (!config || !matchesObserver(settings, config)) return false;
    for (const [observerId, peer] of this.entries) {
      if (!isMeshcoreObserverConnectionId(observerId)) continue;
      const live = peer.adapter;
      const endpoint = live.getSettings();
      if (
        live.getStatus() !== 'connected' ||
        !endpoint ||
        !matchesObserver(endpoint, config) ||
        !sameBroker(endpoint, settings, true)
      )
        continue;

      live.adoptManualRole(entry.adapter);
      entry.adapter.removeAllListeners();
      entry.adapter.disconnect();
      this.entries.delete(observerId);
      live.removeAllListeners();
      entry.adapter = live;
      const role = entry.role;
      this.attachForwarders(id, live, role);
      // Keep the renderer's RF gate open throughout the change of owner.
      this.emit('status', {
        connectionId: id,
        role,
        status: 'connected',
      } satisfies MeshcoreMqttStatusEvent);
      this.emit('clientId', {
        connectionId: id,
        role,
        clientId: live.getClientId(),
      } satisfies MeshcoreMqttClientIdEvent);
      this.emit('status', {
        connectionId: observerId,
        role: peer.role,
        status: 'disconnected',
      } satisfies MeshcoreMqttStatusEvent);
      // Replies addressed to the retired ID are stale. Renew under the new ID.
      if (peer.refreshRequestId !== undefined) {
        this.requestRefresh(id, live, 'proactiveTokenRefresh', endpoint.server);
      }
      if (role === 'chat') {
        queueMicrotask(() => {
          this.resumeWaitingLogins();
        });
      }
      return true;
    }
    return false;
  }

  /** A waiting session owns no slot. Only claim one with a current credential. */
  private resumeManualLogin(id: string, entry: PoolEntry): void {
    const settings = entry.adapter.getSettings();
    if (!settings?.tokenExpiresAt || !settings.password) return;
    if (settings.tokenExpiresAt <= Date.now()) {
      this.requestRefresh(id, entry.adapter, 'tokenRefreshNeeded', settings.server);
      return;
    }
    if (this.adoptConnectedObserver(id, entry, settings)) return;
    this.connect(id, settings, {
      role: entry.role,
      publishOnly: entry.publishOnly,
      observerHandoff: true,
    });
  }

  /** Only the rejected handoff with a fresh response can wait for capacity. */
  private resumeWaitingLogins(): void {
    for (const [id, entry] of this.entries) {
      if (!entry.waitingForSlot || !this.hasRoom(id, entry.role)) continue;
      delete entry.waitingForSlot;
      try {
        this.resumeManualLogin(id, entry);
      } catch (error: unknown) {
        console.debug('[MeshCore MQTT] could not resume the waiting login');
        this.emit('error', {
          connectionId: id,
          role: entry.role,
          error: sanitizeLogMessage(error instanceof Error ? error.message : String(error)),
        } satisfies MeshcoreMqttErrorEvent);
      }
    }
  }

  publishChat(envelope: MeshcoreMqttChatEnvelopeV1): void {
    const chat = this.findChatEntry();
    if (!chat) throw new Error('MeshCore MQTT not connected');
    chat.adapter.publishChat(envelope);
  }

  /**
   * Fan one heard packet out to every connected analyzer feed and to the observer's analyzers.
   * Serialization is cached per v1_ pubkey because `origin_id` follows the connection's identity.
   * A login signed with another radio's key is skipped: after a radio swap it still speaks for the
   * old one until it signs in again.
   */
  publishPacketLog(args: MeshcorePacketLogArgs): void {
    const payloads = new Map<string, string | null>();
    const observer = this.observer;
    const heardBy = args.publicKey?.toUpperCase();
    let observed = false;
    for (const entry of this.entries.values()) {
      if (entry.adapter.getStatus() !== 'connected') continue;
      const forObserver = observer !== null && servesObserver(entry, observer.config);
      if (!forObserver && !entry.adapter.isPacketLoggerEnabled()) continue;
      const settings = entry.adapter.getSettings();
      if (!settings) continue;
      const pubKey = meshcoreMqttPubKey(settings) ?? '';
      if (pubKey && pubKey !== heardBy) continue;
      let payload = payloads.get(pubKey);
      if (payload === undefined) {
        payload = buildMeshcorePacketLogPayload(args, pubKey || undefined);
        payloads.set(pubKey, payload);
      }
      if (payload === null) return;
      // A feed the observer shares can be set to another area, and then both get the packet.
      const topics = new Set<string>();
      if (forObserver) topics.add(`${observer.config.topicPrefix}/${pubKey}/packets`);
      if (entry.adapter.isPacketLoggerEnabled()) topics.add(meshcorePacketTopicTail(settings));
      try {
        for (const topic of topics) entry.adapter.publishAnalyzer(topic, payload);
        observed ||= forObserver;
      } catch (e: unknown) {
        // One broken transport must not stop the remaining feeds from publishing.
        console.debug(
          '[MeshCore MQTT pool] packet log publish skipped:',
          sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
        );
      }
    }
    if (observer && observed) {
      observer.packetsShared += 1;
      observer.lastPacketAt = Date.now();
    }
  }

  handlePowerSuspend(): void {
    for (const entry of this.entries.values()) entry.adapter.handlePowerSuspend();
  }

  handlePowerResume(): void {
    // Restore manual sessions before their temporary observer replacements, independent of
    // insertion order. A handoff below removes the replacement from the pool.
    const ids = [...this.entries.keys()].sort(
      (a, b) =>
        Number(isMeshcoreObserverConnectionId(a)) - Number(isMeshcoreObserverConnectionId(b)),
    );
    for (const id of ids) {
      const entry = this.entries.get(id);
      if (!entry) continue;
      let observerHandoff = false;
      // A terminal-error entry did not count against the caps; only resume it when the active
      // sessions leave room, otherwise keep the error so the UI can offer a manual retry.
      if (entry.adapter.getStatus() === 'error') {
        // Keep an outstanding renewal or queued credential across repeated wakes.
        // A normal wake would replace the request and try the expired token after 5s.
        if (
          entry.waitingForSlot ||
          (entry.refreshRequestId && entry.adapter.isObserverHandoffPending())
        ) {
          continue;
        }
        const config = this.observer?.config;
        const settings = entry.adapter.getSettings();
        if (!settings) continue;
        // A refused Colorado area must not take the working Observer down with it.
        const incompatibleArea =
          settings.server.trim().toLowerCase() === COLORADO_MESH_HOST &&
          !isColoradoMeshObserverAreaAllowed(settings.topicPrefix);
        if (
          !isMeshcoreObserverConnectionId(id) &&
          !incompatibleArea &&
          (entry.role === 'chat' || entry.adapter.isPacketLoggerEnabled())
        ) {
          observerHandoff = this.yieldObserverSession(settings);
        }
        if (
          config &&
          [...this.entries].some(
            ([peerId, peer]) =>
              peer.adapter.getStatus() !== 'error' &&
              sameBroker(
                peer.adapter.getSettings(),
                settings,
                isMeshcoreObserverConnectionId(id) || isMeshcoreObserverConnectionId(peerId),
              ),
          )
        ) {
          continue;
        }
        if (!this.hasRoom(id, entry.role)) continue;
      }
      delete entry.refreshRequestId;
      entry.adapter.handlePowerResume({ observerHandoff });
    }
    this.resumeWaitingLogins();
  }

  private findChatEntry(): PoolEntry | undefined {
    for (const entry of this.entries.values()) {
      if (entry.role === 'chat') return entry;
    }
    return undefined;
  }
}
