import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { MeshcoreObserverConfig, MeshcoreObserverState } from '@/shared/meshcoreObserver';

import { useMeshcoreMqttFeedStatusStore } from '../stores/meshcoreMqttFeedStatusStore';
import {
  type MeshcoreObserverRadioView,
  resetMeshcoreObserverStoreForTests,
  useMeshcoreObserverStore,
} from '../stores/meshcoreObserverStore';
import { setMeshcoreTcpOpenHopDeadAccepted } from './meshcore/meshcoreTcpInitBurst';
import {
  MESHCORE_OBSERVER_RETRY_MS,
  reconcileMeshcoreObserver,
  resetMeshcoreObserverEngineForTests,
  startMeshcoreObserver,
} from './meshcoreObserverEngine';
import { MESHCORE_OBSERVER_STORAGE_KEY } from './meshcoreObserverFlags';
import {
  type MeshcoreObserverSettings,
  saveMeshcoreObserverSettings,
} from './meshcoreObserverSettings';

const identity = vi.hoisted(() => ({
  read: vi.fn(),
  hasPrivateKey: vi.fn(),
  token: vi.fn(),
}));

vi.mock('./letsMeshJwt', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readMeshcoreIdentityAsync: identity.read,
  meshcoreIdentityHasPrivateKey: identity.hasPrivateKey,
  meshcoreIdentityHasFullKeyPair: identity.hasPrivateKey,
  generateLetsMeshAuthToken: identity.token,
}));

const KEY_BYTES = new Uint8Array(32).fill(0xab);
const KEY = 'AB'.repeat(32);
const LETSMESH = 'mqtt-us-v1.letsmesh.net';
const MESHMAPPER = 'mqtt.meshmapper.net';

const CHOSEN: MeshcoreObserverSettings = {
  enabled: true,
  topicPrefix: 'meshcore/DEN',
  analyzers: ['letsmesh-us', 'meshmapper'],
};

let linkClosed = false;

const RADIO: MeshcoreObserverRadioView = {
  status: 'configured',
  isLinkClosed: () => linkClosed,
  selfInfo: {
    name: 'Base',
    publicKey: KEY_BYTES,
    radioFreq: 910525,
    radioBw: 62500,
    radioSf: 7,
    radioCr: 5,
  },
  firmwareVersion: 'v1.12.0',
  manufacturerModel: 'Heltec V3',
  localStats: {
    batteryMilliVolts: 4100,
    uptimeSecs: 3600,
    queueLen: 0,
    noiseFloor: -118,
    lastRssi: -91,
    lastSnr: 6.25,
    txAirSecs: 12,
    rxAirSecs: 340,
    recv: 900,
    sent: 30,
    nSentFlood: 1,
    nSentDirect: 1,
    nRecvFlood: 1,
    nRecvDirect: 1,
    nRecvErrors: 2,
  },
};

/** What main answers; tests change it to stand in for sessions coming and going. */
let mainServers: MeshcoreObserverState['servers'];
let mainSharedServers: string[] = [];
let mainRetryingServers: string[] = [];
let emitError: (event: { error: string; protocol: 'meshcore'; connectionId?: string }) => void;

const mqtt = () => window.electronAPI.mqtt;
const setObserver = () => vi.mocked(mqtt().setMeshcoreObserver);
const connect = () => vi.mocked(mqtt().connect);
const phase = () => useMeshcoreObserverStore.getState().phase;
const failures = () => useMeshcoreObserverStore.getState().failures;

function lastConfig(): MeshcoreObserverConfig | null {
  return setObserver().mock.calls.at(-1)![0];
}

function radio(view: MeshcoreObserverRadioView | null): void {
  useMeshcoreObserverStore.setState({ radio: view });
}

