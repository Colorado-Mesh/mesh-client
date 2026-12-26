// @vitest-environment node
import * as mqtt from 'mqtt';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { MQTTSettings } from '../renderer/lib/types';
import { computeMqttExponentialReconnectDelayMs } from '../shared/mqttReconnectSchedule';
import {
  MESHCOM_MQTT_CONNECTION_STABLE_THRESHOLD_MS,
  MESHCORE_MQTT_CONNECTION_STABLE_THRESHOLD_MS,
  MeshcoreMqttAdapter,
} from './meshcore-mqtt-adapter';
import {
  MQTT_MAX_PACKET_BYTES,
  MQTT_PACKET_TOO_LARGE_ERROR_CODE,
  MQTT_WEBSOCKET_PACKET_TOO_LARGE_ERROR_CODE,
} from './mqtt-packet-limits';

vi.mock('mqtt', () => {
  const makeClient = () => ({
    on: vi.fn(),
    end: vi.fn(),
    removeAllListeners: vi.fn(),
    connected: false,
    publish: vi.fn(),
    subscribe: vi.fn(),
    reschedulePing: vi.fn(),
    options: {},
  });
  return { connect: vi.fn(() => makeClient()) };
});

const BASE_SETTINGS: MQTTSettings = {
  server: 'broker.example.com',
  port: 8883,
  username: 'user',
  password: 'token',
  topicPrefix: 'msh',
  autoLaunch: false,
  mqttTransportProtocol: 'meshcore',
};

interface AdapterPrivate {
  status: string;
  lastSettings: MQTTSettings | null;
  pendingReconnect: boolean;
  retryCount: number;
  lastConnected: number | null;
  _doConnect: (s: MQTTSettings) => void;
}

/** Force private state so we can test timer scheduling without a full connect. */
function seedConnected(adapter: MeshcoreMqttAdapter, expiresAt: number): void {
  const a = adapter as unknown as AdapterPrivate;
  a.status = 'connected';
  a.lastSettings = { ...BASE_SETTINGS, tokenExpiresAt: expiresAt };
}

describe('MeshcoreMqttAdapter — topicPrefix wildcards', () => {
  let adapter: MeshcoreMqttAdapter;
  const onError = vi.fn();
  const onStatus = vi.fn();

  beforeEach(async () => {
    const mqtt = await import('mqtt');
    vi.mocked(mqtt.connect).mockClear();
    adapter = new MeshcoreMqttAdapter();
    adapter.on('error', onError);
    adapter.on('status', onStatus);
    onError.mockClear();
    onStatus.mockClear();
  });

  afterEach(() => {
    adapter.disconnect();
  });

  it.each(['meshcore/+', 'meshcore/#', 'meshcore/DEN/#'])(
    'rejects topicPrefix %s before creating a client',
    async (topicPrefix) => {
      const mqtt = await import('mqtt');
      adapter.connect({ ...BASE_SETTINGS, topicPrefix });
      expect(mqtt.connect).not.toHaveBeenCalled();
      expect(onError).toHaveBeenCalledWith(expect.stringContaining('wildcard'));
      expect(onStatus).toHaveBeenCalledWith('error');
    },
  );
});

describe('MeshcoreMqttAdapter — PING logging', () => {
  let adapter: MeshcoreMqttAdapter;

  beforeEach(async () => {
    const mqtt = await import('mqtt');
    vi.mocked(mqtt.connect).mockClear();
    adapter = new MeshcoreMqttAdapter();
    adapter.on('error', () => {});
  });

  afterEach(() => {
    adapter.disconnect();
    vi.restoreAllMocks();
  });

  const lastHandler = (
    client: { on: ReturnType<typeof vi.fn> },
    name: string,
  ): ((packet: { cmd: string }) => void) => {
    const hits = client.on.mock.calls.filter((c: unknown[]) => c[0] === name);
    return hits[hits.length - 1]?.[1] as (packet: { cmd: string }) => void;
  };

  it('logs PINGREQ and PINGRESP only once per connection', async () => {
    const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});
    const mqttMod = await import('mqtt');
    adapter.connect({ ...BASE_SETTINGS });
    const client = vi.mocked(mqttMod.connect).mock.results.at(-1)!.value as {
      on: ReturnType<typeof vi.fn>;
    };
    const onSend = lastHandler(client, 'packetsend');
    const onReceive = lastHandler(client, 'packetreceive');

    onSend({ cmd: 'pingreq' });
    onSend({ cmd: 'pingreq' });
    onSend({ cmd: 'pingreq' });
    onReceive({ cmd: 'pingresp' });
    onReceive({ cmd: 'pingresp' });

    const reqLogs = debugSpy.mock.calls.filter((c) => String(c[0]).includes('PINGREQ'));
    const respLogs = debugSpy.mock.calls.filter((c) => String(c[0]).includes('PINGRESP'));
    expect(reqLogs).toHaveLength(1);
    expect(respLogs).toHaveLength(1);
  });

  it('re-logs PINGREQ once after a reconnect (flags reset)', async () => {
    const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});
    const mqttMod = await import('mqtt');

    adapter.connect({ ...BASE_SETTINGS });
    let client = vi.mocked(mqttMod.connect).mock.results.at(-1)!.value as {
      on: ReturnType<typeof vi.fn>;
    };
    lastHandler(client, 'packetsend')({ cmd: 'pingreq' });
    lastHandler(client, 'packetsend')({ cmd: 'pingreq' });

    adapter.disconnect();
    adapter.connect({ ...BASE_SETTINGS });
    client = vi.mocked(mqttMod.connect).mock.results.at(-1)!.value as {
      on: ReturnType<typeof vi.fn>;
    };
    lastHandler(client, 'packetsend')({ cmd: 'pingreq' });

    const reqLogs = debugSpy.mock.calls.filter((c) => String(c[0]).includes('PINGREQ'));
    expect(reqLogs).toHaveLength(2);
  });

  it('uses the MeshCom MQTT log prefix when constructed for MeshCom', () => {
    const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});
    const meshcomAdapter = new MeshcoreMqttAdapter('meshcom');
    meshcomAdapter.on('error', () => {});
    try {
      meshcomAdapter.connect({ ...BASE_SETTINGS });
      const prefixes = debugSpy.mock.calls.map((c) => String(c[0]));
      expect(prefixes.some((line) => line.startsWith('[MeshCom MQTT] connect start'))).toBe(true);
      expect(prefixes.some((line) => line.startsWith('[MeshCore MQTT]'))).toBe(false);
    } finally {
      meshcomAdapter.disconnect();
    }
  });
});

