import { describe, expect, it } from 'vitest';

import { MS_PER_HOUR } from '@/shared/timeConstants';

import { clampScrubTime, isLiveScrubTip, observationsAsOf } from './liveTrafficScrub';

describe('liveTrafficScrub', () => {
  const now = 1_700_000_000_000;

  it('clamps scrub time into the 24h window', () => {
    expect(clampScrubTime(now - 48 * MS_PER_HOUR, now)).toBe(now - 24 * MS_PER_HOUR);
    expect(clampScrubTime(now + 10_000, now)).toBe(now);
  });

  it('filters observations as of tip', () => {
    const rows = [
      { id: 'a', ts: now - 120_000, nodeId: 1 },
      { id: 'b', ts: now - 30_000, nodeId: 2 },
      { id: 'c', ts: now, nodeId: 3 },
    ];
    expect(observationsAsOf(rows, now, 60_000).map((r) => r.id)).toEqual(['b', 'c']);
  });

  it('detects live tip', () => {
    expect(isLiveScrubTip(null, now)).toBe(true);
    expect(isLiveScrubTip(now, now)).toBe(true);
    expect(isLiveScrubTip(now - 60_000, now)).toBe(false);
  });
});
