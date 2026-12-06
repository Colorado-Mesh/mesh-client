import type { MqttClient } from 'mqtt';

import type { MqttLinkStatsSnapshot } from '../shared/mqttLinkStats';

export type { MqttLinkStatsSnapshot };

export interface MqttLinkStats {
  /** New user-initiated session: counters restart. Reconnects within a session keep counting. */
  beginSession: (tls: boolean) => void;
  noteConnected: () => void;
  /** Broker session ended (disconnect / terminal error). Counters stay readable. */
  noteDisconnected: () => void;
  noteRx: () => void;
  noteTx: () => void;
  snapshot: () => MqttLinkStatsSnapshot;
}

export function createMqttLinkStats(now: () => number = Date.now): MqttLinkStats {
  let state: MqttLinkStatsSnapshot = emptySnapshot(false);
  return {
    beginSession(tls) {
      state = emptySnapshot(tls);
    },
    noteConnected() {
      state = { ...state, connectedAt: now() };
    },
    noteDisconnected() {
      state = { ...state, connectedAt: null };
    },
    noteRx() {
      state = { ...state, rxPublishes: state.rxPublishes + 1, lastRxAt: now() };
    },
    noteTx() {
      state = { ...state, txPublishes: state.txPublishes + 1, lastTxAt: now() };
    },
    snapshot() {
      return state;
    },
  };
}

function emptySnapshot(tls: boolean): MqttLinkStatsSnapshot {
  return {
    rxPublishes: 0,
    txPublishes: 0,
    lastRxAt: null,
    lastTxAt: null,
    connectedAt: null,
    tls,
  };
}

/**
 * Feed `stats` from one mqtt.js client. `isCurrent` gates events from a client that was already
 * replaced (mqtt.js can still emit after end()), so a stale socket cannot skew the live session.
 */
export function attachMqttLinkStats(
  client: MqttClient,
  stats: MqttLinkStats,
  isCurrent: () => boolean,
): void {
  client.on('connect', () => {
    if (isCurrent()) stats.noteConnected();
  });
  client.on('packetreceive', (packet) => {
    if (isCurrent() && packet.cmd === 'publish') stats.noteRx();
  });
  client.on('packetsend', (packet) => {
    if (isCurrent() && packet.cmd === 'publish') stats.noteTx();
  });
}