describe('MeshcoreMqttAdapter — stale client isolation', () => {
  let adapter: MeshcoreMqttAdapter;

  interface AdapterPacketPrivate {
    lastPacketReceivedAt: number;
  }

  const makeClient = () => ({
    on: vi.fn(),
    end: vi.fn(),
    removeAllListeners: vi.fn(),
    connected: false,
    publish: vi.fn(),
    subscribe: vi.fn(),
    reschedulePing: vi.fn(),
    options: {},
    stream: {},
  });

  const lastHandler = (
    client: { on: ReturnType<typeof vi.fn> },
    name: string,
  ): ((packet: { cmd: string }) => void) => {
    const hits = client.on.mock.calls.filter((c: unknown[]) => c[0] === name);
    return hits[hits.length - 1]?.[1] as (packet: { cmd: string }) => void;
  };

  beforeEach(async () => {
    const mqtt = await import('mqtt');
    vi.mocked(mqtt.connect).mockClear();
    adapter = new MeshcoreMqttAdapter();
    adapter.on('error', () => {});
  });

  afterEach(() => {
    adapter.disconnect();
    vi.restoreAllMocks();
  });

  it('ignores packet events from a client that is no longer this.client', async () => {
    const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});
    const mqttMod = await import('mqtt');
    const first = makeClient();
    const second = makeClient();
    vi.mocked(mqttMod.connect)
      .mockImplementationOnce(() => first as never)
      .mockImplementationOnce(() => second as never);

    adapter.connect({ ...BASE_SETTINGS });
    // Reconnect: connect() force-ends `first` and installs `second` as this.client.
    adapter.connect({ ...BASE_SETTINGS });

    const priv = adapter as unknown as AdapterPacketPrivate;
    priv.lastPacketReceivedAt = 0;

    // Stale `first` client emits after it was replaced — must be ignored entirely.
    lastHandler(first, 'packetreceive')({ cmd: 'pingresp' });
    lastHandler(first, 'packetsend')({ cmd: 'pingreq' });
    expect(priv.lastPacketReceivedAt).toBe(0);
    expect(debugSpy.mock.calls.filter((c) => String(c[0]).includes('PINGRESP'))).toHaveLength(0);
    expect(debugSpy.mock.calls.filter((c) => String(c[0]).includes('PINGREQ'))).toHaveLength(0);

    // Live `second` client still updates state and consumes the first-ping logs.
    lastHandler(second, 'packetreceive')({ cmd: 'pingresp' });
    lastHandler(second, 'packetsend')({ cmd: 'pingreq' });
    expect(priv.lastPacketReceivedAt).toBeGreaterThan(0);
    expect(debugSpy.mock.calls.filter((c) => String(c[0]).includes('PINGRESP'))).toHaveLength(1);
    expect(debugSpy.mock.calls.filter((c) => String(c[0]).includes('PINGREQ'))).toHaveLength(1);
  });
});

describe('MeshcoreMqttAdapter — clientId', () => {
  let adapter: MeshcoreMqttAdapter;

  beforeEach(async () => {
    const mqtt = await import('mqtt');
    vi.mocked(mqtt.connect).mockClear();
    adapter = new MeshcoreMqttAdapter();
    adapter.on('error', () => {});
  });

  afterEach(() => {
    adapter.disconnect();
  });

  it('uses username as clientId if it matches v1_ pattern', async () => {
    const mqtt = await import('mqtt');
    const v1Username = `v1_${'A'.repeat(64)}`;
    adapter.connect({ ...BASE_SETTINGS, username: v1Username });
    expect(mqtt.connect).toHaveBeenCalledWith(expect.objectContaining({ clientId: v1Username }));
  });

  it('uses provided clientId when username does not match v1_ pattern', async () => {
    const mqtt = await import('mqtt');
    const stableId = 'meshcore-mqtt-abcdef0123456789';
    adapter.connect({ ...BASE_SETTINGS, username: 'normal-user', clientId: stableId });
    const call = vi.mocked(mqtt.connect).mock.calls[vi.mocked(mqtt.connect).mock.calls.length - 1];
    const opts = call[0] as mqtt.IClientOptions;
    expect(opts.clientId).toBe(stableId);
  });

  it('reuses the same clientId on reconnect when provided', async () => {
    const mqtt = await import('mqtt');
    const stableId = 'meshcore-mqtt-fedcba9876543210';
    adapter.connect({ ...BASE_SETTINGS, clientId: stableId });
    adapter.disconnect();
    adapter.connect({ ...BASE_SETTINGS, clientId: stableId });
    const calls = vi.mocked(mqtt.connect).mock.calls;
    expect((calls[calls.length - 1][0] as mqtt.IClientOptions).clientId).toBe(stableId);
    expect((calls[0][0] as mqtt.IClientOptions).clientId).toBe(stableId);
  });

  it('limits the mqtt parser and WebSocket message size', async () => {
    const mqtt = await import('mqtt');
    adapter.connect({ ...BASE_SETTINGS, useWebSocket: true, port: 443 });

    const call = vi.mocked(mqtt.connect).mock.calls.at(-1)!;
    const opts = call[0] as unknown as mqtt.IClientOptions & {
      maximumPacketSize: number;
      wsOptions: { maxPayload: number };
    };
    expect(opts.maximumPacketSize).toBe(MQTT_MAX_PACKET_BYTES);
    expect(opts.wsOptions.maxPayload).toBe(MQTT_MAX_PACKET_BYTES);
  });

  it('honors tlsInsecure on WebSocket port 443', async () => {
    const mqtt = await import('mqtt');
    adapter.connect({ ...BASE_SETTINGS, useWebSocket: true, port: 443, tlsInsecure: true });
    const opts = vi.mocked(mqtt.connect).mock.calls.at(-1)![0] as mqtt.IClientOptions;
    expect(opts.rejectUnauthorized).toBe(false);
  });
});

