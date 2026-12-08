import { describe, expect, it } from 'vitest';

import { packetFloodDirectRows, packetSentRecvBars } from './packetStatsBars';

describe('packet stats bars', () => {
  const stats = {
    sent: 100,
    recv: Number.NaN,
    nSentFlood: 95,
    nSentDirect: -3,
    nRecvFlood: 40,
    nRecvDirect: 10,
  };

  it('keeps sent and received totals, treating non-finite as zero', () => {
    expect(packetSentRecvBars(stats)).toEqual([
      { key: 'sent', value: 100 },
      { key: 'recv', value: 0 },
    ]);
  });

  it('pairs flood and direct send/receive counts', () => {
    expect(packetFloodDirectRows(stats)).toEqual([
      { key: 'flood', sent: 95, recv: 40 },
      { key: 'direct', sent: 0, recv: 10 },
    ]);
  });
});
