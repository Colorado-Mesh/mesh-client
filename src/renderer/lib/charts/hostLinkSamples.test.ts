import { describe, expect, it } from 'vitest';

import { appendHostLinkSample, HOST_LINK_SESSION_LIMIT } from './hostLinkSamples';

describe('appendHostLinkSample', () => {
  it('appends readings and drops the oldest past the cap', () => {
    let samples = appendHostLinkSample([], { kind: 'rtt', value: 10 }, 1_000, 2);
    samples = appendHostLinkSample(samples, { kind: 'rtt', value: 20 }, 2_000, 2);
    samples = appendHostLinkSample(samples, { kind: 'rtt', value: 30 }, 3_000, 2);
    expect(samples).toEqual([
      { t: 2_000, value: { kind: 'rtt', value: 20 } },
      { t: 3_000, value: { kind: 'rtt', value: 30 } },
    ]);
    expect(HOST_LINK_SESSION_LIMIT).toBeGreaterThan(2);
  });

  it('starts a new series when the unit changes', () => {
    const rssi = appendHostLinkSample([], { kind: 'rssi', value: -70 }, 1_000);
    const rtt = appendHostLinkSample(rssi, { kind: 'rtt', value: 40 }, 2_000);
    expect(rtt).toEqual([{ t: 2_000, value: { kind: 'rtt', value: 40 } }]);
  });

  it('ignores non-finite readings', () => {
    const samples = appendHostLinkSample([], { kind: 'rssi', value: -60 }, 1_000);
    expect(appendHostLinkSample(samples, { kind: 'rssi', value: Number.NaN }, 2_000)).toEqual(
      samples,
    );
  });
});
