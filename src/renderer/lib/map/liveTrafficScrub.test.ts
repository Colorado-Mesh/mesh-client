import { describe, expect, it } from 'vitest';

import type { LiveTrafficEvent } from '@/renderer/lib/map/liveTrafficModel';
import { MS_PER_HOUR } from '@/shared/timeConstants';

import {
  boundLiveTrafficEventHistory,
  clampScrubTime,
  isLiveScrubTip,
  mergeLiveTrafficEventHistory,
  observationsAsOf,
} from './liveTrafficScrub';

function event(id: string, ts: number): LiveTrafficEvent {
  return {
    id,
    ts,
    kind: 'message',
    source: 'Beacon',
    segments: [],
    points: [],
    routeStatus: 'unlocated',
    scopeCode: null,
    returnScopeCode: null,
    rssi: 0,
    snr: 0,
    hopCount: null,
  };
}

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

  it('bounds event history under sustained rotating IDs', () => {
    const maxCount = 50;
    let history: LiveTrafficEvent[] = [];
    for (let i = 0; i < 500; i++) {
      history = mergeLiveTrafficEventHistory(
        history,
        [event(`rot-${i}`, now - (500 - i) * 10)],
        now,
        { maxCount, maxAgeMs: 24 * MS_PER_HOUR },
      );
    }
    expect(history).toHaveLength(maxCount);
    expect(history[0]?.id).toBe('rot-450');
    expect(history.at(-1)?.id).toBe('rot-499');
  });

  it('drops aged events even under the count cap', () => {
    const events = [event('old', now - 25 * MS_PER_HOUR), event('keep', now - 1_000)];
    expect(boundLiveTrafficEventHistory(events, now).map((e) => e.id)).toEqual(['keep']);
  });
});