describe('MeshcoreMqttAdapter — subscribe timer session guard', () => {
  let adapter: MeshcoreMqttAdapter;

  beforeEach(async () => {
    vi.useFakeTimers();
    const mqtt = await import('mqtt');
    vi.mocked(mqtt.connect).mockClear();
    adapter = new MeshcoreMqttAdapter();
    adapter.on('error', () => {});
  });

  afterEach(() => {
    adapter.disconnect();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const lastHandler = (
    client: { on: ReturnType<typeof vi.fn> },
    event: string,
  ): ((...args: unknown[]) => void) => {
    const hits = client.on.mock.calls.filter((c: unknown[]) => c[0] === event);
    const handler = hits[hits.length - 1]?.[1];
    if (typeof handler !== 'function') throw new Error(`no ${event} handler`);
    return handler as (...args: unknown[]) => void;
  };

  it('does not subscribe a replacement broker session with the stale prefix', async () => {
    const mqttMod = await import('mqtt');
    adapter.connect({ ...BASE_SETTINGS, topicPrefix: 'old' });
    const first = vi.mocked(mqttMod.connect).mock.results.at(-1)!.value as {
      on: ReturnType<typeof vi.fn>;
      subscribe: ReturnType<typeof vi.fn>;
    };
    lastHandler(first, 'connect')();

    adapter.connect({ ...BASE_SETTINGS, topicPrefix: 'new' });
    const second = vi.mocked(mqttMod.connect).mock.results.at(-1)!.value as {
      on: ReturnType<typeof vi.fn>;
      subscribe: ReturnType<typeof vi.fn>;
    };
    lastHandler(second, 'connect')();

    vi.advanceTimersByTime(500);

    expect(first.subscribe).not.toHaveBeenCalled();
    expect(second.subscribe).toHaveBeenCalledTimes(1);
    expect(second.subscribe).toHaveBeenCalledWith('new/#', expect.any(Function));
    expect(second.subscribe).not.toHaveBeenCalledWith('old/#', expect.any(Function));
  });
});

describe('MeshcoreMqttAdapter — oversized MQTT packets', () => {
  let adapter: MeshcoreMqttAdapter;

  beforeEach(async () => {
    vi.useFakeTimers();
    const mqtt = await import('mqtt');
    vi.mocked(mqtt.connect).mockClear();
    adapter = new MeshcoreMqttAdapter();
    adapter.on('error', () => {});
  });

  afterEach(() => {
    adapter.disconnect();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  function latestClient(): {
    on: ReturnType<typeof vi.fn>;
    end: ReturnType<typeof vi.fn>;
  } {
    const result = vi.mocked(mqtt.connect).mock.results.at(-1);
    if (!result) throw new Error('mqtt.connect not called');
    return result.value as {
      on: ReturnType<typeof vi.fn>;
      end: ReturnType<typeof vi.fn>;
    };
  }

  function latestHandler(client: { on: ReturnType<typeof vi.fn> }, event: string) {
    const hit = client.on.mock.calls.filter((call: unknown[]) => call[0] === event).at(-1);
    if (typeof hit?.[1] !== 'function') throw new Error(`no ${event} handler`);
    return hit[1] as (...args: unknown[]) => void;
  }

  it.each([MQTT_PACKET_TOO_LARGE_ERROR_CODE, MQTT_WEBSOCKET_PACKET_TOO_LARGE_ERROR_CODE])(
    'force-ends and permanently stops reconnecting after %s',
    (code) => {
      adapter.connect({ ...BASE_SETTINGS });
      const client = latestClient();
      client.end.mockClear();
      const oversized = Object.assign(new Error('oversized packet'), {
        code,
      });

      latestHandler(client, 'error')(oversized);

      expect(client.end).toHaveBeenCalledWith(true);
      expect(adapter.getStatus()).toBe('error');
      expect(adapter.getSettings()).toBeNull();

      latestHandler(client, 'close')();
      vi.advanceTimersByTime(10 * 60 * 1000);
      adapter.handlePowerResume();
      expect(vi.mocked(mqtt.connect)).toHaveBeenCalledTimes(1);
    },
  );

  it('rejects an oversized message before copying a string payload', () => {
    adapter.connect({ ...BASE_SETTINGS });
    const client = latestClient();
    client.end.mockClear();

    latestHandler(client, 'message')('msh/test', 'x'.repeat(MQTT_MAX_PACKET_BYTES + 1));

    expect(client.end).toHaveBeenCalledWith(true);
    expect(adapter.getStatus()).toBe('error');
  });
});

describe('MeshcoreMqttAdapter — token refresh', () => {
  let adapter: MeshcoreMqttAdapter;

  beforeEach(() => {
    vi.useFakeTimers();
    adapter = new MeshcoreMqttAdapter();
  });

  afterEach(() => {
    adapter.disconnect();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  describe('scheduleTokenRefresh via updateToken', () => {
    async function connackAfterProactiveUpdate(expiresAt: number): Promise<void> {
      const mqttMod = await import('mqtt');
      seedConnected(adapter, expiresAt);
      adapter.updateToken('new-token', expiresAt);
      const client = vi.mocked(mqttMod.connect).mock.results.at(-1)!.value as {
        on: ReturnType<typeof vi.fn>;
      };
      const connectHits = client.on.mock.calls.filter((c: unknown[]) => c[0] === 'connect');
      const connectFn = connectHits[connectHits.length - 1]?.[1] as () => void;
      connectFn();
    }

    it('emits EVENT_PROACTIVE_TOKEN_REFRESH after the grace-period offset', async () => {
      // Use 30-min expiry so grace-period logic is the binding constraint,
      // not the 54-min PROACTIVE_REFRESH_MS cap.
      const TOKEN_GRACE_PERIOD_MS = 5 * 60 * 1000;
      const expiresInMs = 30 * 60 * 1000;
      const scheduleMs = expiresInMs - TOKEN_GRACE_PERIOD_MS; // 25 min
      const expiresAt = Date.now() + expiresInMs;

      const handler = vi.fn();
      adapter.on(MeshcoreMqttAdapter.EVENT_PROACTIVE_TOKEN_REFRESH, handler);
      await connackAfterProactiveUpdate(expiresAt);

      expect(handler).not.toHaveBeenCalled();

      vi.advanceTimersByTime(scheduleMs - 1);
      expect(handler).not.toHaveBeenCalled();

      vi.advanceTimersByTime(2);
      expect(handler).toHaveBeenCalledOnce();
      expect(handler).toHaveBeenCalledWith(BASE_SETTINGS.server);
    });

    it('caps schedule at PROACTIVE_REFRESH_MS (54 min) for long-lived tokens', async () => {
      const PROACTIVE_REFRESH_MS = 54 * 60 * 1000;
      const expiresAt = Date.now() + 24 * 60 * 60 * 1000; // 24 h from now

      const handler = vi.fn();
      adapter.on(MeshcoreMqttAdapter.EVENT_PROACTIVE_TOKEN_REFRESH, handler);
      await connackAfterProactiveUpdate(expiresAt);

      vi.advanceTimersByTime(PROACTIVE_REFRESH_MS - 1);
      expect(handler).not.toHaveBeenCalled();

      vi.advanceTimersByTime(2);
      expect(handler).toHaveBeenCalledOnce();
    });

    it('does not schedule when token is already within grace period', async () => {
      const expiresAt = Date.now() + 4 * 60 * 1000; // 4 min — inside 5-min grace

      const handler = vi.fn();
      adapter.on(MeshcoreMqttAdapter.EVENT_PROACTIVE_TOKEN_REFRESH, handler);
      await connackAfterProactiveUpdate(expiresAt);

      vi.advanceTimersByTime(10 * 60 * 1000);
      expect(handler).not.toHaveBeenCalled();
    });

    it('ignores a refresh aimed at a different broker', () => {
      const expiresAt = Date.now() + 30 * 60 * 1000;
      seedConnected(adapter, expiresAt);

      adapter.updateToken('wrong-broker-token', expiresAt, 'other.example.com');
      expect(adapter.getSettings()?.password).toBe(BASE_SETTINGS.password);
      expect(adapter.getSettings()?.tokenExpiresAt).toBe(expiresAt);

      adapter.updateToken('right-broker-token', expiresAt, BASE_SETTINGS.server);
      expect(adapter.getSettings()?.password).toBe('right-broker-token');
    });

    it('does not schedule when not connected', () => {
      const expiresAt = Date.now() + 60 * 60 * 1000;

      const handler = vi.fn();
      adapter.on(MeshcoreMqttAdapter.EVENT_PROACTIVE_TOKEN_REFRESH, handler);
      adapter.updateToken('token', expiresAt);

      vi.advanceTimersByTime(60 * 60 * 1000);
      expect(handler).not.toHaveBeenCalled();
    });
  });

  describe('disconnect() clears pending token timer', () => {
    it('cancels the refresh timer so the event never fires', async () => {
      const expiresAt = Date.now() + 60 * 60 * 1000;
      const mqttMod = await import('mqtt');
      const handler = vi.fn();
      adapter.on(MeshcoreMqttAdapter.EVENT_PROACTIVE_TOKEN_REFRESH, handler);

      seedConnected(adapter, expiresAt);
      adapter.updateToken('token', expiresAt);
      const client = vi.mocked(mqttMod.connect).mock.results.at(-1)!.value as {
        on: ReturnType<typeof vi.fn>;
      };
      const connectHits = client.on.mock.calls.filter((c: unknown[]) => c[0] === 'connect');
      (connectHits[connectHits.length - 1]?.[1] as () => void)();

      adapter.disconnect();

      vi.advanceTimersByTime(60 * 60 * 1000);
      expect(handler).not.toHaveBeenCalled();
    });
  });

  describe('JWT reconnect backoff', () => {
    it('defers token refresh until exponential delay elapses', async () => {
      vi.spyOn(Math, 'random').mockReturnValue(0);
      const mqttMod = await import('mqtt');
      const onToken = vi.fn();
      adapter.on(MeshcoreMqttAdapter.EVENT_TOKEN_REFRESH_NEEDED, onToken);

      const v1Username = `v1_${'A'.repeat(64)}`;
      const expiresAt = Date.now() + 60 * 60 * 1000;
      adapter.connect({
        ...BASE_SETTINGS,
        username: v1Username,
        tokenExpiresAt: expiresAt,
      });

      const client = vi.mocked(mqttMod.connect).mock.results.at(-1)!.value as {
        on: ReturnType<typeof vi.fn>;
      };
      const connectHits = client.on.mock.calls.filter((c: unknown[]) => c[0] === 'connect');
      const connectFn = connectHits[connectHits.length - 1]?.[1] as () => void;
      connectFn();

      expect(adapter.getStatus()).toBe('connected');

      const closeHits = client.on.mock.calls.filter((c: unknown[]) => c[0] === 'close');
      const closeFn = closeHits[closeHits.length - 1]?.[1] as () => void;
      closeFn();

      expect(onToken).not.toHaveBeenCalled();
      vi.advanceTimersByTime(60_000 - 1);
      expect(onToken).not.toHaveBeenCalled();
      vi.advanceTimersByTime(2);
      expect(onToken).toHaveBeenCalledTimes(1);
    });
  });

  describe('retry budget after a stable session', () => {
    async function connectJwt(maxRetries: number) {
      const mqttMod = await import('mqtt');
      const expiresAt = Date.now() + 60 * 60 * 1000;
      adapter.on(MeshcoreMqttAdapter.EVENT_TOKEN_REFRESH_NEEDED, () => {
        adapter.updateToken('fresh-token', expiresAt);
      });
      adapter.on('error', () => {});
      adapter.connect({
        ...BASE_SETTINGS,
        username: `v1_${'A'.repeat(64)}`,
        tokenExpiresAt: expiresAt,
        maxRetries,
      });
      const lastHandler = (event: string) => {
        const client = vi.mocked(mqttMod.connect).mock.results.at(-1)!.value as {
          on: ReturnType<typeof vi.fn>;
        };
        const hits = client.on.mock.calls.filter((c: unknown[]) => c[0] === event);
        return hits[hits.length - 1]?.[1] as () => void;
      };
      return {
        connack: () => {
          lastHandler('connect')();
        },
        close: () => {
          lastHandler('close')();
        },
      };
    }

    it('escalates attempts when reconnects close before CONNACK', async () => {
      vi.spyOn(Math, 'random').mockReturnValue(0);
      const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const session = await connectJwt(3);

      session.connack();
      vi.advanceTimersByTime(60_000);
      session.close();

      for (let attempt = 1; attempt <= 3; attempt++) {
        vi.advanceTimersByTime(computeMqttExponentialReconnectDelayMs(attempt));
        expect(adapter.getStatus()).toBe('connecting');
        session.close();
      }

      const attempts = debugSpy.mock.calls
        .map((c) => String(c[0]))
        .filter((line) => line.startsWith('[MeshCore MQTT] close:'))
        .map((line) => /attempt=(\d+)\//.exec(line)?.[1]);
      expect(attempts).toEqual(['1', '2', '3']);
      expect(adapter.getStatus()).toBe('error');
    });

    it('resets the budget after a genuinely stable reconnected session', async () => {
      vi.spyOn(Math, 'random').mockReturnValue(0);
      const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const session = await connectJwt(3);

      session.connack();
      vi.advanceTimersByTime(60_000);
      session.close();
      vi.advanceTimersByTime(computeMqttExponentialReconnectDelayMs(1));
      session.close();
      vi.advanceTimersByTime(computeMqttExponentialReconnectDelayMs(2));
      session.connack();
      vi.advanceTimersByTime(MESHCORE_MQTT_CONNECTION_STABLE_THRESHOLD_MS);
      session.close();

      const attempts = debugSpy.mock.calls
        .map((c) => String(c[0]))
        .filter((line) => line.startsWith('[MeshCore MQTT] close:'))
        .map((line) => /attempt=(\d+)\//.exec(line)?.[1]);
      expect(attempts).toEqual(['1', '2', '1']);
    });

    it('keeps escalating after a short 5-minute session instead of resetting the budget', async () => {
      vi.spyOn(Math, 'random').mockReturnValue(0);
      const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const session = await connectJwt(12);

      session.connack();
      vi.advanceTimersByTime(60_000);
      session.close();
      vi.advanceTimersByTime(computeMqttExponentialReconnectDelayMs(1));
      session.connack();
      vi.advanceTimersByTime(5 * 60_000);
      session.close();

      const attempts = debugSpy.mock.calls
        .map((c) => String(c[0]))
        .filter((line) => line.startsWith('[MeshCore MQTT] close:'))
        .map((line) => /attempt=(\d+)\//.exec(line)?.[1]);
      expect(attempts).toEqual(['1', '2']);
    });

    it('resets the MeshCom retry budget after the 30-second stable-session threshold', async () => {
      adapter.disconnect();
      adapter = new MeshcoreMqttAdapter('meshcom');
      adapter.on('error', () => {});
      vi.spyOn(Math, 'random').mockReturnValue(0);
      const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const session = await connectJwt(3);

      session.connack();
      vi.advanceTimersByTime(60_000);
      session.close();
      vi.advanceTimersByTime(computeMqttExponentialReconnectDelayMs(1));
      session.connack();
      expect(MESHCOM_MQTT_CONNECTION_STABLE_THRESHOLD_MS).toBe(30_000);
      vi.advanceTimersByTime(60_000);
      session.close();

      const attempts = debugSpy.mock.calls
        .map((c) => String(c[0]))
        .filter((line) => line.startsWith('[MeshCom MQTT] close:'))
        .map((line) => /attempt=(\d+)\//.exec(line)?.[1]);
      expect(attempts).toEqual(['1', '1']);
    });

    it('warns only on the first JWT reconnect attempt and debugs later attempts', async () => {
      vi.spyOn(Math, 'random').mockReturnValue(0);
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});
      const session = await connectJwt(5);

      session.connack();
      session.close();
      vi.advanceTimersByTime(computeMqttExponentialReconnectDelayMs(1));
      session.close();

      expect(
        warnSpy.mock.calls.filter((c) => String(c[0]).includes('mcL0237 [MeshCore MQTT]')),
      ).toHaveLength(1);
      expect(
        debugSpy.mock.calls.filter(
          (c) =>
            String(c[0]).includes('JWT broker: waiting') && String(c[0]).includes('attempt 2/5'),
        ),
      ).toHaveLength(1);
    });

    it('surfaces an error and stops retries after three rapid post-CONNACK closes', async () => {
      vi.spyOn(Math, 'random').mockReturnValue(0);
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const errors: string[] = [];
      adapter.on('error', (msg: string) => {
        errors.push(msg);
      });
      const session = await connectJwt(12);

      // First two immediate drops after CONNACK still schedule backoff retries.
      session.connack();
      vi.advanceTimersByTime(200);
      session.close();
      expect(adapter.getStatus()).toBe('disconnected');
      expect(errors).toEqual([]);

      vi.advanceTimersByTime(computeMqttExponentialReconnectDelayMs(1));
      session.connack();
      vi.advanceTimersByTime(200);
      session.close();
      expect(adapter.getStatus()).toBe('disconnected');
      expect(errors).toEqual([]);

      // Third consecutive immediate drop after CONNACK surfaces an error instead of hiding in backoff.
      vi.advanceTimersByTime(computeMqttExponentialReconnectDelayMs(2));
      session.connack();
      vi.advanceTimersByTime(200);
      session.close();
      expect(adapter.getStatus()).toBe('error');
      expect(errors).toEqual([
        expect.stringMatching(/^Broker closed the connection right after connecting/i),
      ]);
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('mcL1668'));
    });

    it('clears lastConnected on disconnect/replacement so pre-CONNACK closes are not counted as rapid drops', async () => {
      vi.spyOn(Math, 'random').mockReturnValue(0);
      const session = await connectJwt(12);
      session.connack();
      vi.advanceTimersByTime(200);

      // Replace the connection via connect() (calls disconnect() -> detachClient()).
      const replacement = await connectJwt(12);
      // Close before CONNACK within 5s of the previous session's CONNACK.
      vi.advanceTimersByTime(200);
      replacement.close();
      expect(adapter.getStatus()).toBe('disconnected');

      // Two genuine rapid drops still stay below the 3-drop threshold because the pre-CONNACK close did not count.
      vi.advanceTimersByTime(computeMqttExponentialReconnectDelayMs(1));
      replacement.connack();
      vi.advanceTimersByTime(200);
      replacement.close();
      expect(adapter.getStatus()).toBe('disconnected');

      vi.advanceTimersByTime(computeMqttExponentialReconnectDelayMs(2));
      replacement.connack();
      vi.advanceTimersByTime(200);
      replacement.close();
      expect(adapter.getStatus()).toBe('disconnected');
    });

    it('clears lastConnected on handlePowerResume so a pre-CONNACK close does not count as a rapid drop', async () => {
      vi.spyOn(Math, 'random').mockReturnValue(0);
      const session = await connectJwt(12);
      session.connack();
      vi.advanceTimersByTime(200);

      // Power resume clears lastConnected; a pre-CONNACK close within 5s must not increment the streak.
      adapter.handlePowerResume();
      const mqttMod = await import('mqtt');
      const wakeClient = vi.mocked(mqttMod.connect).mock.results.at(-1)!.value as {
        on: ReturnType<typeof vi.fn>;
      };
      const wakeClose = wakeClient.on.mock.calls.filter((c: unknown[]) => c[0] === 'close').at(-1);
      (wakeClose?.[1] as (() => void) | undefined)?.();
      expect(adapter.getStatus()).toBe('disconnected');

      // Two subsequent genuine rapid drops still stay below the 3-drop threshold.
      vi.advanceTimersByTime(computeMqttExponentialReconnectDelayMs(1));
      session.connack();
      vi.advanceTimersByTime(200);
      session.close();
      expect(adapter.getStatus()).toBe('disconnected');

      vi.advanceTimersByTime(computeMqttExponentialReconnectDelayMs(2));
      session.connack();
      vi.advanceTimersByTime(200);
      session.close();
      expect(adapter.getStatus()).toBe('disconnected');
    });

    it('clears rapidPostConnectDrops streak on handlePowerResume', async () => {
      vi.spyOn(Math, 'random').mockReturnValue(0);
      const session = await connectJwt(12);

      // Accumulate two rapid post-CONNACK drops before power resume.
      session.connack();
      vi.advanceTimersByTime(200);
      session.close();
      vi.advanceTimersByTime(computeMqttExponentialReconnectDelayMs(1));
      session.connack();
      vi.advanceTimersByTime(200);
      session.close();
      expect(adapter.getStatus()).toBe('disconnected');

      // Power resume resets the streak so a single post-wake rapid drop does not hit the 3-drop error.
      adapter.handlePowerResume();
      session.connack();
      vi.advanceTimersByTime(200);
      session.close();
      expect(adapter.getStatus()).toBe('disconnected');
    });

    it('resets rapid post-CONNACK drop counter after a non-rapid session', async () => {
      vi.spyOn(Math, 'random').mockReturnValue(0);
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const session = await connectJwt(5);

      session.connack();
      vi.advanceTimersByTime(200);
      session.close();
      expect(adapter.getStatus()).toBe('disconnected');

      vi.advanceTimersByTime(computeMqttExponentialReconnectDelayMs(1));
      session.connack();
      vi.advanceTimersByTime(200);
      session.close();
      expect(adapter.getStatus()).toBe('disconnected');

      // Reconnected session stays open > 5s before closing, clearing the rapid-drop streak.
      vi.advanceTimersByTime(computeMqttExponentialReconnectDelayMs(2));
      session.connack();
      vi.advanceTimersByTime(10_000);
      session.close();
      expect(adapter.getStatus()).toBe('disconnected');

      // A later single rapid drop does not immediately error.
      vi.advanceTimersByTime(computeMqttExponentialReconnectDelayMs(3));
      session.connack();
      vi.advanceTimersByTime(200);
      session.close();
      expect(adapter.getStatus()).toBe('disconnected');
    });
  });

  describe('transient client errors', () => {
    async function emitClientError(message: string, code?: string) {
      const mqttMod = await import('mqtt');
      const onError = vi.fn();
      adapter.on('error', onError);
      adapter.connect({ ...BASE_SETTINGS, tokenExpiresAt: Date.now() + 60 * 60 * 1000 });
      const client = vi.mocked(mqttMod.connect).mock.results.at(-1)!.value as {
        on: ReturnType<typeof vi.fn>;
      };
      const errorHits = client.on.mock.calls.filter((c: unknown[]) => c[0] === 'error');
      const errorFn = errorHits[errorHits.length - 1]?.[1] as (
        err: Error & { code?: string },
      ) => void;
      const err = Object.assign(new Error(message), code ? { code } : {});
      errorFn(err);
      return onError;
    }

    it('demotes Keepalive timeout to warn (mcL1518), not error', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const onError = await emitClientError('Keepalive timeout');
      expect(warnSpy).toHaveBeenCalledWith(
        'mcL1518 [MeshCore MQTT] Connection timeout (will reconnect):',
        'Keepalive timeout',
      );
      expect(errorSpy.mock.calls.some((c) => String(c[0]).includes('mcL0234'))).toBe(false);
      expect(onError).not.toHaveBeenCalled();
    });

    it('demotes connack timeout to warn (mcL1518)', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const onError = await emitClientError('connack timeout');
      expect(warnSpy).toHaveBeenCalledWith(
        'mcL1518 [MeshCore MQTT] Connection timeout (will reconnect):',
        'connack timeout',
      );
      expect(errorSpy.mock.calls.some((c) => String(c[0]).includes('mcL0234'))).toBe(false);
      expect(onError).not.toHaveBeenCalled();
    });

    it('demotes coded network errors to warn (mcL1519)', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const onError = await emitClientError('read ETIMEDOUT', 'ETIMEDOUT');
      expect(warnSpy).toHaveBeenCalledWith(
        'mcL1519 [MeshCore MQTT] Network error (will reconnect):',
        'read ETIMEDOUT',
      );
      expect(errorSpy.mock.calls.some((c) => String(c[0]).includes('mcL0234'))).toBe(false);
      expect(onError).not.toHaveBeenCalled();
    });

    it('keeps non-transient failures as error (mcL0234)', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const onError = await emitClientError('Not authorized');
      expect(onError).toHaveBeenCalledWith('Not authorized');
      expect(errorSpy).toHaveBeenCalledWith(
        'mcL0234 [MeshCore MQTT] client error',
        'Not authorized',
      );
      expect(warnSpy.mock.calls.some((c) => /mcL151[89]/.test(String(c[0])))).toBe(false);
    });

    it('warns with pool context on initial drop and demotes repeated backoff timeouts to debug', async () => {
      vi.spyOn(Math, 'random').mockReturnValue(0);
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});
      const mqttMod = await import('mqtt');
      adapter.disconnect();
      adapter = new MeshcoreMqttAdapter('meshcore', {
        connectionId: 'observer:coloradomesh',
        role: 'feed',
      });
      const expiresAt = Date.now() + 60 * 60 * 1000;
      adapter.on(MeshcoreMqttAdapter.EVENT_TOKEN_REFRESH_NEEDED, () => {
        adapter.updateToken('fresh-token', expiresAt + 60_000, BASE_SETTINGS.server);
      });
      adapter.connect({ ...BASE_SETTINGS, tokenExpiresAt: expiresAt });

      const lastHandlers = () => {
        const client = vi.mocked(mqttMod.connect).mock.results.at(-1)!.value as {
          on: ReturnType<typeof vi.fn>;
        };
        const get = (name: string) =>
          client.on.mock.calls.filter((c: unknown[]) => c[0] === name).at(-1)?.[1] as (
            ...args: unknown[]
          ) => void;
        return {
          connect: get('connect'),
          error: get('error'),
          close: get('close'),
        };
      };

      // Initial failure warns once for timeout (mcL1518) and once for backoff attempt 1 (mcL0237).
      let h = lastHandlers();
      h.error(new Error('connack timeout'));
      h.close();
      expect(warnSpy).toHaveBeenCalledWith(
        'mcL1518 [MeshCore MQTT] [feed:observer:coloradomesh] Connection timeout (will reconnect):',
        'connack timeout',
      );
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining(
          'mcL0237 [MeshCore MQTT] [feed:observer:coloradomesh] JWT broker: waiting 60000ms before token refresh (attempt 1/',
        ),
      );

      // Subsequent backoff attempt stays at debug instead of flooding default logs.
      warnSpy.mockClear();
      debugSpy.mockClear();
      vi.advanceTimersByTime(60_000);
      h = lastHandlers();
      h.error(new Error('connack timeout'));
      h.close();
      expect(warnSpy).not.toHaveBeenCalled();
      expect(debugSpy).toHaveBeenCalledWith(
        '[MeshCore MQTT] [feed:observer:coloradomesh] Connection timeout (will reconnect, retry 1):',
        'connack timeout',
      );
      expect(debugSpy).toHaveBeenCalledWith(
        expect.stringContaining(
          '[MeshCore MQTT] [feed:observer:coloradomesh] JWT broker: waiting 120000ms before token refresh (attempt 2/',
        ),
      );

      // After a stable session (>= 10 min for MeshCore), a new timeout warns again even though retryCount was > 0.
      warnSpy.mockClear();
      vi.advanceTimersByTime(120_000);
      h = lastHandlers();
      h.connect();
      vi.advanceTimersByTime(MESHCORE_MQTT_CONNECTION_STABLE_THRESHOLD_MS + 1_000);
      h.error(new Error('Keepalive timeout'));
      h.close();
      expect(warnSpy).toHaveBeenCalledWith(
        'mcL1518 [MeshCore MQTT] [feed:observer:coloradomesh] Connection timeout (will reconnect):',
        'Keepalive timeout',
      );
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining(
          'mcL0237 [MeshCore MQTT] [feed:observer:coloradomesh] JWT broker: waiting 60000ms before token refresh (attempt 1/',
        ),
      );
    });

    it('warns on initial non-JWT drop (mcL1519/mcL0239) and demotes retries to debug', async () => {
      vi.spyOn(Math, 'random').mockReturnValue(0);
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});
      const mqttMod = await import('mqtt');
      adapter.connect({ ...BASE_SETTINGS });

      const lastHandlers = () => {
        const client = vi.mocked(mqttMod.connect).mock.results.at(-1)!.value as {
          on: ReturnType<typeof vi.fn>;
        };
        const get = (name: string) =>
          client.on.mock.calls.filter((c: unknown[]) => c[0] === name).at(-1)?.[1] as (
            ...args: unknown[]
          ) => void;
        return { error: get('error'), close: get('close') };
      };

      const err = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
      let h = lastHandlers();
      h.error(err);
      h.close();
      expect(warnSpy).toHaveBeenCalledWith(
        'mcL1519 [MeshCore MQTT] Network error (will reconnect):',
        'read ECONNRESET',
      );
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('mcL0239 [MeshCore MQTT] Reconnecting in 500ms (attempt 1/'),
      );

      warnSpy.mockClear();
      debugSpy.mockClear();
      vi.advanceTimersByTime(500);
      h = lastHandlers();
      h.error(err);
      h.close();
      expect(warnSpy).not.toHaveBeenCalled();
      expect(debugSpy).toHaveBeenCalledWith(
        '[MeshCore MQTT] Network error (will reconnect, retry 1):',
        'read ECONNRESET',
      );
      expect(debugSpy).toHaveBeenCalledWith(
        expect.stringContaining('[MeshCore MQTT] Reconnecting in 120000ms (attempt 2/'),
      );
    });

    it('logs the final transient error at warn (mcL1670) when retries are exhausted', async () => {
      vi.spyOn(Math, 'random').mockReturnValue(0);
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      vi.spyOn(console, 'debug').mockImplementation(() => {});
      const onError = vi.fn();
      adapter.on('error', onError);
      const mqttMod = await import('mqtt');
      adapter.connect({ ...BASE_SETTINGS, maxRetries: 2 });

      const lastHandlers = () => {
        const client = vi.mocked(mqttMod.connect).mock.results.at(-1)!.value as {
          on: ReturnType<typeof vi.fn>;
        };
        const get = (name: string) =>
          client.on.mock.calls.filter((c: unknown[]) => c[0] === name).at(-1)?.[1] as (
            ...args: unknown[]
          ) => void;
        return { error: get('error'), close: get('close') };
      };

      // Attempt 1 fails with connack timeout; attempt 2 fails with ETIMEDOUT; retry 3 exhausts maxRetries.
      let h = lastHandlers();
      h.error(new Error('connack timeout'));
      h.close();
      vi.advanceTimersByTime(500);
      h = lastHandlers();
      h.error(Object.assign(new Error('read ETIMEDOUT'), { code: 'ETIMEDOUT' }));
      h.close();
      warnSpy.mockClear();
      vi.advanceTimersByTime(120_000);
      h = lastHandlers();
      h.error(new Error('Keepalive timeout'));
      h.close();

      expect(warnSpy).toHaveBeenCalledWith(
        'mcL1670 [MeshCore MQTT] Connection lost after 2 reconnect attempts (last error: Keepalive timeout)',
      );
      expect(onError).toHaveBeenCalledWith('Connection lost after 2 reconnect attempts');
    });
  });

  describe('connack timeout during connect', () => {
    it('schedules JWT token refresh after error then close while status is disconnected', async () => {
      vi.spyOn(Math, 'random').mockReturnValue(0);
      const mqttMod = await import('mqtt');
      const onToken = vi.fn();
      adapter.on(MeshcoreMqttAdapter.EVENT_TOKEN_REFRESH_NEEDED, onToken);
      adapter.on('error', () => {});

      const v1Username = `v1_${'A'.repeat(64)}`;
      const expiresAt = Date.now() + 60 * 60 * 1000;
      adapter.connect({
        ...BASE_SETTINGS,
        username: v1Username,
        tokenExpiresAt: expiresAt,
      });

      const client = vi.mocked(mqttMod.connect).mock.results.at(-1)!.value as {
        on: ReturnType<typeof vi.fn>;
      };
      expect(adapter.getStatus()).toBe('connecting');

      const errorHits = client.on.mock.calls.filter((c: unknown[]) => c[0] === 'error');
      const errorFn = errorHits[errorHits.length - 1]?.[1] as (err: Error) => void;
      errorFn(new Error('connack timeout'));
      expect(adapter.getStatus()).toBe('disconnected');

      const closeHits = client.on.mock.calls.filter((c: unknown[]) => c[0] === 'close');
      const closeFn = closeHits[closeHits.length - 1]?.[1] as () => void;
      closeFn();

      expect(onToken).not.toHaveBeenCalled();
      vi.advanceTimersByTime(60_000 - 1);
      expect(onToken).not.toHaveBeenCalled();
      vi.advanceTimersByTime(2);
      expect(onToken).toHaveBeenCalledTimes(1);
    });

    it('does not schedule reconnect after intentional disconnect()', async () => {
      vi.spyOn(Math, 'random').mockReturnValue(0);
      const mqttMod = await import('mqtt');
      const onToken = vi.fn();
      adapter.on(MeshcoreMqttAdapter.EVENT_TOKEN_REFRESH_NEEDED, onToken);

      const expiresAt = Date.now() + 60 * 60 * 1000;
      adapter.connect({ ...BASE_SETTINGS, tokenExpiresAt: expiresAt });

      const client = vi.mocked(mqttMod.connect).mock.results.at(-1)!.value as {
        on: ReturnType<typeof vi.fn>;
      };
      const closeHits = client.on.mock.calls.filter((c: unknown[]) => c[0] === 'close');
      const closeFn = closeHits[closeHits.length - 1]?.[1] as () => void;

      adapter.disconnect();
      closeFn();

      vi.advanceTimersByTime(120_000);
      expect(onToken).not.toHaveBeenCalled();
    });
  });

  describe('updateToken with pendingReconnect', () => {
    it('clears pendingReconnect and calls _doConnect', () => {
      const expiresAt = Date.now() + 60 * 60 * 1000;
      const a = adapter as unknown as AdapterPrivate;
      a.pendingReconnect = true;
      a.lastSettings = { ...BASE_SETTINGS, tokenExpiresAt: expiresAt };

      const doConnectSpy = vi.spyOn(adapter as unknown as AdapterPrivate, '_doConnect');

      adapter.updateToken('fresh-token', expiresAt);

      expect(a.pendingReconnect).toBe(false);
      expect(doConnectSpy).toHaveBeenCalledOnce();
    });

    it('does not call _doConnect when disconnected and pendingReconnect is false', () => {
      const expiresAt = Date.now() + 60 * 60 * 1000;
      const a = adapter as unknown as AdapterPrivate;
      a.lastSettings = { ...BASE_SETTINGS, tokenExpiresAt: expiresAt };

      const doConnectSpy = vi.spyOn(adapter as unknown as AdapterPrivate, '_doConnect');

      adapter.updateToken('token', expiresAt);

      expect(doConnectSpy).not.toHaveBeenCalled();
    });

    it('reconnects a connected session so the new JWT is sent at CONNECT', async () => {
      const mqttMod = await import('mqtt');
      const expiresAt = Date.now() + 60 * 60 * 1000;
      seedConnected(adapter, expiresAt);
      vi.mocked(mqttMod.connect).mockClear();

      adapter.updateToken('fresh-jwt', expiresAt + 60_000);

      expect(adapter.getSettings()?.password).toBe('fresh-jwt');
      expect(adapter.getStatus()).toBe('connecting');
      expect(mqttMod.connect).toHaveBeenCalledOnce();
      const opts = vi.mocked(mqttMod.connect).mock.calls.at(-1)?.[0] as { password?: string };
      expect(opts.password).toBe('fresh-jwt');
    });

    async function connectAndConnack(expiresAt: number) {
      const mqttMod = await import('mqtt');
      adapter.connect({
        ...BASE_SETTINGS,
        username: `v1_${'A'.repeat(64)}`,
        tokenExpiresAt: expiresAt,
      });
      const client = vi.mocked(mqttMod.connect).mock.results.at(-1)!.value as {
        on: ReturnType<typeof vi.fn>;
      };
      const connectHits = client.on.mock.calls.filter((c: unknown[]) => c[0] === 'connect');
      (connectHits[connectHits.length - 1]?.[1] as () => void)();
      return mqttMod;
    }

    it('resets retryCount on JWT reconnect after a stable session and clears lastConnected', async () => {
      const expiresAt = Date.now() + 60 * 60 * 1000;
      const mqttMod = await connectAndConnack(expiresAt);
      const priv = adapter as unknown as AdapterPrivate;
      priv.retryCount = 2;
      expect(priv.lastConnected).not.toBeNull();

      vi.advanceTimersByTime(MESHCORE_MQTT_CONNECTION_STABLE_THRESHOLD_MS);
      vi.mocked(mqttMod.connect).mockClear();
      adapter.updateToken('fresh-jwt', expiresAt + 60_000);

      expect(priv.retryCount).toBe(0);
      expect(priv.lastConnected).toBeNull();
      expect(adapter.getStatus()).toBe('connecting');
      expect(mqttMod.connect).toHaveBeenCalledOnce();
    });

    it('preserves retryCount on JWT reconnect when the prior session was unstable', async () => {
      const expiresAt = Date.now() + 60 * 60 * 1000;
      const mqttMod = await connectAndConnack(expiresAt);
      const priv = adapter as unknown as AdapterPrivate;
      priv.retryCount = 2;

      vi.advanceTimersByTime(MESHCORE_MQTT_CONNECTION_STABLE_THRESHOLD_MS - 1_000);
      vi.mocked(mqttMod.connect).mockClear();
      adapter.updateToken('fresh-jwt', expiresAt + 60_000);

      expect(priv.retryCount).toBe(2);
      expect(priv.lastConnected).toBeNull();
      expect(mqttMod.connect).toHaveBeenCalledOnce();
    });
  });
});

