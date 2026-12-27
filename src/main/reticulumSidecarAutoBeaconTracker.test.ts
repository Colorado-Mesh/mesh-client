import { beforeEach, describe, expect, it } from 'vitest';

import {
  parseBeaconFailIfaceForTests,
  ReticulumSidecarAutoBeaconTracker,
} from './reticulumSidecarAutoBeaconTracker';
import {
  logReticulumSidecarStderrLine,
  ReticulumSidecarStderrDedupe,
} from './reticulumSidecarStderrLog';

describe('ReticulumSidecarAutoBeaconTracker', () => {
  let tracker: ReticulumSidecarAutoBeaconTracker;

  beforeEach(() => {
    tracker = new ReticulumSidecarAutoBeaconTracker();
  });

  it('parses iface from beacon failure stderr', () => {
    expect(parseBeaconFailIfaceForTests('auto: beacon TX failed iface = utun4')).toBe('utun4');
  });

  it('classifies tunnel-only failures', () => {
    tracker.recordFailure('auto: beacon TX failed iface = utun0', false, 1000);
    expect(tracker.getAlert(2000)?.kind).toBe('tunnel_only');
  });

  it('classifies physical interface failures as higher severity', () => {
    tracker.recordFailure('auto: beacon TX failed iface = en0', false, 1000);
    expect(tracker.getAlert(2000)?.kind).toBe('physical_failures');
  });

  it('ignores multicast echo timeout lines', () => {
    const line =
      '2026-12-27T17:34:31.153356Z ERROR rns_interface::auto: AutoInterface[Default Interface] No multicast echoes received on nan0. The networking hardware or a firewall may be blocking multicast traffic.';
    const dedupe = new ReticulumSidecarStderrDedupe();
    const sinks = { warn: () => undefined, debug: () => undefined };

    tracker.recordFailure('auto: beacon TX failed iface = en0', false, 1000);
    expect(tracker.getAlert(2000)).toEqual({
      kind: 'physical_failures',
      ifaceNames: ['en0'],
      suppressedCount: 0,
      lastAtMs: 1000,
    });

    logReticulumSidecarStderrLine(line, dedupe, sinks, tracker, 302_000);
    expect(tracker.getAlert(302_000)).toBeNull();

    for (let i = 0; i < 3; i += 1) {
      logReticulumSidecarStderrLine(line, dedupe, sinks, tracker, 302_000);
    }
    expect(tracker.getAlert(302_000)).toBeNull();
    expect(tracker.getAlert(2000)).toEqual({
      kind: 'physical_failures',
      ifaceNames: ['en0'],
      suppressedCount: 0,
      lastAtMs: 1000,
    });
  });
});
