import { describe, expect, it } from 'vitest';

import type { MqttLinkStatsSnapshot } from '../../shared/mqttLinkStats';
import { summarizeMqttActivity } from './mqttLinkActivity';
import { MQTT_LINK_STATS_ADVISORY_MS } from './timeConstants';
import type { Translate } from './translateTypes';

const t = ((key: string, opts?: Record<string, unknown>) =>
  opts ? `${key}:${JSON.stringify(opts)}` : key) as unknown as Translate;

const NOW = 10_000_000;
const base: MqttLinkStatsSnapshot = {
  rxPublishes: 0,
  txPublishes: 0,
  lastRxAt: null,
  lastTxAt: null,
  connectedAt: NOW - MQTT_LINK_STATS_ADVISORY_MS - 1,
  tls: true,
};

describe('summarizeMqttActivity', () => {
  it('lists counts and TLS, and adds the last message only when one arrived', () => {
    const idle = summarizeMqttActivity(base, NOW, t, { expectsInbound: true });
    expect(idle.parts).toEqual([
      'connectionPanel.mqttActivity.rx:{"count":0}',
      'connectionPanel.mqttActivity.tx:{"count":0}',
      'connectionPanel.mqttActivity.tlsOn',
    ]);
    const active = summarizeMqttActivity(
      { ...base, rxPublishes: 3, txPublishes: 1, lastRxAt: NOW - 1000, tls: false },
      NOW,
      t,
      { expectsInbound: true },
    );
    expect(active.parts).toHaveLength(4);
    expect(active.parts[2]).toBe('connectionPanel.mqttActivity.tlsOff');
    expect(active.parts[3]).toContain('connectionPanel.mqttActivity.lastRx');
  });

  it('flags zero inbound publishes after the advisory window', () => {
    expect(summarizeMqttActivity(base, NOW, t, { expectsInbound: true }).zeroRxAdvisory).toBe(true);
  });

  it.each([
    ['inside the window', { connectedAt: NOW - 1000 }],
    ['after any inbound publish', { rxPublishes: 1 }],
    ['while not connected', { connectedAt: null }],
  ] as const)('does not flag %s', (_label, patch) => {
    expect(
      summarizeMqttActivity({ ...base, ...patch }, NOW, t, { expectsInbound: true }).zeroRxAdvisory,
    ).toBe(false);
  });

  it('never flags publish-only feeds', () => {
    expect(summarizeMqttActivity(base, NOW, t, { expectsInbound: false }).zeroRxAdvisory).toBe(
      false,
    );
  });
});