describe('meshcoreObserverEngine', () => {
  let stop: (() => void) | null = null;

  beforeEach(() => {
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    localStorage.removeItem(MESHCORE_OBSERVER_STORAGE_KEY);
    resetMeshcoreObserverStoreForTests();
    resetMeshcoreObserverEngineForTests();
    useMeshcoreMqttFeedStatusStore.getState().reset();
    mainServers = {};
    mainSharedServers = [];
    mainRetryingServers = [];
    linkClosed = false;
    identity.read.mockReset().mockResolvedValue({
      public_key: Array.from(KEY_BYTES),
      private_key: Array.from(new Uint8Array(64).fill(1)),
    });
    identity.hasPrivateKey.mockReset().mockReturnValue(true);
    identity.token.mockReset().mockResolvedValue({ token: 'jwt', expiresAt: 1 });
    setObserver().mockReset().mockResolvedValue(undefined);
    connect().mockReset().mockResolvedValue(undefined);
    vi.mocked(mqtt().getMeshcoreObserverState)
      .mockReset()
      .mockImplementation(() =>
        Promise.resolve({
          active: true,
          packetsShared: 0,
          lastPacketAt: null,
          lastStatusAt: null,
          servers: mainServers,
          sharedServers: mainSharedServers,
          ...(mainRetryingServers.length > 0 ? { retryingServers: mainRetryingServers } : {}),
        }),
      );
    vi.mocked(mqtt().onError)
      .mockReset()
      .mockImplementation((cb) => {
        emitError = cb;
        return () => {};
      });
  });

  afterEach(() => {
    stop?.();
    stop = null;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('does nothing while the switch is off', async () => {
    radio(RADIO);
    await reconcileMeshcoreObserver();
    expect(phase()).toBe('off');
    expect(setObserver()).not.toHaveBeenCalled();
    expect(connect()).not.toHaveBeenCalled();
  });

  it('describes the radio and signs in to each chosen analyzer', async () => {
    saveMeshcoreObserverSettings(CHOSEN);
    radio(RADIO);
    await reconcileMeshcoreObserver();

    expect(phase()).toBe('running');
    expect(lastConfig()).toEqual({
      publicKey: KEY,
      origin: 'Base',
      topicPrefix: 'meshcore/DEN',
      servers: [LETSMESH, MESHMAPPER],
      model: 'Heltec V3',
      firmwareVersion: 'v1.12.0',
      radio: '910.525,62.5,7,5',
      stats: {
        batteryMilliVolts: 4100,
        uptimeSecs: 3600,
        queueLen: 0,
        noiseFloor: -118,
        lastRssi: -91,
        lastSnr: 6.25,
        txAirSecs: 12,
        rxAirSecs: 340,
        packetsReceived: 900,
        packetsSent: 30,
        receiveErrors: 2,
      },
    });
    expect(connect().mock.calls.map(([settings]) => settings)).toEqual([
      expect.objectContaining({
        server: LETSMESH,
        username: `v1_${KEY}`,
        password: 'jwt',
        topicPrefix: 'meshcore/DEN',
        connectionId: 'observer:letsmesh-us',
        role: 'feed',
        mqttTransportProtocol: 'meshcore',
      }),
      expect.objectContaining({ server: MESHMAPPER, connectionId: 'observer:meshmapper' }),
    ]);
    // Main must know about the observer before it sees the sessions.
    expect(setObserver().mock.invocationCallOrder[0]).toBeLessThan(
      connect().mock.invocationCallOrder[0],
    );
  });

  it.each(['linux', 'darwin', 'win32'])(
    'keeps unsupported areas off Colorado sessions and resumes on an allowed area (%s)',
    async (platform) => {
      vi.spyOn(window.electronAPI, 'getPlatform').mockReturnValue(platform);
      const colorado = 'mqtt.meshcore.coloradomesh.org';
      radio(RADIO);
      saveMeshcoreObserverSettings({
        ...CHOSEN,
        topicPrefix: 'meshcore/WBU',
        analyzers: ['coloradomesh'],
      });
      await reconcileMeshcoreObserver();
      expect(phase()).toBe('setup');
      expect(setObserver()).not.toHaveBeenCalled();
      expect(identity.token).not.toHaveBeenCalled();

      saveMeshcoreObserverSettings({
        ...CHOSEN,
        topicPrefix: 'meshcore/WBU',
        analyzers: ['coloradomesh', 'meshmapper'],
      });
      await reconcileMeshcoreObserver();
      expect(lastConfig()?.servers).toEqual([MESHMAPPER]);
      expect(connect().mock.calls.map(([s]) => s.server)).toEqual([MESHMAPPER]);

      saveMeshcoreObserverSettings({ ...CHOSEN, analyzers: ['coloradomesh'] });
      await reconcileMeshcoreObserver();
      expect(lastConfig()?.servers).toEqual([colorado]);
      expect(connect().mock.calls.at(-1)?.[0].server).toBe(colorado);

      saveMeshcoreObserverSettings({
        ...CHOSEN,
        topicPrefix: 'meshcore/WBU',
        analyzers: ['coloradomesh'],
      });
      await reconcileMeshcoreObserver();
      expect(lastConfig()).toBeNull();
      expect(phase()).toBe('setup');
    },
  );

  it('never sends a location, even when the radio advertises one', async () => {
    saveMeshcoreObserverSettings(CHOSEN);
    radio({
      ...RADIO,
      selfInfo: { ...RADIO.selfInfo!, advLat: 39.7, advLon: -104.9 } as never,
    });
    await reconcileMeshcoreObserver();
    expect(JSON.stringify(lastConfig())).not.toMatch(/39\.7|104\.9|lat|lon/i);
  });

  it.each<[string, () => void, string]>([
    [
      'no area',
      () => {
        saveMeshcoreObserverSettings({ ...CHOSEN, topicPrefix: '' });
      },
      'setup',
    ],
    [
      'no analyzer',
      () => {
        saveMeshcoreObserverSettings({ ...CHOSEN, analyzers: [] });
      },
      'setup',
    ],
    [
      'no radio',
      () => {
        radio(null);
      },
      'radio',
    ],
    [
      'a radio still connecting',
      () => {
        radio({ ...RADIO, status: 'connecting' });
      },
      'radio',
    ],
    [
      'a radio that never shared its key',
      () => identity.hasPrivateKey.mockReturnValue(false),
      'key',
    ],
    [
      "another radio's stored key",
      () => identity.read.mockResolvedValue({ public_key: 'CD'.repeat(32), private_key: 'x' }),
      'key',
    ],
  ])('waits, sending nothing, with %s', async (_name, arrange, expected) => {
    saveMeshcoreObserverSettings(CHOSEN);
    radio(RADIO);
    arrange();
    await reconcileMeshcoreObserver();
    expect(phase()).toBe(expected);
    expect(setObserver()).not.toHaveBeenCalled();
    expect(connect()).not.toHaveBeenCalled();
  });

  it('stops main when switched off or when the radio goes away', async () => {
    saveMeshcoreObserverSettings(CHOSEN);
    radio(RADIO);
    await reconcileMeshcoreObserver();
    radio({ ...RADIO, status: 'disconnected' });
    await reconcileMeshcoreObserver();
    expect(lastConfig()).toBeNull();
    expect(phase()).toBe('radio');

    radio(RADIO);
    await reconcileMeshcoreObserver();
    expect(lastConfig()).not.toBeNull();
    saveMeshcoreObserverSettings({ ...CHOSEN, enabled: false });
    await reconcileMeshcoreObserver();
    expect(lastConfig()).toBeNull();
    expect(phase()).toBe('off');
  });

  it('does not report a companion that closed its link but still shows as configured', async () => {
    saveMeshcoreObserverSettings(CHOSEN);
    radio(RADIO);
    await reconcileMeshcoreObserver();
    expect(phase()).toBe('running');
    linkClosed = true;
    await reconcileMeshcoreObserver();
    expect(phase()).toBe('radio');
    expect(lastConfig()).toBeNull();
  });

  it('keeps going on a live link that the app reconnected after failed tries', async () => {
    // Such a reconnect leaves this flag set although the new socket is open.
    setMeshcoreTcpOpenHopDeadAccepted(true);
    try {
      saveMeshcoreObserverSettings(CHOSEN);
      radio(RADIO);
      await reconcileMeshcoreObserver();
      expect(phase()).toBe('running');
    } finally {
      setMeshcoreTcpOpenHopDeadAccepted(false);
    }
  });

  it('leaves analyzers that are connected or connecting alone, whoever holds them', async () => {
    saveMeshcoreObserverSettings(CHOSEN);
    radio(RADIO);
    mainServers = { [LETSMESH]: 'connected', [MESHMAPPER]: 'connecting' };
    await reconcileMeshcoreObserver();
    expect(setObserver()).toHaveBeenCalled();
    expect(connect()).not.toHaveBeenCalled();
    expect(identity.token).not.toHaveBeenCalled();
  });

  it('retries an analyzer that gave up only on the slow timer or by hand', async () => {
    vi.useFakeTimers();
    saveMeshcoreObserverSettings({ ...CHOSEN, analyzers: ['letsmesh-us'] });
    radio(RADIO);
    mainServers = { [LETSMESH]: 'error' };
    stop = startMeshcoreObserver();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(connect()).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(MESHCORE_OBSERVER_RETRY_MS);
    expect(connect()).toHaveBeenCalledTimes(1);
    await reconcileMeshcoreObserver({ retryErrors: true });
    expect(connect()).toHaveBeenCalledTimes(2);
  });

  it('shows why an analyzer refused, and clears it once connected', async () => {
    saveMeshcoreObserverSettings({ ...CHOSEN, analyzers: ['letsmesh-us'] });
    radio(RADIO);
    stop = startMeshcoreObserver();
    await reconcileMeshcoreObserver();
    emitError({ error: 'other feed', protocol: 'meshcore', connectionId: 'feed-1' });
    expect(failures()).toEqual({});
    emitError({
      error: 'Connection refused: Not authorized',
      protocol: 'meshcore',
      connectionId: 'observer:letsmesh-us',
    });
    expect(failures()['letsmesh-us']?.message).toBe('Connection refused: Not authorized');

    mainServers = { [LETSMESH]: 'connected' };
    await reconcileMeshcoreObserver();
    expect(failures()).toEqual({});
  });

  it('retries at once by hand, instead of after the wait main is in', async () => {
    saveMeshcoreObserverSettings({ ...CHOSEN, analyzers: ['letsmesh-us', 'meshmapper'] });
    radio(RADIO);
    stop = startMeshcoreObserver();
    await reconcileMeshcoreObserver();
    emitError({
      error: 'Connection refused: Not authorized',
      protocol: 'meshcore',
      connectionId: 'observer:letsmesh-us',
    });
    mainServers = { [LETSMESH]: 'disconnected', [MESHMAPPER]: 'connected' };
    mainRetryingServers = [LETSMESH];
    connect().mockClear();
    const disconnect = vi.mocked(mqtt().disconnect);
    disconnect.mockClear();
    await reconcileMeshcoreObserver();
    expect(disconnect).not.toHaveBeenCalled();

    // Background retryErrors does not interrupt an active backoff timer.
    await reconcileMeshcoreObserver({ retryErrors: true });
    expect(disconnect).not.toHaveBeenCalled();
    expect(connect()).not.toHaveBeenCalled();

    // Explicit manual Retry interrupts backoff immediately.
    await reconcileMeshcoreObserver({ retryErrors: true, retryBackoff: true });
    expect(disconnect.mock.calls).toEqual([['meshcore', 'observer:letsmesh-us']]);
    expect(connect()).toHaveBeenCalledTimes(1);
    expect(disconnect.mock.invocationCallOrder[0]).toBeLessThan(
      connect().mock.invocationCallOrder[0],
    );
  });

  it('preserves exponential backoff across 1m renew and 30m background retry timers, while manual Retry interrupts it', async () => {
    vi.useFakeTimers();
    saveMeshcoreObserverSettings({ ...CHOSEN, analyzers: ['letsmesh-us', 'meshmapper'] });
    radio(RADIO);
    mainServers = { [LETSMESH]: 'disconnected', [MESHMAPPER]: 'connected' };
    mainRetryingServers = [LETSMESH];
    stop = startMeshcoreObserver();
    await vi.advanceTimersByTimeAsync(0);
    const disconnect = vi.mocked(mqtt().disconnect);
    disconnect.mockClear();
    connect().mockClear();
    identity.token.mockClear();

    // Across multiple 1m renew passes and the 30m background retry timer, a backing-off session
    // must not be torn down (which would reset retryCount to 1) or mint throwaway JWTs.
    await vi.advanceTimersByTimeAsync(MESHCORE_OBSERVER_RETRY_MS + 5 * 60_000);
    expect(disconnect).not.toHaveBeenCalled();
    expect(connect()).not.toHaveBeenCalled();
    expect(identity.token).not.toHaveBeenCalled();

    // Clicking Retry manually tears down the observer-owned session and reconnects immediately.
    await reconcileMeshcoreObserver({ retryErrors: true, retryBackoff: true });
    expect(disconnect.mock.calls).toEqual([['meshcore', 'observer:letsmesh-us']]);
    expect(connect()).toHaveBeenCalledTimes(1);
  });

  it('does not tear down or duplicate a backing-off shared chat/feed session on Retry', async () => {
    saveMeshcoreObserverSettings({ ...CHOSEN, analyzers: ['letsmesh-us', 'meshmapper'] });
    radio(RADIO);
    mainServers = { [LETSMESH]: 'disconnected', [MESHMAPPER]: 'connected' };
    mainSharedServers = [LETSMESH];
    mainRetryingServers = [LETSMESH];
    connect().mockClear();
    const disconnect = vi.mocked(mqtt().disconnect);
    disconnect.mockClear();

    await reconcileMeshcoreObserver({ retryErrors: true, retryBackoff: true });
    expect(disconnect).not.toHaveBeenCalled();
    expect(connect()).not.toHaveBeenCalled();
  });

  it('keeps an analyzer failure when another analyzer box is toggled, and clears on area change', async () => {
    saveMeshcoreObserverSettings({ ...CHOSEN, analyzers: ['letsmesh-us', 'meshmapper'] });
    radio(RADIO);
    mainServers = { [LETSMESH]: 'disconnected', [MESHMAPPER]: 'connected' };
    stop = startMeshcoreObserver();
    await reconcileMeshcoreObserver();
    emitError({
      error: 'Broker closed the connection right after connecting (repeatedly).',
      protocol: 'meshcore',
      connectionId: 'observer:letsmesh-us',
    });
    expect(failures()['letsmesh-us']).toBeDefined();

    // Toggling another analyzer keeps letsmesh-us's failure visible.
    saveMeshcoreObserverSettings({
      ...CHOSEN,
      analyzers: ['letsmesh-us', 'meshmapper', 'waev'],
    });
    await reconcileMeshcoreObserver();
    expect(failures()['letsmesh-us']).toBeDefined();

    // Unchecking letsmesh-us drops its failure.
    saveMeshcoreObserverSettings({ ...CHOSEN, analyzers: ['meshmapper', 'waev'] });
    await reconcileMeshcoreObserver();
    expect(failures()['letsmesh-us']).toBeUndefined();

    // Changing area clears failures so every analyzer starts fresh.
    emitError({
      error: 'Broker closed the connection right after connecting (repeatedly).',
      protocol: 'meshcore',
      connectionId: 'observer:waev',
    });
    expect(failures().waev).toBeDefined();
    saveMeshcoreObserverSettings({
      enabled: true,
      topicPrefix: 'meshcore/SEA',
      analyzers: ['meshmapper', 'waev'],
    });
    await reconcileMeshcoreObserver();
    expect(failures()).toEqual({});
  });

  it('explains a full connection list once, and tries again when a feed closes', async () => {
    saveMeshcoreObserverSettings({ ...CHOSEN, analyzers: ['letsmesh-us'] });
    radio(RADIO);
    connect().mockRejectedValueOnce(
      new Error(
        "Error invoking remote method 'mqtt:connect': Error: MeshCore MQTT feed limit reached (3 analyzer feeds). Disconnect another feed first.",
      ),
    );
    stop = startMeshcoreObserver();
    await reconcileMeshcoreObserver();
    expect(failures()['letsmesh-us']?.errorKey).toBe('connectionPanel.meshcoreObserver.limit');
    await reconcileMeshcoreObserver();
    expect(connect()).toHaveBeenCalledTimes(1);

    connect().mockImplementation(() => {
      mainServers = { [LETSMESH]: 'connecting' };
      return Promise.resolve();
    });
    useMeshcoreMqttFeedStatusStore.getState().setStatus('feed-1', 'disconnected');
    await reconcileMeshcoreObserver();
    expect(connect()).toHaveBeenCalledTimes(2);
    expect(failures()).toEqual({});
  });

  it('keeps the config fresh while it runs and follows new radio details', async () => {
    vi.useFakeTimers();
    saveMeshcoreObserverSettings({ ...CHOSEN, analyzers: ['letsmesh-us'] });
    radio(RADIO);
    mainServers = { [LETSMESH]: 'connected' };
    stop = startMeshcoreObserver();
    await vi.advanceTimersByTimeAsync(0);
    const first = setObserver().mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(setObserver().mock.calls.length).toBeGreaterThan(first);

    radio({ ...RADIO, selfInfo: { ...RADIO.selfInfo!, name: 'Roof' } });
    await vi.advanceTimersByTimeAsync(0);
    expect(lastConfig()?.origin).toBe('Roof');
  });

  it('acts on the newest choice when it changes mid-way', async () => {
    let release: (value: { token: string; expiresAt: number }) => void = () => {};
    identity.token.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    saveMeshcoreObserverSettings({ ...CHOSEN, analyzers: ['letsmesh-us'] });
    radio(RADIO);
    const first = reconcileMeshcoreObserver();
    await vi.waitFor(() => {
      expect(identity.token).toHaveBeenCalled();
    });
    saveMeshcoreObserverSettings({ ...CHOSEN, enabled: false });
    const second = reconcileMeshcoreObserver();
    release({ token: 'jwt', expiresAt: 1 });
    await Promise.all([first, second]);
    expect(lastConfig()).toBeNull();
    expect(phase()).toBe('off');
  });
});
