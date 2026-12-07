// @vitest-environment node
import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import { Mesh, Mqtt as MqttProto, Portnums } from '@meshtastic/protobufs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { MQTTSettings } from '../renderer/lib/types';
import { MAX_MESHTASTIC_MQTT_ENABLED_FEEDS } from '../shared/meshtasticMqttConnections';
import { MESHTASTIC_DEFAULT_PSK } from './meshtastic-mqtt-envelope';
import {
  type MeshtasticFeedErrorEvent,
  MeshtasticFeedPool,
  type MeshtasticFeedStatusEvent,
} from './meshtastic-mqtt-feed-pool';

const { ServiceEnvelopeSchema } = MqttProto;
const { DataSchema } = Mesh;
const { PortNum } = Portnums;

interface MockClient {
  handlers: Map<string, (...a: unknown[]) => void>;
  publish: ReturnType<typeof vi.fn>;
  subscribe: ReturnType<typeof vi.fn>;
  end: ReturnType<typeof vi.fn>;
  connected: boolean;
  on: (event: string, cb: (...a: unknown[]) => void) => MockClient;
}

const { clients, connectMock } = vi.hoisted(() => {
  const list: unknown[] = [];
  return {
    clients: list,
    connectMock: vi.fn((opts: unknown) => {
      const client = {
        opts,
        handlers: new Map<string, (...a: unknown[]) => void>(),
        publish: vi.fn(),
        subscribe: vi.fn(),
        end: vi.fn(),
        connected: false,
        on(event: string, cb: (...a: unknown[]) => void) {
          client.handlers.set(event, cb);
          return client;
        },
      };
      list.push(client);
      return client;
    }),
  };
});

vi.mock('mqtt', () => ({ connect: connectMock }));

const typedClients = clients as (MockClient & { opts: Record<string, unknown> })[];

const liam: MQTTSettings = {
  server: 'mqtt.meshtastic.liamcottle.net',
  port: 1883,
  username: 'uplink',
  password: 'uplink',
  topicPrefix: 'msh/US/',
  autoLaunch: false,
  tlsEnabled: false,
};

function emit(client: MockClient, event: string, ...args: unknown[]): void {
  client.handlers.get(event)?.(...args);
}

function connectClient(client: MockClient): void {
  client.connected = true;
  emit(client, 'connect');
}

function textArgs(overrides: Partial<Parameters<MeshtasticFeedPool['publishText']>[0]> = {}) {
  return {
    text: 'hello',
    from: 0x1234,
    channelName: 'LongFast',
    psk: MESHTASTIC_DEFAULT_PSK,
    publishJsonMirror: false,
    ...overrides,
  };
}

