// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { MQTTSettings } from '../renderer/lib/types';
import type { MeshcoreObserverConfig } from '../shared/meshcoreObserver';
import {
  MESHCORE_OBSERVER_STALE_MS,
  MESHCORE_OBSERVER_STATUS_INTERVAL_MS,
  meshcoreObserverConnectionId,
} from '../shared/meshcoreObserver';
import { MESHCORE_MQTT_CHAT_CONNECTION_ID, MeshcoreMqttPool } from './meshcore-mqtt-pool';

interface MockClient {
  handlers: Map<string, (...args: unknown[]) => void>;
  publish: ReturnType<typeof vi.fn>;
  end: ReturnType<typeof vi.fn>;
  options: { clientId: string; username?: string; will?: { topic: string; payload: string } };
}

const clients: MockClient[] = [];

vi.mock('mqtt', () => ({
  connect: vi.fn((options: MockClient['options']) => {
    const client: MockClient = {
      handlers: new Map(),
      publish: vi.fn(),
      end: vi.fn((...args: unknown[]) => {
        const done = args.find((arg) => typeof arg === 'function') as (() => void) | undefined;
        done?.();
      }),
      options,
    };
    const emitter = {
      on: (event: string, cb: (...a: unknown[]) => void) => {
        client.handlers.set(event, cb);
      },
      subscribe: vi.fn(),
      removeAllListeners: vi.fn(),
      stream: {},
    };
    clients.push(client);
    return Object.assign(client, emitter);
  }),
}));

const KEY = 'AB'.repeat(32);
const OTHER_KEY = 'CD'.repeat(32);
const LETSMESH = 'mqtt-us-v1.letsmesh.net';
const MESHMAPPER = 'mqtt.meshmapper.net';
const LETSMESH_ID = meshcoreObserverConnectionId('letsmesh-us');
const MESHMAPPER_ID = meshcoreObserverConnectionId('meshmapper');
const FRAME = '0900aabbccddeeff0102';

const CONFIG: MeshcoreObserverConfig = {
  publicKey: KEY,
  origin: 'Base',
  topicPrefix: 'meshcore/DEN',
  servers: [LETSMESH],
  model: 'Heltec V3',
  firmwareVersion: 'v1.12.0',
  radio: '910.525,62.5,7,5',
};

function settings(server: string, overrides: Partial<MQTTSettings> = {}): MQTTSettings {
  return {
    server,
    port: 443,
    username: `v1_${KEY}`,
    password: 'token',
    topicPrefix: 'meshcore/DEN',
    autoLaunch: false,
    useWebSocket: true,
    wsPath: '/ws',
    tlsEnabled: true,
    ...overrides,
  };
}

function accept(client: MockClient): void {
  client.handlers.get('connect')?.();
}

function refuseLogin(client: MockClient): void {
  client.handlers.get('error')?.(
    Object.assign(new Error('Connection refused: Not authorized'), { code: 5 }),
  );
  client.handlers.get('close')?.();
}

/** Messages one client published, newest last, as `[topic tail, parsed body]`. */
function sent(client: MockClient): [string, Record<string, unknown>][] {
  return client.publish.mock.calls.map(([topic, body]) => [
    topic as string,
    JSON.parse(body as string) as Record<string, unknown>,
  ]);
}

function statuses(client: MockClient): unknown[] {
  return sent(client)
    .filter(([topic]) => topic.endsWith('/status'))
    .map(([, body]) => body.status);
}

