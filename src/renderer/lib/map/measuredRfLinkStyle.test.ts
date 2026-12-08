import { describe, expect, it } from 'vitest';

import {
  isMeasuredRfLinkWeak,
  MEASURED_RF_WEAK_SNR_DB,
  measuredRfLinkPathOptions,
  measuredRfSnrToColor,
  measuredRfSnrToStroke,
} from './measuredRfLinkStyle';

describe('measuredRfLinkStyle', () => {
  it('marks weak when snr at or below threshold', () => {
    expect(isMeasuredRfLinkWeak({ snr: MEASURED_RF_WEAK_SNR_DB })).toBe(true);
    expect(isMeasuredRfLinkWeak({ snr: MEASURED_RF_WEAK_SNR_DB - 5 })).toBe(true);
    expect(isMeasuredRfLinkWeak({ snr: 5 })).toBe(false);
  });

  it('uses dashArray for weak links', () => {
    const weak = measuredRfLinkPathOptions({ snr: -5 });
    expect(weak.dashArray).toBe('6, 6');
    const strong = measuredRfLinkPathOptions({ snr: 10 });
    expect(strong.dashArray).toBeUndefined();
  });

  it('thickens busy corridors', () => {
    const normal = measuredRfSnrToStroke(10);
    const busy = measuredRfLinkPathOptions({ snr: 10, busy: true });
    expect(busy.weight).toBeGreaterThan(normal);
  });

  it('maps snr to color endpoints', () => {
    expect(measuredRfSnrToColor(Number.NaN)).toBe('rgb(107,114,128)');
    expect(measuredRfSnrToColor(20)).toMatch(/^rgb\(/);
    expect(measuredRfSnrToColor(-20)).toMatch(/^rgb\(/);
  });
});
