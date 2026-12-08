import { describe, expect, it } from 'vitest';

import { MS_PER_HOUR } from '@/shared/timeConstants';

import {
  LIVE_TRAFFIC_OBSERVATION_MAX_AGE_MS,
  LiveTrafficObservationRing,
} from './liveTrafficObservationRing';

describe('LiveTrafficObservationRing', () => {
  it('prunes by age and count', () => {
    const ring = new LiveTrafficObservationRing({ maxAgeMs: MS_PER_HOUR, maxCount: 3 });
    const now = 1_700_000_000_000;
    ring.pushMany(
      [
        { id: 'a', ts: now - 2 * MS_PER_HOUR, nodeId: 1 },
        { id: 'b', ts: now - 1000, nodeId: 2 },
        { id: 'c', ts: now - 500, nodeId: 3 },
        { id: 'd', ts: now - 100, nodeId: 4 },
        { id: 'e', ts: now, nodeId: 5 },
      ],
      now,
    );
    expect(ring.size).toBe(3);
    expect(ring.snapshot().map((r) => r.id)).toEqual(['c', 'd', 'e']);
  });

  it('asOf returns a relative window', () => {
    const ring = new LiveTrafficObservationRing({
      maxAgeMs: LIVE_TRAFFIC_OBSERVATION_MAX_AGE_MS,
      maxCount: 100,
    });
    const tip = 1_700_000_000_000;
    ring.push({ id: 'old', ts: tip - 120_000, nodeId: 1 }, tip);
    ring.push({ id: 'in', ts: tip - 30_000, nodeId: 2 }, tip);
    ring.push({ id: 'tip', ts: tip, nodeId: 3 }, tip);
    const windowed = ring.asOf(tip, 60_000);
    expect(windowed.map((r) => r.id)).toEqual(['in', 'tip']);
  });
});