describe('MeshcoreMqttPool observer', () => {
  let pool: MeshcoreMqttPool;
  let warnings: string[];
  let wakeRequest: number;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-22T03:04:05Z'));
    clients.length = 0;
    warnings = [];
    pool = new MeshcoreMqttPool();
    pool.on('error', () => undefined);
    pool.on('tokenRefreshNeeded', ({ requestId }: { requestId: number }) => {
      wakeRequest = requestId;
    });
    pool.setClientVersion('mesh-client/6.5.0');
    pool.setDuplicateFeedWarningHandler((message) => warnings.push(message));
  });

  afterEach(() => {
    pool.disconnect();
    vi.useRealTimers();
  });

  /** Turn the observer on and let its own LetsMesh session connect. */
  function startObserver(config: MeshcoreObserverConfig = CONFIG): MockClient {
    pool.setObserver(config);
    pool.connect(LETSMESH_ID, settings(LETSMESH), { role: 'feed', publishOnly: true });
    const client = clients.at(-1)!;
    accept(client);
    return client;
  }

  it('is off by default: a connected feed never sends status', () => {
    pool.connect('feed-1', settings(LETSMESH, { meshcorePacketLoggerEnabled: true }), {
      role: 'feed',
      publishOnly: true,
    });
    accept(clients[0]);
    vi.advanceTimersByTime(MESHCORE_OBSERVER_STATUS_INTERVAL_MS * 3);
    pool.publishPacketLog({ origin: 'Base', publicKey: KEY, snr: 1, rssi: -90, rawHex: FRAME });

    expect(sent(clients[0]).map(([topic]) => topic)).toEqual([`meshcore/DEN/${KEY}/packets`]);
    expect(pool.getObserverState()).toEqual({
      active: false,
      packetsShared: 0,
      lastPacketAt: null,
      lastStatusAt: null,
      servers: {},
    });
  });

  it('opens no session for an observer that is off', () => {
    pool.connect(LETSMESH_ID, settings(LETSMESH), { role: 'feed', publishOnly: true });
    expect(clients).toHaveLength(0);
  });

  it('reports online on connect and every five minutes', () => {
    const client = startObserver();
    expect(sent(client)).toEqual([
      [
        `meshcore/DEN/${KEY}/status`,
        expect.objectContaining({
          status: 'online',
          origin: 'Base',
          origin_id: KEY,
          model: 'Heltec V3',
          client_version: 'mesh-client/6.5.0',
          timestamp: '2026-12-22T03:04:05.000Z',
        }),
      ],
    ]);

    vi.advanceTimersByTime(MESHCORE_OBSERVER_STATUS_INTERVAL_MS);
    expect(statuses(client)).toEqual(['online', 'online']);
    expect(sent(client)[1][1].timestamp).toBe('2026-12-22T03:09:05.000Z');
  });

  it('uploads heard packets and counts each once, however many analyzers get it', () => {
    const letsmesh = startObserver({ ...CONFIG, servers: [LETSMESH, MESHMAPPER] });
    pool.connect(MESHMAPPER_ID, settings(MESHMAPPER), { role: 'feed', publishOnly: true });
    const meshmapper = clients[1];
    accept(meshmapper);

    pool.publishPacketLog({
      origin: 'Base',
      publicKey: KEY,
      snr: 6.25,
      rssi: -91,
      rawHex: FRAME,
    });

    for (const client of [letsmesh, meshmapper]) {
      expect(sent(client).at(-1)).toEqual([
        `meshcore/DEN/${KEY}/packets`,
        expect.objectContaining({ origin_id: KEY, route: 'F', hash: '5F5DB182B2F8C503' }),
      ]);
    }
    expect(pool.getObserverState()).toEqual({
      active: true,
      packetsShared: 1,
      lastPacketAt: Date.now(),
      lastStatusAt: Date.now(),
      servers: { [LETSMESH]: 'connected', [MESHMAPPER]: 'connected' },
    });
  });

  it('uses the chat connection when chat already holds the analyzer', () => {
    pool.connect(
      MESHCORE_MQTT_CHAT_CONNECTION_ID,
      settings(LETSMESH, { topicPrefix: 'meshcore/SEA' }),
      { role: 'chat' },
    );
    const chat = clients[0];
    accept(chat);
    pool.setObserver(CONFIG);
    pool.connect(LETSMESH_ID, settings(LETSMESH), { role: 'feed', publishOnly: true });
    pool.publishPacketLog({ origin: 'Base', publicKey: KEY, snr: 1, rssi: -90, rawHex: FRAME });

    expect(clients).toHaveLength(1);
    // The observer's own area wins over the chat topic, for status and packets alike.
    expect(sent(chat).map(([topic]) => topic)).toEqual([
      `meshcore/DEN/${KEY}/status`,
      `meshcore/DEN/${KEY}/packets`,
    ]);

    pool.setObserver(null);
    expect(statuses(chat)).toEqual(['online', 'offline']);
    expect(chat.end).not.toHaveBeenCalled();
    pool.publishPacketLog({ origin: 'Base', publicKey: KEY, snr: 1, rssi: -90, rawHex: FRAME });
    expect(chat.publish).toHaveBeenCalledTimes(3);
  });

  it.each([
    [
      'another area',
      'meshcore/SEA',
      [`meshcore/DEN/${KEY}/packets`, `meshcore/SEA/${KEY}/packets`],
    ],
    ['the same area', 'meshcore/DEN', [`meshcore/DEN/${KEY}/packets`]],
  ])('keeps a feed it shares supplied when the feed is set to %s', (_name, topicPrefix, topics) => {
    pool.connect('feed-1', settings(LETSMESH, { topicPrefix, meshcorePacketLoggerEnabled: true }), {
      role: 'feed',
      publishOnly: true,
    });
    const feed = clients[0];
    accept(feed);
    pool.setObserver(CONFIG);
    pool.publishPacketLog({ origin: 'Base', publicKey: KEY, snr: 1, rssi: -90, rawHex: FRAME });

    expect(clients).toHaveLength(1);
    expect(sent(feed).flatMap(([topic]) => (topic.endsWith('/packets') ? [topic] : []))).toEqual(
      topics,
    );
    expect(pool.getObserverState().packetsShared).toBe(1);
  });

  it.each(['chat', 'feed'] as const)(
    'restores packet forwarding after a reload reuses a live %s session',
    (role) => {
      const connectionId = role === 'chat' ? MESHCORE_MQTT_CHAT_CONNECTION_ID : 'feed-1';
      pool.connect(connectionId, settings(LETSMESH), { role, publishOnly: role === 'feed' });
      accept(clients[0]);
      pool.connect('other', settings(MESHMAPPER), { role: 'feed', publishOnly: true });
      accept(clients[1]);
      pool.setObserver(CONFIG);
      pool.setObserver(null); // did-navigate clears the observer but leaves shared sessions up.

      const status = vi.fn();
      pool.on('status', status);
      pool.setObserver(CONFIG);
      pool.setObserver(CONFIG); // An ordinary renewal should not replay events.

      expect(status).toHaveBeenCalledExactlyOnceWith({ connectionId, role, status: 'connected' });
      expect(clients).toHaveLength(2);
      expect(statuses(clients[0])).toEqual(['online', 'offline', 'online']);
      expect(statuses(clients[1])).toEqual([]);
    },
  );

  it('gives the broker up when chat wants it', () => {
    const own = startObserver();
    pool.connect(MESHCORE_MQTT_CHAT_CONNECTION_ID, settings(LETSMESH), { role: 'chat' });
    expect(own.end).toHaveBeenCalled();
    // Still observing, so no "offline" goes out during the handover.
    expect(statuses(own)).toEqual(['online']);

    const chat = clients[1];
    accept(chat);
    expect(statuses(chat)).toEqual(['online']);
    expect(pool.getStatus(LETSMESH_ID)).toBe('disconnected');
    expect(warnings).toEqual([]);
  });

  it('takes over again after chat gives up or is disconnected', () => {
    pool.setObserver(CONFIG);
    pool.connect(MESHCORE_MQTT_CHAT_CONNECTION_ID, settings(LETSMESH), { role: 'chat' });
    accept(clients[0]);
    pool.disconnect(MESHCORE_MQTT_CHAT_CONNECTION_ID);
    expect(statuses(clients[0])).toEqual(['online', 'offline']);

    pool.connect(LETSMESH_ID, settings(LETSMESH), { role: 'feed', publishOnly: true });
    accept(clients[1]);
    expect(statuses(clients[1])).toEqual(['online']);
  });

  it('leaves a session that is connected or backing off alone', () => {
    const client = startObserver();
    pool.connect(LETSMESH_ID, settings(LETSMESH), { role: 'feed', publishOnly: true });
    expect(clients).toHaveLength(1);

    client.handlers.get('close')?.();
    expect(pool.getStatus(LETSMESH_ID)).toBe('disconnected');
    pool.connect(LETSMESH_ID, settings(LETSMESH), { role: 'feed', publishOnly: true });
    expect(clients).toHaveLength(1);
  });

  it('announces changed radio details at once, but not every new counter', () => {
    const client = startObserver();
    // The radio's first counters arrive a moment after it connects.
    pool.setObserver({ ...CONFIG, stats: { uptimeSecs: 30 } });
    expect(statuses(client)).toEqual(['online', 'online']);
    expect(sent(client).at(-1)?.[1]).toMatchObject({ stats: { uptime_secs: 30 } });
    pool.setObserver({ ...CONFIG, stats: { uptimeSecs: 60 } });
    expect(statuses(client)).toEqual(['online', 'online']);

    pool.setObserver({ ...CONFIG, origin: 'Roof', stats: { uptimeSecs: 90 } });
    expect(sent(client).at(-1)?.[1]).toMatchObject({
      origin: 'Roof',
      stats: { uptime_secs: 90 },
    });
    expect(statuses(client)).toEqual(['online', 'online', 'online']);
  });

  it('says offline and closes its own sessions when switched off', async () => {
    const client = startObserver();
    vi.advanceTimersByTime(1_000);
    pool.setObserver(null);

    const last = sent(client).at(-1)!;
    expect(last[0]).toBe(`meshcore/DEN/${KEY}/status`);
    expect(last[1]).toMatchObject({
      status: 'offline',
      timestamp: '2026-12-22T03:04:06.000Z',
    });
    // Sent before the session closes, and closed without cutting the message off.
    expect(client.publish.mock.invocationCallOrder.at(-1)!).toBeLessThan(
      client.end.mock.invocationCallOrder[0],
    );
    expect(client.end.mock.calls[0][0]).toBe(false);
    await expect(pool.settleGracefulEnds()).resolves.toBeUndefined();

    vi.advanceTimersByTime(MESHCORE_OBSERVER_STATUS_INTERVAL_MS * 2);
    expect(statuses(client)).toEqual(['online', 'offline']);
    expect(pool.getObserverState().active).toBe(false);
  });

  it('drops one analyzer without touching the other', () => {
    const letsmesh = startObserver({ ...CONFIG, servers: [LETSMESH, MESHMAPPER] });
    pool.connect(MESHMAPPER_ID, settings(MESHMAPPER), { role: 'feed', publishOnly: true });
    const meshmapper = clients[1];
    accept(meshmapper);

    pool.setObserver({ ...CONFIG, servers: [MESHMAPPER] });
    expect(statuses(letsmesh)).toEqual(['online', 'offline']);
    expect(letsmesh.end).toHaveBeenCalled();
    expect(statuses(meshmapper)).toEqual(['online']);
    expect(meshmapper.end).not.toHaveBeenCalled();
  });

  it('signs off under the old area, and its next session leaves the new one behind', () => {
    const old = startObserver();
    pool.setObserver({ ...CONFIG, topicPrefix: 'meshcore/APA' });
    expect(sent(old).map(([topic, body]) => [topic, body.status])).toEqual([
      [`meshcore/DEN/${KEY}/status`, 'online'],
      [`meshcore/DEN/${KEY}/status`, 'offline'],
    ]);
    expect(old.end).toHaveBeenCalled();

    pool.connect(LETSMESH_ID, settings(LETSMESH), { role: 'feed', publishOnly: true });
    const next = clients.at(-1)!;
    accept(next);
    expect(next.options.will!.topic).toBe(`meshcore/APA/${KEY}/status`);
    expect(sent(next).map(([topic]) => topic)).toEqual([`meshcore/APA/${KEY}/status`]);
  });

  it('moves a session chat holds to the new area without closing it', () => {
    pool.setObserver(CONFIG);
    pool.connect(MESHCORE_MQTT_CHAT_CONNECTION_ID, settings(LETSMESH), { role: 'chat' });
    const chat = clients.at(-1)!;
    accept(chat);
    pool.setObserver({ ...CONFIG, topicPrefix: 'meshcore/APA' });
    expect(sent(chat).map(([topic, body]) => [topic, body.status])).toEqual([
      [`meshcore/DEN/${KEY}/status`, 'online'],
      [`meshcore/DEN/${KEY}/status`, 'offline'],
      [`meshcore/APA/${KEY}/status`, 'online'],
    ]);
    expect(chat.end).not.toHaveBeenCalled();
  });

  it('signs the old radio off and sends nothing more under its key', () => {
    const old = startObserver();
    pool.setObserver({ ...CONFIG, publicKey: OTHER_KEY, origin: 'Truck' });

    expect(sent(old).at(-1)).toEqual([
      `meshcore/DEN/${KEY}/status`,
      expect.objectContaining({ status: 'offline', origin: 'Base', origin_id: KEY }),
    ]);
    pool.publishPacketLog({
      origin: 'Truck',
      publicKey: OTHER_KEY,
      snr: 1,
      rssi: -90,
      rawHex: FRAME,
    });
    expect(old.publish).toHaveBeenCalledTimes(2);
    // A login prepared for the old radio arrives late: it must not open.
    pool.connect(LETSMESH_ID, settings(LETSMESH), { role: 'feed', publishOnly: true });
    expect(clients).toHaveLength(1);
    expect(pool.getObserverState()).toMatchObject({ active: true, packetsShared: 0 });
  });

  it.each([
    ['another radio', OTHER_KEY],
    ['a radio that has not said who it is', undefined],
  ])('never uploads what %s heard under the login of the last one', (_name, publicKey) => {
    pool.connect('feed-1', settings(MESHMAPPER, { meshcorePacketLoggerEnabled: true }), {
      role: 'feed',
      publishOnly: true,
    });
    accept(clients[0]);
    const own = startObserver();
    pool.publishPacketLog({ origin: 'Truck', publicKey, snr: 1, rssi: -90, rawHex: FRAME });

    expect(clients[0].publish).not.toHaveBeenCalled();
    expect(statuses(own)).toEqual(['online']);
    expect(own.publish).toHaveBeenCalledTimes(1);
    expect(pool.getObserverState().packetsShared).toBe(0);
  });

  it('reports offline when the window that owns the radio stops renewing', () => {
    const client = startObserver();
    vi.advanceTimersByTime(MESHCORE_OBSERVER_STALE_MS + MESHCORE_OBSERVER_STATUS_INTERVAL_MS);
    expect(statuses(client).at(-1)).toBe('offline');
    expect(pool.getObserverState().active).toBe(false);

    // Renewing keeps it alive.
    const renewed = startObserver();
    for (let i = 0; i < 4; i += 1) {
      vi.advanceTimersByTime(MESHCORE_OBSERVER_STATUS_INTERVAL_MS);
      pool.setObserver(CONFIG);
    }
    expect(statuses(renewed)).toEqual(['online', 'online', 'online', 'online', 'online']);
  });

  it('says offline on every analyzer when everything disconnects', () => {
    const client = startObserver();
    pool.disconnect();
    expect(statuses(client)).toEqual(['online', 'offline']);
    expect(client.end.mock.calls[0][0]).toBe(false);
    expect(pool.getObserverState().active).toBe(false);
  });

  it('leaves an offline message with the broker for a dropped line', () => {
    startObserver();
    const will = clients[0].options.will!;
    expect(will.topic).toBe(`meshcore/DEN/${KEY}/status`);
    expect(JSON.parse(will.payload)).toMatchObject({ status: 'offline', origin_id: KEY });

    pool.setObserver(null);
    pool.connect('feed-1', settings(LETSMESH), { role: 'feed', publishOnly: true });
    expect(clients[1].options.will).toBeUndefined();
  });

  it('takes the offline message back when a session it shared closes later', () => {
    pool.setObserver(CONFIG);
    pool.connect('feed-1', settings(LETSMESH), { role: 'feed', publishOnly: true });
    const feed = clients[0];
    accept(feed);
    expect(feed.options.will).toBeDefined();
    pool.setObserver(null);
    pool.disconnect('feed-1');
    // A clean goodbye: a cut connection would make the broker publish the message.
    expect(feed.end.mock.calls[0][0]).toBe(false);
  });

  it('renews its login without the broker announcing it as offline', () => {
    const client = startObserver();
    pool.updateToken(LETSMESH_ID, 'fresh', Date.now() + 3_600_000, LETSMESH);
    // A clean goodbye: the broker discards the stored offline message.
    expect(client.end.mock.calls[0][0]).toBe(false);
    accept(clients[1]);
    expect(statuses(clients[1])).toEqual(['online']);
  });

  it('refuses a malformed config and keeps running on the last good one', () => {
    const client = startObserver();
    expect(() => {
      pool.setObserver({ ...CONFIG, topicPrefix: 'meshcore/#' });
    }).toThrow(/topicPrefix/);
    vi.advanceTimersByTime(MESHCORE_OBSERVER_STATUS_INTERVAL_MS);
    expect(statuses(client)).toEqual(['online', 'online']);
  });

  it('reports non-observer serving hosts in sharedServers and omits observer-owned ones', () => {
    pool.setObserver({ ...CONFIG, servers: [LETSMESH, MESHMAPPER] });
    pool.connect('feed-1', settings(LETSMESH), { role: 'feed', publishOnly: true });
    pool.connect(meshcoreObserverConnectionId('meshmapper'), settings(MESHMAPPER), {
      role: 'feed',
      publishOnly: true,
    });
    expect(pool.getObserverState().sharedServers).toEqual([LETSMESH]);

    // A non-observer session that drops into backoff still owns the host until it errors or disconnects.
    accept(clients[0]);
    clients[0].handlers.get('close')?.();
    expect(pool.getObserverState()).toMatchObject({
      servers: { [LETSMESH]: 'disconnected' },
      sharedServers: [LETSMESH],
      retryingServers: [LETSMESH],
    });
  });

  it('tracks backing-off observer sessions in retryingServers until they reconnect or error', () => {
    pool.setObserver({ ...CONFIG, servers: [LETSMESH, MESHMAPPER] });
    // Before any session exists, neither host is retrying.
    expect(pool.getObserverState().retryingServers).toBeUndefined();

    pool.connect(LETSMESH_ID, settings(LETSMESH, { maxRetries: 1 }), {
      role: 'feed',
      publishOnly: true,
    });
    expect(pool.getObserverState().retryingServers).toBeUndefined();

    // Dropping into backoff reports the host in retryingServers.
    accept(clients[0]);
    clients[0].handlers.get('close')?.();
    expect(pool.getObserverState()).toMatchObject({
      servers: { [LETSMESH]: 'disconnected', [MESHMAPPER]: 'disconnected' },
      retryingServers: [LETSMESH],
    });

    // Exhausting retries transitions the session to terminal error and removes it from retryingServers.
    vi.advanceTimersByTime(65_000);
    clients.at(-1)!.handlers.get('close')?.();
    expect(pool.getObserverState().servers[LETSMESH]).toBe('error');
    expect(pool.getObserverState().retryingServers).toBeUndefined();
  });

  it.each([KEY, KEY.toLowerCase()])(
    'hands a replacement observer session back to failed chat on wake (%s)',
    (key) => {
      const chatId = MESHCORE_MQTT_CHAT_CONNECTION_ID;
      pool.connect(chatId, settings(LETSMESH, { username: `v1_${key}`, maxRetries: 1 }), {
        role: 'chat',
      });
      clients[0].handlers.get('close')?.();
      vi.advanceTimersByTime(5_000);
      clients.at(-1)!.handlers.get('close')?.();
      expect(pool.getChatStatus()).toBe('error');
      const replacement = startObserver();

      pool.handlePowerSuspend();
      pool.handlePowerResume();
      expect(replacement.end).toHaveBeenCalledOnce();
      expect(pool.getConnectionIds()).toEqual([chatId]);
      expect(clients).toHaveLength(4);
      const chat = clients.at(-1)!;
      accept(chat);
      expect(pool.getChatStatus()).toBe('connected');
      expect(pool.getObserverState().sharedServers).toEqual([LETSMESH]);
      pool.publishChat({ v: 1, text: 'hello', channelIdx: 0 });
      pool.publishPacketLog({ origin: 'Base', publicKey: KEY, snr: 1, rssi: -90, rawHex: FRAME });
      expect(sent(chat).map(([topic]) => topic.split('/').at(-1))).toEqual([
        'status',
        'chat',
        'packets',
      ]);
    },
  );

  it('restores a manual feed on wake so both its area and the observer area get packets', () => {
    pool.connect(
      'feed-1',
      settings(LETSMESH.toUpperCase(), {
        meshcorePacketLoggerEnabled: true,
        topicPrefix: 'meshcore/SEA',
        maxRetries: 1,
      }),
      { role: 'feed', publishOnly: true },
    );
    clients[0].handlers.get('close')?.();
    vi.advanceTimersByTime(5_000);
    clients.at(-1)!.handlers.get('close')?.();
    expect(pool.getStatus('feed-1')).toBe('error');
    startObserver();

    pool.handlePowerSuspend();
    pool.handlePowerResume();
    expect(pool.getConnectionIds()).toEqual(['feed-1']);
    expect(clients).toHaveLength(4);
    const feed = clients.at(-1)!;
    accept(feed);
    pool.publishPacketLog({ origin: 'Base', publicKey: KEY, snr: 1, rssi: -90, rawHex: FRAME });
    expect(sent(feed).map(([topic]) => topic)).toEqual([
      `meshcore/DEN/${KEY}/status`,
      `meshcore/DEN/${KEY}/packets`,
      `meshcore/SEA/${KEY}/packets`,
    ]);
    expect(pool.getObserverState().packetsShared).toBe(1);
  });

  it.each([false, true])('keeps custom logins case sensitive (observer enabled: %s)', (enabled) => {
    if (enabled) startObserver();
    const custom = settings('custom.example.org');
    const lower = { ...custom, username: custom.username.toLowerCase() };
    pool.connect(MESHCORE_MQTT_CHAT_CONNECTION_ID, custom, { role: 'chat' });
    pool.connect('feed-1', lower, { role: 'feed', publishOnly: true });
    expect(clients.slice(-2).map((client) => client.options.clientId)).toEqual([
      custom.username,
      lower.username,
    ]);
    expect(() => {
      pool.connect('feed-2', lower, { role: 'feed', publishOnly: true });
    }).toThrow(/already connected/);
    pool.handlePowerSuspend();
    pool.handlePowerResume();
    expect(pool.getStatus('feed-1')).toBe('connecting');
    expect(pool.getChatStatus()).toBe('connecting');
  });

  it.each(['chat', 'feed'] as const)('releases a rejected %s wake handoff immediately', (role) => {
    const id = role === 'chat' ? MESHCORE_MQTT_CHAT_CONNECTION_ID : 'feed-1';
    pool.connect(id, settings(LETSMESH, { maxRetries: 1, meshcorePacketLoggerEnabled: true }), {
      role,
      publishOnly: role === 'feed',
    });
    clients[0].handlers.get('close')?.();
    vi.advanceTimersByTime(5_000);
    clients.at(-1)!.handlers.get('close')?.();
    expect(pool.getStatus(id)).toBe('error');
    startObserver();
    pool.handlePowerSuspend();
    pool.handlePowerResume();
    refuseLogin(clients.at(-1)!);
    expect(pool.getStatus(id)).toBe('error');
    expect(pool.getObserverState().sharedServers).toBeUndefined();
    expect(pool.getObserverState().retryingServers).toBeUndefined();
    const resumed = startObserver();
    const request = wakeRequest;
    vi.advanceTimersByTime(65_000);
    expect(wakeRequest).toBe(request);
    expect(clients).toHaveLength(5);
    expect(statuses(resumed)).toEqual(['online']);
  });

  it.each([0, 5_000])('bounds retries on a timed-out wake login after a %dms refresh', (delay) => {
    const id = MESHCORE_MQTT_CHAT_CONNECTION_ID;
    const expires = Date.now() + 3_600_000;
    pool.connect(id, settings(LETSMESH, { maxRetries: 1, tokenExpiresAt: expires }), {
      role: 'chat',
    });
    clients[0].handlers.get('close')?.();
    vi.advanceTimersByTime(82_000);
    expect(clients).toHaveLength(2);
    clients.at(-1)!.handlers.get('close')?.();
    expect(pool.getChatStatus()).toBe('error');
    startObserver();
    pool.handlePowerSuspend();
    pool.handlePowerResume();
    expect(clients).toHaveLength(3);
    // A late refresh replaces a still-connecting fallback socket.
    vi.advanceTimersByTime(delay);
    if (delay) {
      const fallback = clients.at(-1)!;
      fallback.end.mockImplementationOnce((...args: unknown[]) => {
        fallback.handlers.get('close')?.();
        const done = args.find((arg) => typeof arg === 'function') as (() => void) | undefined;
        done?.();
      });
    }
    pool.updateToken(id, 'fresh', expires, LETSMESH, wakeRequest);
    expect(pool.getChatStatus()).toBe('connecting');
    const expected = delay ? 5 : 4;
    expect(clients).toHaveLength(expected);
    const stalled = clients.at(-1)!;
    stalled.end.mockImplementationOnce(() => {
      stalled.handlers.get('close')?.();
    });
    vi.advanceTimersByTime(30_000);
    expect(pool.getObserverState().retryingServers).toEqual([LETSMESH]);
    vi.advanceTimersByTime(500);
    pool.updateToken(id, 'retry', expires, LETSMESH, wakeRequest);
    expect(clients).toHaveLength(expected + 1);
    clients.at(-1)!.handlers.get('close')?.();
    expect(pool.getChatStatus()).toBe('error');
    expect(pool.getObserverState().sharedServers).toBeUndefined();
    vi.advanceTimersByTime(65_000);
    expect(clients).toHaveLength(expected + 1);
  });

  function beginCachedWakeLogin(role: 'chat' | 'feed', maxRetries = 1): string {
    const id = role === 'chat' ? MESHCORE_MQTT_CHAT_CONNECTION_ID : 'feed-1';
    pool.connect(
      id,
      settings(LETSMESH, {
        topicPrefix: 'meshcore/SEA',
        meshcorePacketLoggerEnabled: role === 'feed',
        maxRetries,
        tokenExpiresAt: Date.now() + 3_600_000,
      }),
      { role, publishOnly: role === 'feed' },
    );
    clients[0].handlers.get('close')?.();
    for (let attempt = 0; attempt < maxRetries; attempt++) {
      vi.advanceTimersToNextTimer(); // reconnect backoff
      vi.advanceTimersToNextTimer(); // unanswered token request
      expect(clients).toHaveLength(attempt + 2);
      clients.at(-1)!.handlers.get('close')?.();
    }
    expect(pool.getStatus(id)).toBe('error');
    startObserver();
    pool.handlePowerSuspend();
    pool.handlePowerResume();
    vi.advanceTimersByTime(5_000);
    expect(clients).toHaveLength(3 + maxRetries);
    return id;
  }

  function rejectCachedWakeLogin(role: 'chat' | 'feed'): string {
    const id = beginCachedWakeLogin(role);
    refuseLogin(clients.at(-1)!);
    expect(pool.getStatus(id)).toBe('error');
    return id;
  }

  it.each(['chat', 'feed'] as const)(
    'restores %s when a fresh wake token arrives after refusal',
    (role) => {
      const id = rejectCachedWakeLogin(role);
      const temporary = startObserver();
      const status = vi.fn();
      const clientId = vi.fn();
      pool.on('status', status);
      pool.on('clientId', clientId);
      const expires = Date.now() + 3_600_000;
      pool.updateToken(id, 'wrong', expires, MESHMAPPER, wakeRequest);
      pool.updateToken(id, 'stale', Date.now(), LETSMESH, wakeRequest);
      expect(temporary.end).not.toHaveBeenCalled();
      expect(pool.getTokenInfo(id)?.token).toBe('token');
      pool.updateToken(id, 'fresh', expires, LETSMESH, wakeRequest);
      expect(temporary.end).not.toHaveBeenCalled();
      expect(pool.getConnectionIds()).toEqual([id]);
      expect(clients).toHaveLength(5);
      expect(status.mock.calls.map(([event]) => event)).toEqual([
        { connectionId: id, role, status: 'connected' },
        { connectionId: LETSMESH_ID, role: 'feed', status: 'disconnected' },
      ]);
      expect(clientId).toHaveBeenCalledWith({ connectionId: id, role, clientId: `v1_${KEY}` });
      const manual = clients.at(-1)!;
      expect(manual).toBe(temporary);
      if (role === 'chat') pool.publishChat({ v: 1, text: 'hello', channelIdx: 0 });
      pool.publishPacketLog({ origin: 'Base', publicKey: KEY, snr: 1, rssi: -90, rawHex: FRAME });
      expect(sent(manual).map(([topic]) => topic)).toEqual([
        `meshcore/DEN/${KEY}/status`,
        ...(role === 'chat' ? [`meshcore/SEA/${KEY}/chat`] : []),
        `meshcore/DEN/${KEY}/packets`,
        ...(role === 'feed' ? [`meshcore/SEA/${KEY}/packets`] : []),
      ]);
      expect(pool.getObserverState().packetsShared).toBe(1);
    },
  );

  it.each(['chat', 'feed'] as const)(
    'retains only the adopted %s permissions after switch off',
    (role) => {
      const id = rejectCachedWakeLogin(role);
      const login = settings(LETSMESH, {
        tokenExpiresAt: Date.now() + 305_000,
        meshcorePacketLoggerEnabled: true,
      });
      pool.connect(LETSMESH_ID, login, { role: 'feed', publishOnly: true });
      const live = clients.at(-1)!;
      accept(live);
      const refresh = vi.fn();
      pool.on('proactiveTokenRefresh', refresh);
      pool.updateToken(id, 'renewed', Date.now() + 3_600_000, LETSMESH, wakeRequest);
      expect(pool.getTokenInfo(id)?.expiresAt).toBe(login.tokenExpiresAt);
      pool.setObserver(null);
      pool.publishPacketLog({ origin: 'Base', publicKey: KEY, snr: 1, rssi: -90, rawHex: FRAME });
      if (role === 'chat') pool.publishChat({ v: 1, text: 'only chat', channelIdx: 0 });
      expect(sent(live).map(([topic]) => topic)).toEqual([
        `meshcore/DEN/${KEY}/status`,
        `meshcore/DEN/${KEY}/status`,
        `meshcore/SEA/${KEY}/${role === 'chat' ? 'chat' : 'packets'}`,
      ]);
      expect(statuses(live)).toEqual(['online', 'offline']);
      vi.advanceTimersByTime(5_000);
      expect(refresh).toHaveBeenCalledTimes(1);
      const request = refresh.mock.calls[0][0];
      expect(request).toMatchObject({ connectionId: id, publicKey: KEY });
      pool.updateToken(id, 'next', Date.now() + 3_600_000, LETSMESH, request.requestId);
      expect(live.end).toHaveBeenCalledOnce();
      expect(clients.at(-1)!.options.will).toBeUndefined();
    },
  );

  it('renews a live observer request under the new ID and retains the will on reconnect', () => {
    const id = rejectCachedWakeLogin('feed');
    const request = wakeRequest;
    const refresh = vi.fn();
    pool.on('proactiveTokenRefresh', refresh);
    pool.connect(LETSMESH_ID, settings(LETSMESH, { tokenExpiresAt: Date.now() + 301_000 }), {
      role: 'feed',
      publishOnly: true,
    });
    const live = clients.at(-1)!;
    accept(live);
    vi.advanceTimersByTime(1_000);
    const expires = Date.now() + 3_600_000;
    pool.updateToken(id, 'fresh', expires, LETSMESH, request);
    expect(refresh).toHaveBeenCalledTimes(2);
    const [[old], [current]] = refresh.mock.calls;
    expect(old.connectionId).toBe(LETSMESH_ID);
    expect(current.connectionId).toBe(id);
    expect(current.requestId).not.toBe(old.requestId);
    pool.updateToken(LETSMESH_ID, 'stale', expires, LETSMESH, old.requestId);
    expect(live.end).not.toHaveBeenCalled();
    pool.updateToken(id, 'renewed', expires, LETSMESH, current.requestId);
    expect(live.end).toHaveBeenCalledOnce();
    expect(clients.at(-1)!.options.will?.topic).toBe(`meshcore/DEN/${KEY}/status`);
  });

  it('reuses the final feed slot when a late reply matches a connected Observer', () => {
    const id = rejectCachedWakeLogin('feed');
    const live = startObserver();
    for (let i = 0; i < 9; i++) {
      pool.connect(`extra-${i}`, settings(`other-${i}.example.org`), {
        role: 'feed',
        publishOnly: true,
      });
    }
    const before = clients.length;
    pool.updateToken(id, 'fresh', Date.now() + 3_600_000, LETSMESH, wakeRequest);
    expect(pool.getStatus(id)).toBe('connected');
    expect(pool.getConnectionIds()).toHaveLength(10);
    expect(clients).toHaveLength(before);
    expect(live.end).not.toHaveBeenCalled();
  });

  it('does not hand a recovered Colorado Observer to a feed with a rejected area on wake', () => {
    const host = 'mqtt.meshcore.coloradomesh.org';
    pool.connect(
      'old',
      settings(host, {
        topicPrefix: 'meshcore/WBU',
        meshcorePacketLoggerEnabled: true,
        maxRetries: 1,
      }),
      { role: 'feed', publishOnly: true },
    );
    clients[0].handlers.get('close')?.();
    vi.advanceTimersToNextTimer();
    clients.at(-1)!.handlers.get('close')?.();
    expect(pool.getStatus('old')).toBe('error');
    pool.setObserver({ ...CONFIG, servers: [host] });
    const observerId = meshcoreObserverConnectionId('coloradomesh');
    pool.connect(observerId, settings(host), { role: 'feed', publishOnly: true });
    accept(clients.at(-1)!);
    pool.handlePowerSuspend();
    pool.handlePowerResume();
    accept(clients.at(-1)!);
    expect(pool.getStatus('old')).toBe('error');
    expect(pool.getStatus(observerId)).toBe('connected');
    expect(pool.getObserverState().sharedServers).toBeUndefined();
  });

  it('only the current request can recover a replacement login on the same broker', () => {
    const id = rejectCachedWakeLogin('chat');
    const stale = wakeRequest;
    pool.disconnect(id);
    clients.length = 0;
    rejectCachedWakeLogin('chat');
    expect(wakeRequest).not.toBe(stale);
    const expires = Date.now() + 3_600_000;
    pool.updateToken(id, 'old', expires, LETSMESH, stale);
    expect(pool.getTokenInfo(id)?.token).toBe('token');
    expect(clients).toHaveLength(4);
    pool.updateToken(id, 'fresh', expires, LETSMESH, wakeRequest);
    expect(clients).toHaveLength(5);
    accept(clients.at(-1)!);
    pool.updateToken(id, 'duplicate', expires, LETSMESH, wakeRequest);
    expect(clients).toHaveLength(5);
    expect(pool.getTokenInfo(id)?.token).toBe('fresh');
  });

  it('accepts an in-flight feed login for the original radio after Observer switches radios', () => {
    const id = rejectCachedWakeLogin('feed');
    const originalRequest = wakeRequest;
    pool.setObserver({ ...CONFIG, publicKey: OTHER_KEY });
    pool.updateToken(id, 'fresh', Date.now() + 3_600_000, LETSMESH, originalRequest);
    expect(pool.getStatus(id)).toBe('connecting');
    expect(clients.at(-1)!.options.username).toBe(`v1_${KEY}`);
    expect(clients.at(-1)!.options.will).toBeUndefined();
  });

  it.each(['free slot', 'second wake', 'expired', 'disconnected', 'radio change'])(
    'defers a wake login at the feed cap (%s)',
    async (mode) => {
      const id = rejectCachedWakeLogin('feed');
      for (let i = 0; i < 10; i++) {
        pool.connect(`extra-${i}`, settings(`other-${i}.example.org`), {
          role: 'feed',
          publishOnly: true,
        });
      }
      const expires = Date.now() + 3_600_000;
      pool.updateToken(id, 'fresh', expires, LETSMESH, wakeRequest);
      const queued = wakeRequest;
      pool.updateToken(id, 'duplicate', expires, LETSMESH, queued);
      expect(pool.getTokenInfo(id)?.token).toBe('fresh');
      expect(pool.getStatus(id)).toBe('error');
      if (mode !== 'free slot') {
        pool.handlePowerSuspend();
        pool.handlePowerResume();
        expect(pool.getStatus(id)).toBe('error');
      }
      const before = clients.length;
      if (mode === 'expired') vi.setSystemTime(expires);
      if (mode === 'disconnected') pool.disconnect(id);
      if (mode === 'radio change') pool.setObserver({ ...CONFIG, publicKey: OTHER_KEY });
      pool.disconnect('extra-0');
      await Promise.resolve();
      if (mode === 'disconnected') {
        expect(wakeRequest).toBe(queued);
        expect(clients).toHaveLength(before);
        return;
      }
      if (mode === 'expired') {
        expect(clients).toHaveLength(before);
        expect(wakeRequest).not.toBe(queued);
        const renewed = Date.now() + 3_600_000;
        pool.updateToken(id, 'stale', renewed, LETSMESH, queued);
        expect(clients).toHaveLength(before);
        pool.connect('other', settings('other.example.org'), { role: 'feed', publishOnly: true });
        pool.updateToken(id, 'renewed', renewed, LETSMESH, wakeRequest);
        expect(pool.getStatus(id)).toBe('error');
        pool.disconnect('other');
        await Promise.resolve();
        expect(pool.getStatus(id)).toBe('connecting');
        expect(pool.getTokenInfo(id)?.token).toBe('renewed');
        expect(clients).toHaveLength(before + 2);
        return;
      }
      expect(pool.getStatus(id)).toBe('connecting');
      expect(clients).toHaveLength(before + 1);
      expect(pool.getTokenInfo(id)?.token).toBe('fresh');
      if (mode === 'radio change') {
        const manual = clients.at(-1)!;
        accept(manual);
        expect(manual.options.will).toBeUndefined();
        expect(pool.getObserverState().sharedServers).toBeUndefined();
        const packet = { origin: 'Base', snr: 1, rssi: -90, rawHex: FRAME };
        pool.publishPacketLog({ ...packet, publicKey: OTHER_KEY });
        pool.publishPacketLog(packet);
        expect(sent(manual)).toEqual([]);
        pool.publishPacketLog({ ...packet, publicKey: KEY });
        expect(sent(manual).map(([topic]) => topic)).toEqual([`meshcore/SEA/${KEY}/packets`]);
        expect(pool.getObserverState().packetsShared).toBe(0);
        pool.setObserver(CONFIG);
        expect(pool.getObserverState().sharedServers).toEqual([LETSMESH]);
      }
    },
  );

  it.each(['reply', 'no reply', 'disconnect', 'replace', 'radio change', 'second wake'])(
    'bounds unanswered renewals after a waiting token expires (%s)',
    async (action) => {
      const id = rejectCachedWakeLogin('feed');
      for (let i = 0; i < 10; i++) {
        pool.connect(`extra-${i}`, settings(`other-${i}.example.org`), {
          role: 'feed',
          publishOnly: true,
        });
      }
      const queued = wakeRequest;
      pool.updateToken(id, 'short', Date.now() + 1_000, LETSMESH, queued);
      vi.advanceTimersByTime(1_001);
      pool.disconnect('extra-0');
      await Promise.resolve();
      expect(wakeRequest).not.toBe(queued);
      const missed = wakeRequest;
      if (action === 'disconnect') pool.disconnect(id);
      if (action === 'replace') {
        pool.connect(id, settings(MESHMAPPER), { role: 'feed', publishOnly: true });
      }
      if (action === 'radio change') pool.setObserver({ ...CONFIG, publicKey: OTHER_KEY });
      if (action === 'second wake') {
        pool.handlePowerSuspend();
        pool.handlePowerResume();
      }
      const before = clients.length;
      const refreshed = vi.fn();
      pool.on('tokenRefreshNeeded', refreshed);
      vi.advanceTimersByTime(15_000);
      expect(clients).toHaveLength(before);
      const expires = Date.now() + 3_600_000;
      pool.updateToken(id, 'late', expires, LETSMESH, missed);
      expect(clients).toHaveLength(before);
      if (action === 'disconnect' || action === 'replace') {
        expect(wakeRequest).toBe(missed);
        return;
      }
      const retry = wakeRequest;
      expect(retry).not.toBe(missed);
      expect(refreshed).toHaveBeenCalledWith(
        expect.objectContaining({ publicKey: KEY, connectionId: id, requestId: retry }),
      );
      if (action === 'no reply') {
        vi.advanceTimersByTime(60_000);
        expect(wakeRequest).toBe(retry);
        pool.updateToken(id, 'too late', expires, LETSMESH, retry);
        expect(clients).toHaveLength(before);
        expect(pool.getTokenInfo(id)?.token).toBe('short');
        return;
      }
      pool.updateToken(id, 'renewed', expires, LETSMESH, retry);
      expect(clients).toHaveLength(before + 1);
      expect(pool.getTokenInfo(id)?.token).toBe('renewed');
      clients.at(-1)!.handlers.get('close')?.();
      expect(pool.getStatus(id)).toBe('error');
      vi.advanceTimersByTime(60_000);
      expect(wakeRequest).toBe(retry);
    },
  );

  it('reissues an unanswered wake request after a cached refusal without displacing Observer', () => {
    const id = rejectCachedWakeLogin('chat');
    const missed = wakeRequest;
    const temporary = startObserver();
    vi.advanceTimersByTime(15_000);
    expect(wakeRequest).not.toBe(missed);
    expect(temporary.end).not.toHaveBeenCalled();
    pool.updateToken(id, 'fresh', Date.now() + 3_600_000, LETSMESH, wakeRequest);
    expect(temporary.end).not.toHaveBeenCalled();
    expect(clients.at(-1)).toBe(temporary);
    expect(pool.getStatus(id)).toBe('connected');
  });

  it.each(['chat', 'feed'] as const)(
    'recovers %s from a rapid drop after a fresh CONNACK',
    (role) => {
      const id = rejectCachedWakeLogin(role);
      const expires = Date.now() + 3_600_000;
      pool.updateToken(id, 'fresh', expires, LETSMESH, wakeRequest);
      const fresh = clients.at(-1)!;
      accept(fresh);
      vi.advanceTimersByTime(100);
      fresh.handlers.get('close')?.();
      expect(pool.getObserverState().retryingServers).toEqual([LETSMESH]);
      vi.advanceTimersByTime(500);
      pool.updateToken(id, 'retry', expires, LETSMESH, wakeRequest);
      expect(clients).toHaveLength(6);
      accept(clients.at(-1)!);
      expect(pool.getObserverState().sharedServers).toEqual([LETSMESH]);
      expect(pool.getStatus(id)).toBe('connected');
    },
  );

  it.each(['refusal', 'transport'])('ignores a delayed retry after exhaustion by %s', (reason) => {
    const id = beginCachedWakeLogin('feed');
    clients.at(-1)!.handlers.get('close')?.();
    vi.advanceTimersByTime(500 + 15_000);
    expect(clients).toHaveLength(5);
    const last = clients.at(-1)!;
    if (reason === 'refusal') refuseLogin(last);
    else last.handlers.get('close')?.();
    expect(pool.getStatus(id)).toBe('error');
    const replacement = startObserver();
    pool.updateToken(id, 'late', Date.now() + 3_600_000, LETSMESH, wakeRequest);
    expect(pool.getTokenInfo(id)?.token).toBe('token');
    expect(clients).toHaveLength(6);
    expect(replacement.end).not.toHaveBeenCalled();
  });

  it('reclaiming a refused slot preserves the remaining retry budget', () => {
    const id = beginCachedWakeLogin('chat', 2);
    clients.at(-1)!.handlers.get('close')?.();
    vi.advanceTimersByTime(500 + 15_000);
    refuseLogin(clients.at(-1)!);
    expect(pool.getStatus(id)).toBe('error');
    pool.updateToken(id, 'late', Date.now() + 3_600_000, LETSMESH, wakeRequest);
    expect(pool.getStatus(id)).toBe('connecting');
    clients.at(-1)!.handlers.get('close')?.();
    expect(pool.getObserverState().retryingServers).toEqual([LETSMESH]);
    vi.advanceTimersToNextTimer();
    vi.advanceTimersToNextTimer();
    expect(pool.getStatus(id)).toBe('connecting');
    clients.at(-1)!.handlers.get('close')?.();
    expect(pool.getStatus(id)).toBe('error');
  });

  it('normal backoff survives a late wake reply after a cached login succeeded', () => {
    const id = beginCachedWakeLogin('feed');
    const cached = clients.at(-1)!;
    accept(cached);
    vi.advanceTimersByTime(10_000);
    cached.handlers.get('close')?.();
    pool.updateToken(id, 'late', Date.now() + 3_600_000, LETSMESH, wakeRequest);
    expect(pool.getStatus(id)).toBe('disconnected');
    expect(clients).toHaveLength(4);
    expect(pool.getObserverState().retryingServers).toEqual([LETSMESH]);
  });

  it.each(['chat', 'feed'] as const)(
    'recovers a refused fresh %s login without interrupting Observer during backoff',
    (role) => {
      const id = rejectCachedWakeLogin(role);
      const refused = wakeRequest;
      const expires = Date.now() + 3_600_000;
      pool.updateToken(id, 'fresh', expires, LETSMESH, refused);
      refuseLogin(clients.at(-1)!);
      const observer = startObserver();
      pool.updateToken(id, 'duplicate', expires, LETSMESH, refused);
      pool.updateToken(id, 'unsolicited', expires, LETSMESH);
      expect(pool.getTokenInfo(id)?.token).toBe('fresh');
      vi.advanceTimersByTime(14_999);
      expect(wakeRequest).toBe(refused);
      expect(pool.getStatus(id)).toBe('error');
      vi.advanceTimersByTime(1);
      expect(wakeRequest).not.toBe(refused);
      expect(observer.end).not.toHaveBeenCalled();
      pool.updateToken(id, 'retry', expires, LETSMESH, wakeRequest);
      expect(observer.end).not.toHaveBeenCalled();
      expect(clients.at(-1)).toBe(observer);
      expect(pool.getStatus(id)).toBe('connected');
      expect(pool.getObserverState().sharedServers).toEqual([LETSMESH]);
      observer.handlers.get('close')?.();
      expect(pool.getStatus(id)).toBe('error');
    },
  );

  it('stops after the last fresh login is refused', () => {
    const id = rejectCachedWakeLogin('feed');
    const expires = Date.now() + 3_600_000;
    pool.updateToken(id, 'fresh', expires, LETSMESH, wakeRequest);
    refuseLogin(clients.at(-1)!);
    pool.handlePowerSuspend();
    pool.handlePowerResume();
    expect(pool.getStatus(id)).toBe('error');
    const refused = wakeRequest;
    vi.advanceTimersByTime(15_000);
    expect(wakeRequest).not.toBe(refused);
    const last = wakeRequest;
    pool.updateToken(id, 'retry', expires, LETSMESH, last);
    refuseLogin(clients.at(-1)!);
    vi.advanceTimersByTime(60_000);
    expect(pool.getStatus(id)).toBe('error');
    expect(wakeRequest).toBe(last);
    expect(clients).toHaveLength(6);
  });

  it.each(['signing', 'connecting', 'refused'])(
    'retires a pending chat login when changing radios while %s, even on the next wake',
    (phase) => {
      const id = rejectCachedWakeLogin('chat');
      if (phase !== 'signing') {
        pool.updateToken(id, 'fresh', Date.now() + 3_600_000, LETSMESH, wakeRequest);
      }
      if (phase === 'refused') refuseLogin(clients.at(-1)!);
      const stale = wakeRequest;
      const before = clients.length;
      pool.setObserver({ ...CONFIG, publicKey: OTHER_KEY });
      pool.handlePowerSuspend();
      pool.handlePowerResume();
      vi.advanceTimersByTime(30_000);
      expect(wakeRequest).toBe(stale);
      expect(clients).toHaveLength(before);
      expect(pool.getConnectionIds()).not.toContain(id);
    },
  );

  it.each(['chat', 'feed'] as const)(
    'cancels a scheduled %s retry on disconnect or replacement',
    (role) => {
      const id = rejectCachedWakeLogin(role);
      pool.updateToken(id, 'fresh', Date.now() + 3_600_000, LETSMESH, wakeRequest);
      refuseLogin(clients.at(-1)!);
      const refused = wakeRequest;
      if (role === 'chat') pool.disconnect(id);
      else pool.connect(id, settings(MESHMAPPER), { role, publishOnly: true });
      vi.advanceTimersByTime(15_000);
      expect(wakeRequest).toBe(refused);
    },
  );

  it('keeps Observer connected when the renderer never answers the retry after a refusal', () => {
    const id = rejectCachedWakeLogin('feed');
    const expires = Date.now() + 3_600_000;
    pool.updateToken(id, 'fresh', expires, LETSMESH, wakeRequest);
    expect(clients).toHaveLength(5);
    refuseLogin(clients.at(-1)!);
    expect(pool.getStatus(id)).toBe('error');
    const observer = startObserver();
    pool.updateToken(id, 'again', expires, LETSMESH, wakeRequest);
    for (let i = 0; i < 3; i++) {
      vi.advanceTimersByTime(30_000);
      observer.handlers.get('packetreceive')?.({ cmd: 'pingresp' });
    }
    expect(clients).toHaveLength(6);
    expect(observer.end).not.toHaveBeenCalled();
  });

  it.each([
    ['chat', 'ECONNRESET'],
    ['chat', 'EAI_AGAIN'],
    ['feed', 'EPIPE'],
    ['feed', 3], // MQTT broker temporarily unavailable
    ['feed', null],
  ] as const)('retries a dropped fresh %s login before CONNACK (%s)', (role, code) => {
    const id = rejectCachedWakeLogin(role);
    const expires = Date.now() + 3_600_000;
    pool.updateToken(id, 'fresh', expires, LETSMESH, wakeRequest);
    const fresh = clients.at(-1)!;
    if (code !== null)
      fresh.handlers.get('error')?.(Object.assign(new Error('unavailable'), { code }));
    fresh.handlers.get('close')?.();
    expect(pool.getObserverState().retryingServers).toEqual([LETSMESH]);
    const firstRequest = wakeRequest;
    vi.advanceTimersByTime(500);
    expect(wakeRequest).not.toBe(firstRequest);
    pool.updateToken(id, 'retry', expires, LETSMESH, wakeRequest);
    const retried = clients.at(-1)!;
    expect(retried).not.toBe(fresh);
    accept(retried);
    expect(pool.getStatus(id)).toBe('connected');
    expect(pool.getObserverState().sharedServers).toEqual([LETSMESH]);
    expect(clients).toHaveLength(6);
  });

  it('releases the manual login if the broker refuses a transport retry', () => {
    const id = rejectCachedWakeLogin('feed');
    const expires = Date.now() + 3_600_000;
    pool.updateToken(id, 'fresh', expires, LETSMESH, wakeRequest);
    clients.at(-1)!.handlers.get('close')?.();
    vi.advanceTimersByTime(500);
    pool.updateToken(id, 'retry', expires, LETSMESH, wakeRequest);
    const retry = clients.at(-1)!;
    refuseLogin(retry);
    expect(pool.getStatus(id)).toBe('error');
    expect(pool.getObserverState().sharedServers).toBeUndefined();
    expect(statuses(startObserver())).toEqual(['online']);
  });

  it.each(['disconnect', 'replace', 'radio change'])(
    'does not restart a stale wake login after %s',
    (action) => {
      const id = rejectCachedWakeLogin('chat');
      if (action === 'disconnect') pool.disconnect(id);
      if (action === 'replace') {
        pool.connect(id, settings(LETSMESH, { maxRetries: 1 }), { role: 'chat' });
        clients.at(-1)!.handlers.get('close')?.();
        vi.advanceTimersByTime(5_000);
        clients.at(-1)!.handlers.get('close')?.();
      }
      if (action === 'radio change') pool.setObserver({ ...CONFIG, publicKey: OTHER_KEY });
      const before = clients.length;
      pool.updateToken(id, 'late', Date.now() + 3_600_000, LETSMESH, wakeRequest);
      expect(clients).toHaveLength(before);
    },
  );

  it('restores only the manual feed when Observer is disabled before a late refresh', () => {
    const id = rejectCachedWakeLogin('feed');
    pool.setObserver(null);
    pool.updateToken(id, 'fresh', Date.now() + 3_600_000, LETSMESH, wakeRequest);
    expect(clients).toHaveLength(5);
    const manual = clients.at(-1)!;
    accept(manual);
    pool.publishPacketLog({ origin: 'Base', publicKey: KEY, snr: 1, rssi: -90, rawHex: FRAME });
    expect(sent(manual).map(([topic]) => topic)).toEqual([`meshcore/SEA/${KEY}/packets`]);
    expect(pool.getObserverState().active).toBe(false);
  });

  it('does not start another login during a radio change between error and close', () => {
    const id = beginCachedWakeLogin('chat');
    const cached = clients.at(-1)!;
    cached.handlers.get('error')?.(new Error('Connection refused'));
    pool.setObserver({ ...CONFIG, publicKey: OTHER_KEY });
    pool.updateToken(id, 'fresh', Date.now() + 3_600_000, LETSMESH, wakeRequest);
    expect(clients).toHaveLength(4);
  });

  it('applies a wake refresh arriving between the cached login error and socket close', () => {
    const id = beginCachedWakeLogin('chat');
    const expires = Date.now() + 3_600_000;
    const cached = clients.at(-1)!;
    cached.handlers.get('error')?.(new Error('Connection refused'));
    pool.updateToken(id, 'fresh', expires, LETSMESH, wakeRequest);
    cached.handlers.get('close')?.();
    expect(clients).toHaveLength(5);
    accept(clients.at(-1)!);
    expect(pool.getChatStatus()).toBe('connected');
  });

  it.each(['stable', 'disabled'])('keeps manual retries after a %s handoff', (mode) => {
    const id = MESHCORE_MQTT_CHAT_CONNECTION_ID;
    pool.connect(id, settings(LETSMESH, { maxRetries: 1 }), { role: 'chat' });
    clients[0].handlers.get('close')?.();
    vi.advanceTimersByTime(5_000);
    clients.at(-1)!.handlers.get('close')?.();
    startObserver();
    pool.handlePowerSuspend();
    pool.handlePowerResume();
    const manual = clients.at(-1)!;
    if (mode === 'stable') {
      accept(manual);
      vi.advanceTimersByTime(60_000);
    } else {
      pool.setObserver(null);
    }
    manual.handlers.get('close')?.();
    vi.advanceTimersByTime(5_000);
    expect(pool.getStatus(id)).toBe('connecting');
    expect(clients).toHaveLength(5);
  });

  it.each(['observer first', 'chat first'])(
    'rejects a competing login without sharing an unverified session (%s)',
    (order) => {
      const chat = () => {
        pool.connect(MESHCORE_MQTT_CHAT_CONNECTION_ID, settings(LETSMESH, { tlsInsecure: true }), {
          role: 'chat',
        });
      };
      if (order === 'observer first') {
        startObserver();
        expect(chat).toThrow(/already connected/);
      } else {
        chat();
        accept(clients[0]);
        expect(() => startObserver()).toThrow(/already connected/);
        expect(clients[0].publish).not.toHaveBeenCalled();
      }
      expect(pool.getObserverState().sharedServers).toBeUndefined();
      expect(clients).toHaveLength(1);
    },
  );

  it('does not wake a failed unverified login alongside the verified observer', () => {
    pool.connect(
      MESHCORE_MQTT_CHAT_CONNECTION_ID,
      settings(LETSMESH, { tlsInsecure: true, maxRetries: 1 }),
      { role: 'chat' },
    );
    clients[0].handlers.get('close')?.();
    vi.advanceTimersByTime(5_000);
    clients.at(-1)!.handlers.get('close')?.();
    expect(pool.getChatStatus()).toBe('error');
    startObserver();
    pool.handlePowerSuspend();
    pool.handlePowerResume();
    expect(pool.getChatStatus()).toBe('error');
    expect(clients).toHaveLength(4);
    accept(clients.at(-1)!);
    expect(pool.getObserverState().servers[LETSMESH]).toBe('connected');
  });

  it.each([
    ['port', { port: 8443 }],
    ['transport', { useWebSocket: false }],
    ['path', { wsPath: '/mqtt' }],
    ['TLS', { tlsEnabled: false }],
  ] as const)('never shares with custom chat on the same host with different %s', (_, fields) => {
    const chatId = MESHCORE_MQTT_CHAT_CONNECTION_ID;
    const custom = settings(LETSMESH, { ...fields, maxRetries: 1 });
    const observer = startObserver();
    pool.connect(chatId, custom, { role: 'chat' });
    expect(observer.end).not.toHaveBeenCalled();
    clients.at(-1)!.handlers.get('close')?.();
    vi.advanceTimersByTime(5_000);
    clients.at(-1)!.handlers.get('close')?.();
    expect(pool.getChatStatus()).toBe('error');

    pool.handlePowerSuspend();
    pool.handlePowerResume();
    expect(pool.getConnectionIds()).toContain(LETSMESH_ID);
    const resumed = clients.slice(3);
    expect(resumed).toHaveLength(2);
    for (const client of resumed) accept(client);
    expect(pool.getObserverState().sharedServers).toBeUndefined();
    pool.publishPacketLog({ origin: 'Base', publicKey: KEY, snr: 1, rssi: -90, rawHex: FRAME });
    const dedicated = resumed.find((client) => client.options.will);
    const chat = resumed.find((client) => !client.options.will);
    expect(chat?.publish).not.toHaveBeenCalled();
    expect(dedicated?.publish).toHaveBeenCalledTimes(2);
  });

  it('keeps an observer-owned session in retryingServers even when a peer feed is in terminal error', () => {
    pool.setObserver({ ...CONFIG, servers: [LETSMESH] });
    pool.connect('feed-1', settings(LETSMESH, { maxRetries: 1 }), {
      role: 'feed',
      publishOnly: true,
    });
    // Exhaust the manual feed so it stays in the pool with status === 'error'.
    clients[0].handlers.get('close')?.();
    vi.advanceTimersByTime(5_000);
    clients.at(-1)!.handlers.get('close')?.();
    expect(pool.getStatus('feed-1')).toBe('error');
    // The observer must see a free broker immediately, not wait for its own error retry timer.
    expect(pool.getObserverState().servers[LETSMESH]).toBe('disconnected');
    expect(pool.getObserverState().retryingServers).toBeUndefined();

    // Open an observer-owned session alongside the terminal peer, then drop it into backoff.
    pool.connect(LETSMESH_ID, settings(LETSMESH, { maxRetries: 5 }), {
      role: 'feed',
      publishOnly: true,
    });
    const observerClient = clients.at(-1)!;
    accept(observerClient);
    observerClient.handlers.get('close')?.();

    expect(pool.getObserverState()).toMatchObject({
      servers: { [LETSMESH]: 'disconnected' },
      retryingServers: [LETSMESH],
    });
    expect(pool.getObserverState().sharedServers).toBeUndefined();
    pool.handlePowerSuspend();
    pool.handlePowerResume();
    expect(pool.getStatus('feed-1')).toBe('error');
    expect(clients).toHaveLength(4);
  });
});
