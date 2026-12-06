import { EventEmitter } from 'node:events';

import type { MqttClient } from 'mqtt';
import { describe, expect, it } from 'vitest';

import { attachMqttLinkStats, createMqttLinkStats } from './mqtt-link-stats';

function fakeClient(): EventEmitter & MqttClient {
  return new EventEmitter() as EventEmitter & MqttClient;
}

describe('createMqttLinkStats', () => {
  it('counts publishes with timestamps and resets on a new session', () => {
    let t = 1000;
    const stats = createMqttLinkStats(() => t);
    stats.beginSession(true);
    stats.noteConnected();
    t = 2000;
    stats.noteRx();
    stats.noteRx();
    t = 3000;
    stats.noteTx();
    expect(stats.snapshot()).toEqual({
      rxPublishes: 2,
      txPublishes: 1,
      lastRxAt: 2000,
      lastTxAt: 3000,
      connectedAt: 1000,
      tls: true,
    });
    stats.beginSession(false);
    expect(stats.snapshot()).toEqual({
      rxPublishes: 0,
      txPublishes: 0,
      lastRxAt: null,
      lastTxAt: null,
      connectedAt: null,
      tls: false,
    });
  });

  it('keeps counters readable after disconnect but clears connectedAt', () => {
    const stats = createMqttLinkStats(() => 5);
    stats.beginSession(false);
    stats.noteConnected();
    stats.noteRx();
    stats.noteDisconnected();
    expect(stats.snapshot()).toMatchObject({ rxPublishes: 1, connectedAt: null });
  });
});

describe('attachMqttLinkStats', () => {
  it('counts only PUBLISH packets and CONNACK from the current client', () => {
    const stats = createMqttLinkStats(() => 42);
    stats.beginSession(false);
    const client = fakeClient();
    let current = true;
    attachMqttLinkStats(client, stats, () => current);

    client.emit('connect');
    client.emit('packetreceive', { cmd: 'publish' });
    client.emit('packetreceive', { cmd: 'pingresp' });
    client.emit('packetsend', { cmd: 'publish' });
    client.emit('packetsend', { cmd: 'pingreq' });
    expect(stats.snapshot()).toMatchObject({ rxPublishes: 1, txPublishes: 1, connectedAt: 42 });

    current = false;
    client.emit('packetreceive', { cmd: 'publish' });
    client.emit('packetsend', { cmd: 'publish' });
    expect(stats.snapshot()).toMatchObject({ rxPublishes: 1, txPublishes: 1 });
  });
});