describe('MeshcoreMqttAdapter connectAck timeout keeps the close-handler retry', () => {
  let adapter: MeshcoreMqttAdapter;

  beforeEach(() => {
    vi.useFakeTimers();
    adapter = new MeshcoreMqttAdapter();
    adapter.on('error', () => {});
  });

  afterEach(() => {
    adapter.disconnect();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('updateToken on a connected JWT session retries one blackholed connect and then stops', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const mqttMod = await import('mqtt');
    vi.mocked(mqttMod.connect).mockImplementation(() => {
      const handlers = new Map<string, (() => void)[]>();
      const client = {
        on: vi.fn((event: string, fn: () => void) => {
          const list = handlers.get(event) ?? [];
          list.push(fn);
          handlers.set(event, list);
          return client;
        }),
        end: vi.fn(() => {
          queueMicrotask(() => {
            for (const fn of handlers.get('close') ?? []) fn();
          });
        }),
        removeAllListeners: vi.fn(),
        connected: false,
        publish: vi.fn(),
        subscribe: vi.fn(),
        reschedulePing: vi.fn(),
        options: { clientId: 'jwt-test' },
      };
      return client as never;
    });

    const expiresAt = Date.now() + 60 * 60 * 1000;
    const session = adapter as unknown as AdapterPrivate;
    session.status = 'connected';
    session.lastSettings = {
      ...BASE_SETTINGS,
      username: `v1_${'a'.repeat(64)}`,
      tokenExpiresAt: expiresAt,
      maxRetries: 1,
    };
    adapter.on(MeshcoreMqttAdapter.EVENT_TOKEN_REFRESH_NEEDED, () => {
      adapter.updateToken('fresh-token', expiresAt);
    });

    vi.mocked(mqttMod.connect).mockClear();
    adapter.updateToken('rotated-token', expiresAt);
    expect(vi.mocked(mqttMod.connect)).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(30_000);
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(60_000);
    await Promise.resolve();
    expect(vi.mocked(mqttMod.connect)).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(30_000);
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(120_000);
    await Promise.resolve();
    expect(vi.mocked(mqttMod.connect)).toHaveBeenCalledTimes(2);
    expect(adapter.getStatus()).toBe('error');
  });
});

describe('MeshcoreMqttAdapter power resume after a hidden-protocol disconnect', () => {
  let adapter: MeshcoreMqttAdapter;

  beforeEach(async () => {
    const mqtt = await import('mqtt');
    vi.mocked(mqtt.connect).mockClear();
    adapter = new MeshcoreMqttAdapter();
  });

  afterEach(() => {
    adapter.disconnect();
  });

  it('reconnects a connected session on power resume', async () => {
    const mqtt = await import('mqtt');
    const session = adapter as unknown as AdapterPrivate;
    session.status = 'connected';
    session.lastSettings = { ...BASE_SETTINGS };
    adapter.handlePowerResume();
    expect(mqtt.connect).toHaveBeenCalled();
  });

  it('keeps an already-connected session down across power resume after disconnect', async () => {
    const mqtt = await import('mqtt');
    const session = adapter as unknown as AdapterPrivate;
    session.status = 'connected';
    session.lastSettings = { ...BASE_SETTINGS };
    adapter.disconnect();
    vi.mocked(mqtt.connect).mockClear();
    adapter.handlePowerResume();
    expect(adapter.getStatus()).toBe('disconnected');
    expect(mqtt.connect).not.toHaveBeenCalled();
  });
});

describe('MeshcoreMqttAdapter link stats (Connection panel counters)', () => {
  let adapter: MeshcoreMqttAdapter;

  beforeEach(async () => {
    const mqtt = await import('mqtt');
    vi.mocked(mqtt.connect).mockClear();
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    adapter = new MeshcoreMqttAdapter();
  });

  afterEach(() => {
    adapter.disconnect();
    vi.restoreAllMocks();
  });

  const emitAll = (client: { on: ReturnType<typeof vi.fn> }, name: string, ...args: unknown[]) => {
    for (const call of client.on.mock.calls) {
      if (call[0] === name) (call[1] as (...a: unknown[]) => void)(...args);
    }
  };

  it('counts PUBLISH packets for the session and resets on a new connect', async () => {
    const mqttMod = await import('mqtt');
    adapter.connect({ ...BASE_SETTINGS });
    const client = vi.mocked(mqttMod.connect).mock.results.at(-1)!.value as {
      on: ReturnType<typeof vi.fn>;
    };
    emitAll(client, 'connect');
    emitAll(client, 'packetreceive', { cmd: 'publish' });
    emitAll(client, 'packetreceive', { cmd: 'pingresp' });
    emitAll(client, 'packetsend', { cmd: 'publish' });
    emitAll(client, 'packetsend', { cmd: 'publish' });
    expect(adapter.getLinkStats()).toMatchObject({ rxPublishes: 1, txPublishes: 2 });
    expect(adapter.getLinkStats().connectedAt).not.toBeNull();

    adapter.disconnect();
    expect(adapter.getLinkStats()).toMatchObject({ txPublishes: 2, connectedAt: null });
    adapter.connect({ ...BASE_SETTINGS });
    expect(adapter.getLinkStats()).toMatchObject({ rxPublishes: 0, txPublishes: 0 });
  });

  it('ignores packets from a replaced client', async () => {
    const mqttMod = await import('mqtt');
    adapter.connect({ ...BASE_SETTINGS });
    const stale = vi.mocked(mqttMod.connect).mock.results.at(-1)!.value as {
      on: ReturnType<typeof vi.fn>;
    };
    adapter.connect({ ...BASE_SETTINGS });
    emitAll(stale, 'packetreceive', { cmd: 'publish' });
    expect(adapter.getLinkStats().rxPublishes).toBe(0);
  });
});

describe('MeshcoreMqttAdapter log context', () => {
  let adapter: MeshcoreMqttAdapter;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetModules();
  });

  afterEach(() => {
    adapter.disconnect();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('keeps the [MeshCore MQTT] tag and appends pool role:connectionId context', () => {
    const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});
    adapter = new MeshcoreMqttAdapter('meshcore', { connectionId: 'feed-1', role: 'feed' });
    adapter.connect({ ...BASE_SETTINGS });
    expect(
      debugSpy.mock.calls.some((c) =>
        String(c[0]).startsWith('[MeshCore MQTT] [feed:feed-1] connect start'),
      ),
    ).toBe(true);
  });
});
