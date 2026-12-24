// @vitest-environment node
import { describe, expect, it } from 'vitest';

import {
  MAX_MESHCORE_OBSERVER_ANALYZERS,
  type MeshcoreObserverConfig,
} from '../shared/meshcoreObserver';
import {
  buildMeshcoreObserverStatus,
  parseMeshcoreObserverConfig,
} from './meshcore-observer-status';

const KEY = 'AB'.repeat(32);
const NOW = new Date('2026-12-22T03:04:05.678Z');

const CONFIG: MeshcoreObserverConfig = {
  publicKey: KEY,
  origin: 'Base',
  topicPrefix: 'meshcore/DEN',
  servers: ['mqtt-us-v1.letsmesh.net'],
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
};

describe('buildMeshcoreObserverStatus', () => {
  it('matches the online status the reference observers publish', () => {
    const json = buildMeshcoreObserverStatus('online', CONFIG, 'mesh-client/6.5.0', NOW);
    expect(JSON.parse(json)).toEqual({
      status: 'online',
      timestamp: '2026-12-22T03:04:05.678Z',
      origin: 'Base',
      origin_id: KEY,
      model: 'Heltec V3',
      firmware_version: 'v1.12.0',
      radio: '910.525,62.5,7,5',
      client_version: 'mesh-client/6.5.0',
      stats: {
        battery_mv: 4100,
        uptime_secs: 3600,
        queue_len: 0,
        noise_floor: -118,
        last_rssi: -91,
        last_snr: 6.25,
        tx_air_secs: 12,
        rx_air_secs: 340,
        packets_received: 900,
        packets_sent: 30,
        recv_errors: 2,
      },
    });
  });

  it('says unknown for details the radio has not reported, and omits absent stats', () => {
    const json = buildMeshcoreObserverStatus(
      'online',
      {
        publicKey: KEY,
        origin: 'Base',
        topicPrefix: 'meshcore/DEN',
        servers: ['a.example'],
        stats: { batteryMilliVolts: 4000 },
      },
      'mesh-client/6.5.0',
      NOW,
    );
    expect(JSON.parse(json)).toMatchObject({
      model: 'unknown',
      firmware_version: 'unknown',
      radio: 'unknown',
      stats: { battery_mv: 4000 },
    });
    expect(Object.keys((JSON.parse(json) as { stats: object }).stats)).toEqual(['battery_mv']);
  });

  it('sends no stats with an offline status', () => {
    const status = JSON.parse(
      buildMeshcoreObserverStatus('offline', CONFIG, 'mesh-client/6.5.0', NOW),
    ) as Record<string, unknown>;
    expect(status.status).toBe('offline');
    expect(status.origin_id).toBe(KEY);
    expect(status).not.toHaveProperty('stats');
  });
});

describe('parseMeshcoreObserverConfig', () => {
  it('passes null through as "observer off"', () => {
    expect(parseMeshcoreObserverConfig(null)).toBeNull();
  });

  it('normalizes the key and broker hosts and drops unknown fields', () => {
    expect(
      parseMeshcoreObserverConfig({
        ...CONFIG,
        publicKey: KEY.toLowerCase(),
        servers: [' MQTT-US-V1.letsmesh.net '],
        latitude: 39.7,
      }),
    ).toEqual(CONFIG);
  });

  it.each<[string, unknown]>([
    ['not an object', 'on'],
    ['a short key', { ...CONFIG, publicKey: 'ab' }],
    ['no name', { ...CONFIG, origin: '' }],
    ['an over-long name', { ...CONFIG, origin: 'x'.repeat(201) }],
    ['a wildcard topic', { ...CONFIG, topicPrefix: 'meshcore/#' }],
    ['a topic without an area', { ...CONFIG, topicPrefix: 'meshcore' }],
    ['no analyzers', { ...CONFIG, servers: [] }],
    [
      'too many analyzers',
      {
        ...CONFIG,
        servers: Array.from(
          { length: MAX_MESHCORE_OBSERVER_ANALYZERS + 1 },
          (_, i) => `h${i}.test`,
        ),
      },
    ],
    ['a host that is not text', { ...CONFIG, servers: [7] }],
    ['an over-long model', { ...CONFIG, model: 'm'.repeat(201) }],
    ['a stat that is not a number', { ...CONFIG, stats: { uptimeSecs: 'long' } }],
    ['a stat that is not finite', { ...CONFIG, stats: { uptimeSecs: Number.NaN } }],
  ])('refuses %s', (_name, value) => {
    expect(() => parseMeshcoreObserverConfig(value)).toThrow(/mqtt:setMeshcoreObserver/);
  });
});