describe('MeshtasticFeedPool', () => {
  let pool: MeshtasticFeedPool;
  let statuses: MeshtasticFeedStatusEvent[];
  let errors: MeshtasticFeedErrorEvent[];

  beforeEach(() => {
    vi.useFakeTimers();
    clients.length = 0;
    connectMock.mockClear();
    pool = new MeshtasticFeedPool();
    statuses = [];
    errors = [];
    pool.on('status', (e: MeshtasticFeedStatusEvent) => statuses.push(e));
    pool.on('error', (e: MeshtasticFeedErrorEvent) => errors.push(e));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'debug').mockImplementation(() => {});
  });

  afterEach(() => {
    pool.disconnect();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('connects over plaintext TCP with the feed credentials and never subscribes', () => {
    pool.connect('feed-a', { ...liam, clientId: 'meshtastic-electron-aaaaaaaaaaaaaaaa' });
    expect(typedClients).toHaveLength(1);
    expect(typedClients[0].opts).toMatchObject({
      protocol: 'mqtt',
      host: 'mqtt.meshtastic.liamcottle.net',
      port: 1883,
      username: 'uplink',
      password: 'uplink',
      clientId: 'meshtastic-electron-aaaaaaaaaaaaaaaa',
      protocolVersion: 4,
      reconnectPeriod: 0,
    });
    connectClient(typedClients[0]);
    expect(pool.getStatus('feed-a')).toBe('connected');
    expect(pool.isAnyConnected()).toBe(true);
    expect(pool.getClientId('feed-a')).toBe('meshtastic-electron-aaaaaaaaaaaaaaaa');
    expect(typedClients[0].subscribe).not.toHaveBeenCalled();
    expect(statuses.map((s) => s.status)).toEqual(['connecting', 'connected']);
  });

  it('rejects the primary id and enforces the connected-feed cap', () => {
    expect(() => {
      pool.connect('primary', liam);
    }).toThrow(/primary/);
    for (let i = 0; i < MAX_MESHTASTIC_MQTT_ENABLED_FEEDS; i++) pool.connect(`f${i}`, liam);
    expect(() => {
      pool.connect('overflow', liam);
    }).toThrow(/limit/);
    // Reconnecting an existing feed does not count against the cap.
    expect(() => {
      pool.connect('f0', liam);
    }).not.toThrow();
  });

  it('publishes an encrypted envelope on the feed topic prefix and shares one packet id', () => {
    pool.connect('feed-a', liam);
    pool.connect('feed-b', { ...liam, topicPrefix: 'msh/EU_868/' });
    connectClient(typedClients[0]);
    connectClient(typedClients[1]);

    const result = pool.publishText(textArgs({ packetId: 0x42 }));
    expect(result).toEqual({ published: 2, packetId: 0x42 });

    const [topicA, payloadA] = typedClients[0].publish.mock.calls[0] as [string, Buffer];
    const [topicB] = typedClients[1].publish.mock.calls[0] as [string, Buffer];
    expect(topicA).toBe('msh/US/2/e/LongFast/!00001234');
    expect(topicB).toBe('msh/EU_868/2/e/LongFast/!00001234');
    const env = fromBinary(ServiceEnvelopeSchema, payloadA);
    expect(env.packet?.id).toBe(0x42);
    expect(env.packet?.payloadVariant.case).toBe('encrypted');
  });

  it('skips feeds that are not connected and reports zero when none are', () => {
    pool.connect('feed-a', liam);
    expect(pool.publishText(textArgs()).published).toBe(0);
    expect(typedClients[0].publish).not.toHaveBeenCalled();
  });

  it('never fans direct messages or directed waypoints out to feeds', () => {
    pool.connect('feed-a', liam, { publishJsonMirror: true });
    connectClient(typedClients[0]);

    const dm = pool.publishText(textArgs({ destination: 0x1234abcd, publishJsonMirror: true }));
    expect(dm.published).toBe(0);
    const wp = pool.publishWaypoint({
      ...textArgs(),
      to: 0x1234abcd,
      waypoint: { id: 5, latitudeI: 1, longitudeI: 2, name: 'wp' },
    });
    expect(wp.published).toBe(0);
    expect(typedClients[0].publish).not.toHaveBeenCalled();

    expect(pool.publishText(textArgs({ destination: 0xffffffff })).published).toBe(1);
    expect(typedClients[0].publish).toHaveBeenCalled();
  });

  it('only mirrors JSON when both the feed and the packet policy allow it', () => {
    pool.connect('feed-a', liam, { publishJsonMirror: true });
    pool.connect('feed-b', liam, { publishJsonMirror: false });
    connectClient(typedClients[0]);
    connectClient(typedClients[1]);

    pool.publishText(textArgs({ publishJsonMirror: false }));
    expect(typedClients[0].publish).toHaveBeenCalledTimes(1);

    pool.publishText(textArgs({ publishJsonMirror: true }));
    expect(typedClients[0].publish).toHaveBeenCalledTimes(3);
    expect(typedClients[0].publish.mock.calls[2][0]).toBe('msh/US/2/json/LongFast/!00001234');
    expect(typedClients[1].publish).toHaveBeenCalledTimes(2);
  });

  it('builds nodeinfo, position, and waypoint payloads', () => {
    pool.connect('feed-a', liam);
    connectClient(typedClients[0]);
    pool.publishNodeInfo({ ...textArgs(), longName: 'Alice', shortName: 'AL' });
    pool.publishPosition({ ...textArgs(), latitudeI: 1, longitudeI: 2 });
    pool.publishWaypoint({
      ...textArgs(),
      to: 0xffffffff,
      waypoint: { id: 5, latitudeI: 1, longitudeI: 2, name: 'wp' },
    });
    expect(typedClients[0].publish).toHaveBeenCalledTimes(3);
    for (const call of typedClients[0].publish.mock.calls) {
      const env = fromBinary(ServiceEnvelopeSchema, call[1] as Buffer);
      expect(env.packet?.to).toBe(0xffffffff);
    }
  });

  it('keeps the raw Data portnum recoverable (sanity check of the builder wiring)', () => {
    const data = toBinary(
      DataSchema,
      create(DataSchema, { portnum: PortNum.TEXT_MESSAGE_APP, payload: new Uint8Array([104]) }),
    );
    pool.connect('feed-a', liam);
    connectClient(typedClients[0]);
    expect(pool.publish({ ...textArgs(), to: 0xffffffff, dataBytes: data }).published).toBe(1);
  });

  it('isolates a throwing feed so others still publish, with a rate-limited warning', () => {
    pool.connect('feed-a', liam);
    pool.connect('feed-b', liam);
    connectClient(typedClients[0]);
    connectClient(typedClients[1]);
    typedClients[0].publish.mockImplementation(() => {
      throw new Error('boom');
    });
    expect(pool.publishText(textArgs()).published).toBe(1);
    pool.publishText(textArgs());
    const warns = vi
      .mocked(console.warn)
      .mock.calls.filter((c) => String(c[0]).includes('mcL1585'));
    expect(warns).toHaveLength(1);
    vi.advanceTimersByTime(61_000);
    pool.publishText(textArgs());
    expect(
      vi.mocked(console.warn).mock.calls.filter((c) => String(c[0]).includes('mcL1585')),
    ).toHaveLength(2);
  });

  it('reconnects with backoff after a close and gives up after the retry budget', () => {
    pool.connect('feed-a', { ...liam, maxRetries: 2 });
    connectClient(typedClients[0]);
    typedClients[0].connected = false;
    emit(typedClients[0], 'close');
    expect(pool.getStatus('feed-a')).toBe('disconnected');
    vi.advanceTimersByTime(60 * 60_000);
    expect(typedClients).toHaveLength(2);

    emit(typedClients[1], 'close');
    vi.advanceTimersByTime(60 * 60_000);
    expect(typedClients).toHaveLength(3);

    emit(typedClients[2], 'close');
    expect(pool.getStatus('feed-a')).toBe('error');
    expect(errors[0]?.error).toMatch(/Connection lost after 2 reconnect attempts/);
    vi.advanceTimersByTime(60 * 60_000);
    expect(typedClients).toHaveLength(3);
  });

  it('resets the retry budget after a successful reconnect', () => {
    pool.connect('feed-a', { ...liam, maxRetries: 1 });
    emit(typedClients[0], 'close');
    vi.advanceTimersByTime(60 * 60_000);
    connectClient(typedClients[1]);
    emit(typedClients[1], 'close');
    vi.advanceTimersByTime(60 * 60_000);
    expect(typedClients).toHaveLength(3);
    expect(pool.getStatus('feed-a')).not.toBe('error');
  });

  it('ignores events from a replaced client', () => {
    pool.connect('feed-a', liam);
    const stale = typedClients[0];
    pool.connect('feed-a', liam);
    connectClient(typedClients[1]);
    emit(stale, 'close');
    expect(pool.getStatus('feed-a')).toBe('connected');
    expect(typedClients).toHaveLength(2);
  });

  it('treats a non-transient error as fatal and a transient one as retryable', () => {
    pool.connect('feed-a', liam);
    emit(
      typedClients[0],
      'error',
      Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }),
    );
    expect(pool.getStatus('feed-a')).toBe('connecting');
    emit(typedClients[0], 'error', Object.assign(new Error('Not authorized'), { code: 5 }));
    expect(pool.getStatus('feed-a')).toBe('error');
    expect(errors[0]?.error).toBe('Not authorized');
  });

  it('fires the CONNACK watchdog and routes it through the retry path', () => {
    pool.connect('feed-a', liam);
    vi.advanceTimersByTime(12_001);
    expect(typedClients[0].end).toHaveBeenCalled();
  });

  it('disconnects one feed or all feeds', () => {
    pool.connect('feed-a', liam);
    pool.connect('feed-b', liam);
    pool.disconnect('feed-a');
    expect(pool.getStatus('feed-a')).toBe('disconnected');
    expect(typedClients[0].end).toHaveBeenCalled();
    pool.disconnect();
    expect(pool.connectedIds()).toEqual([]);
    // Closing a removed client must not schedule a reconnect.
    emit(typedClients[1], 'close');
    vi.advanceTimersByTime(60 * 60_000);
    expect(typedClients).toHaveLength(2);
  });

  it('suspends without reconnecting and resumes active feeds', () => {
    pool.connect('feed-a', liam);
    connectClient(typedClients[0]);
    pool.handlePowerSuspend();
    expect(pool.getStatus('feed-a')).toBe('disconnected');
    expect(typedClients[0].end).toHaveBeenCalled();
    vi.advanceTimersByTime(60 * 60_000);
    expect(typedClients).toHaveLength(1);
    pool.handlePowerResume();
    expect(typedClients).toHaveLength(2);
    connectClient(typedClients[1]);
    expect(pool.connectedIds()).toEqual(['feed-a']);
  });
});
