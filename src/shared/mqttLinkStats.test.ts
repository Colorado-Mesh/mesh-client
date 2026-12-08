import { describe, expect, it } from 'vitest';

import { aggregateMqttLinkStats, type MqttLinkStatsSnapshot } from './mqttLinkStats';

function snap(partial: Partial<MqttLinkStatsSnapshot>): MqttLinkStatsSnapshot {
  return {
    rxPublishes: 0,
    txPublishes: 0,
    lastRxAt: null,
    lastTxAt: null,
    connectedAt: null,
    tls: false,
    ...partial,
  };
}

describe('aggregateMqttLinkStats', () => {
  it('returns null when every input is missing', () => {
    expect(aggregateMqttLinkStats([])).toBeNull();
    expect(aggregateMqttLinkStats([null, undefined])).toBeNull();
  });

  it('sums counters and keeps the latest activity timestamps', () => {
    expect(
      aggregateMqttLinkStats([
        snap({
          rxPublishes: 2,
          txPublishes: 1,
          lastRxAt: 10,
          lastTxAt: 5,
          connectedAt: 100,
          tls: true,
        }),
        snap({
          rxPublishes: 3,
          txPublishes: 4,
          lastRxAt: 20,
          lastTxAt: 8,
          connectedAt: 50,
          tls: false,
        }),
      ]),
    ).toEqual({
      rxPublishes: 5,
      txPublishes: 5,
      lastRxAt: 20,
      lastTxAt: 8,
      connectedAt: 50,
      tls: true,
    });
  });
});
