import { describe, expect, it } from 'vitest';

import type { LiveTrafficEvent } from '@/renderer/lib/map/liveTrafficModel';

import { filterLiveTrafficChatter, isLiveTrafficChatterEvent } from './liveTrafficChatter';

function event(partial: Partial<LiveTrafficEvent>): LiveTrafficEvent {
  return {
    id: 'e1',
    ts: Date.now(),
    kind: 'CHAN',
    source: 'CoreScope',
    segments: [],
    points: [],
    routeStatus: 'resolved',
    scopeCode: null,
    returnScopeCode: null,
    rssi: -90,
    snr: 5,
    hopCount: 0,
    ...partial,
  };
}

describe('liveTrafficChatter', () => {
  it('accepts Beacon/CoreScope events with non-empty messageText', () => {
    expect(isLiveTrafficChatterEvent(event({ source: 'CoreScope', messageText: 'hello' }))).toBe(
      true,
    );
    expect(isLiveTrafficChatterEvent(event({ source: 'Beacon', messageText: 'hi' }))).toBe(true);
  });

  it('rejects local RF and empty/whitespace text', () => {
    expect(isLiveTrafficChatterEvent(event({ source: 'RF', messageText: 'hello' }))).toBe(false);
    expect(isLiveTrafficChatterEvent(event({ messageText: '  ' }))).toBe(false);
    expect(isLiveTrafficChatterEvent(event({}))).toBe(false);
  });

  it('filters a mixed list', () => {
    const rows = filterLiveTrafficChatter([
      event({ id: 'a', messageText: 'a' }),
      event({ id: 'b', source: 'RF', messageText: 'b' }),
      event({ id: 'c', source: 'Beacon', messageText: 'c' }),
    ]);
    expect(rows.map((r) => r.id)).toEqual(['a', 'c']);
  });
});
