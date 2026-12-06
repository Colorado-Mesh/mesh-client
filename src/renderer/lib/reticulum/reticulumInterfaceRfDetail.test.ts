import { describe, expect, it } from 'vitest';

import {
  formatBitrate,
  loraBitrateBps,
  reticulumInterfaceRfDetail,
} from './reticulumInterfaceRfDetail';

describe('loraBitrateBps', () => {
  it('matches the RNS formula for common presets', () => {
    // SF7 / 125 kHz / CR 4/5 → 5468.75 bps; SF12 / 125 kHz / CR 4/5 → ~293 bps.
    expect(loraBitrateBps(7, 125_000, 5)).toBeCloseTo(5468.75, 2);
    expect(loraBitrateBps(12, 125_000, 5)).toBeCloseTo(292.97, 2);
    // Wider bandwidth and heavier coding scale as expected.
    expect(loraBitrateBps(8, 250_000, 8)).toBeCloseTo(3906.25, 2);
  });

  it.each([
    [null, 125_000, 5],
    [7, null, 5],
    [7, 125_000, undefined],
    [4, 125_000, 5],
    [13, 125_000, 5],
    [7, 125_000, 4],
    [7, 125_000, 9],
    [7, 0, 5],
    [7, -1, 5],
    [Number.NaN, 125_000, 5],
  ] as const)('is null for out-of-range input (%s, %s, %s)', (sf, bw, cr) => {
    expect(loraBitrateBps(sf, bw, cr)).toBeNull();
  });
});

describe('formatBitrate', () => {
  it.each([
    [293, '293 bps'],
    [999.4, '999 bps'],
    [1000, '1.0 kbps'],
    [5468.75, '5.5 kbps'],
  ] as const)('%s → %s', (bps, label) => {
    expect(formatBitrate(bps)).toBe(label);
  });
});

describe('reticulumInterfaceRfDetail', () => {
  const rf = {
    type: 'rnode',
    enabled: true,
    bandwidth: 125_000,
    spreading_factor: 7,
    coding_rate: 5,
    tx_queue_used: 3,
    tx_queue_max: 64,
  };

  it.each(['rnode', 'rnode_multi', 'kiss'])('returns detail for %s rows', (type) => {
    const detail = reticulumInterfaceRfDetail({ ...rf, type });
    expect(detail?.bitrateBps).toBeCloseTo(5468.75, 2);
    expect(detail?.txQueue).toEqual({ used: 3, max: 64, nearlyFull: false });
  });

  it.each(['tcp_client', 'auto', 'i2p', 'backbone'])('is null for %s rows', (type) => {
    expect(reticulumInterfaceRfDetail({ ...rf, type })).toBeNull();
  });

  it('is null for a disabled row', () => {
    expect(reticulumInterfaceRfDetail({ ...rf, enabled: false })).toBeNull();
  });

  it('flags a nearly full queue and clamps used to max', () => {
    expect(reticulumInterfaceRfDetail({ ...rf, tx_queue_used: 48 })?.txQueue?.nearlyFull).toBe(
      true,
    );
    expect(reticulumInterfaceRfDetail({ ...rf, tx_queue_used: 500 })?.txQueue).toEqual({
      used: 64,
      max: 64,
      nearlyFull: true,
    });
  });

  it('keeps one half when the other is unavailable and is null when both are', () => {
    expect(reticulumInterfaceRfDetail({ ...rf, tx_queue_max: null })?.txQueue).toBeNull();
    expect(reticulumInterfaceRfDetail({ ...rf, spreading_factor: null })?.bitrateBps).toBeNull();
    expect(
      reticulumInterfaceRfDetail({
        ...rf,
        spreading_factor: null,
        tx_queue_max: null,
      }),
    ).toBeNull();
  });
});
