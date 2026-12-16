import { describe, expect, it } from 'vitest';

import type { RadioHealthSample } from '@/shared/radioHealth';

import {
  buildRadioHealthSeries,
  latestDefinedValue,
  RADIO_HEALTH_MAX_GAP_MS,
} from './radioHealthSeries';

function sample(recordedAt: number, overrides: Partial<RadioHealthSample> = {}): RadioHealthSample {
  return {
    protocol: 'meshcore',
    identityId: 'identity-1',
    radioId: 9,
    recordedAt,
    rxAirSecs: 0,
    txAirSecs: 0,
    recvPackets: 0,
    recvErrors: null,
    noiseFloorDbm: -110,
    ...overrides,
  };
}

describe('buildRadioHealthSeries', () => {
  it('computes interval load, Rx/Tx split, and damage share from cumulative counters', () => {
    const points = buildRadioHealthSeries([
      sample(0, { rxAirSecs: 0, txAirSecs: 0, recvPackets: 0, recvErrors: 0 }),
      sample(60_000, { rxAirSecs: 6, txAirSecs: 6, recvPackets: 90, recvErrors: 10 }),
    ]);
    expect(points[1]?.rxPct).toBeCloseTo(10);
    expect(points[1]?.txPct).toBeCloseTo(10);
    expect(points[1]?.loadPct).toBeCloseTo(20);
    expect(points[1]?.errorPct).toBeCloseTo(10);
    expect(points[0]?.loadPct).toBeNull();
  });

  it('leaves the damage share empty when the firmware does not report errors', () => {
    const points = buildRadioHealthSeries([
      sample(0),
      sample(60_000, { rxAirSecs: 1, txAirSecs: 1, recvPackets: 20, recvErrors: null }),
    ]);
    expect(points[1]?.loadPct).toBeCloseTo(3.333, 2);
    expect(points[1]?.errorPct).toBeNull();
  });

  it('breaks the line on a sampling gap longer than five minutes', () => {
    const points = buildRadioHealthSeries([
      sample(0),
      sample(RADIO_HEALTH_MAX_GAP_MS + 1, { rxAirSecs: 10, txAirSecs: 10, recvPackets: 10 }),
    ]);
    expect(points[1]?.loadPct).toBeNull();
    expect(points[1]?.noiseFloorDbm).toBe(-110);
  });

  it('does not draw a negative rate after counters reset', () => {
    const points = buildRadioHealthSeries([
      sample(0, { rxAirSecs: 100, txAirSecs: 100, recvPackets: 500, recvErrors: 20 }),
      sample(60_000, { rxAirSecs: 2, txAirSecs: 2, recvPackets: 3, recvErrors: 1 }),
    ]);
    expect(points[1]?.loadPct).toBeNull();
    expect(points[1]?.errorPct).toBeNull();
  });

  it('sets no error share when no packets or errors arrived in the interval', () => {
    const points = buildRadioHealthSeries([
      sample(0, { recvPackets: 50, recvErrors: 2 }),
      sample(60_000, { rxAirSecs: 1, txAirSecs: 1, recvPackets: 50, recvErrors: 2 }),
    ]);
    expect(points[1]?.errorPct).toBeNull();
  });

  it('reports the latest defined summary value even when the newest interval is a gap', () => {
    const points = buildRadioHealthSeries([
      sample(0),
      sample(60_000, { rxAirSecs: 6, txAirSecs: 0, recvPackets: 10, recvErrors: 0 }),
      sample(60_000 + RADIO_HEALTH_MAX_GAP_MS + 1, { noiseFloorDbm: -105 }),
    ]);
    expect(points.at(-1)?.loadPct).toBeNull();
    expect(latestDefinedValue(points, 'loadPct')).toBeCloseTo(10);
    expect(latestDefinedValue(points, 'noiseFloorDbm')).toBe(-105);
  });
});
