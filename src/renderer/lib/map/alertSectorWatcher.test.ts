import { describe, expect, it } from 'vitest';

import { AlertSectorWatcher } from './alertSectorWatcher';

describe('AlertSectorWatcher', () => {
  const sector = {
    id: 's1',
    shape: {
      kind: 'circle' as const,
      center: { lat: 40, lon: -105 },
      radiusM: 500,
    },
    nodeIds: [1],
    debounceSamples: 2,
    minAlertIntervalMs: 1000,
    lossAfterMs: 5000,
    marginM: 0,
  };

  it('emits enter after debounce when crossing into the sector', () => {
    const w = new AlertSectorWatcher();
    const now = 1_000_000;
    w.update({
      sector,
      nodeId: 1,
      position: { lat: 41, lon: -105 },
      nowMs: now,
    });
    expect(
      w.update({
        sector,
        nodeId: 1,
        position: { lat: 41, lon: -105 },
        nowMs: now + 10,
      }),
    ).toEqual([]);
    expect(
      w.update({
        sector,
        nodeId: 1,
        position: { lat: 40, lon: -105 },
        nowMs: now + 20,
      }),
    ).toEqual([]);
    const enter = w.update({
      sector,
      nodeId: 1,
      position: { lat: 40, lon: -105 },
      nowMs: now + 30,
    });
    expect(enter).toEqual([{ sectorId: 's1', nodeId: 1, kind: 'enter', at: now + 30 }]);
  });

  it('emits enter/exit after debounce', () => {
    const w = new AlertSectorWatcher();
    const now = 1_000_000;
    expect(
      w.update({
        sector,
        nodeId: 1,
        position: { lat: 40, lon: -105 },
        nowMs: now,
      }),
    ).toEqual([]);
    // move outside once — not enough
    expect(
      w.update({
        sector,
        nodeId: 1,
        position: { lat: 41, lon: -105 },
        nowMs: now + 10,
      }),
    ).toEqual([]);
    const exit = w.update({
      sector,
      nodeId: 1,
      position: { lat: 41, lon: -105 },
      nowMs: now + 2000,
    });
    expect(exit).toEqual([{ sectorId: 's1', nodeId: 1, kind: 'exit', at: now + 2000 }]);
  });

  it('stays silent when muted', () => {
    const w = new AlertSectorWatcher();
    const muted = { ...sector, muted: true };
    expect(
      w.update({
        sector: muted,
        nodeId: 1,
        position: { lat: 41, lon: -105 },
        nowMs: 1,
      }),
    ).toEqual([]);
  });

  it('emits loss-of-contact', () => {
    const w = new AlertSectorWatcher();
    const now = 1_000_000;
    w.update({
      sector,
      nodeId: 1,
      position: { lat: 40, lon: -105 },
      nowMs: now,
    });
    const loss = w.update({
      sector,
      nodeId: 1,
      position: null,
      nowMs: now + 6000,
    });
    expect(loss[0]?.kind).toBe('loss');
    expect(
      w.update({
        sector,
        nodeId: 1,
        position: null,
        nowMs: now + 40_000,
      }),
    ).toEqual([]);
    w.update({
      sector,
      nodeId: 1,
      position: { lat: 40.02, lon: -105 },
      nowMs: now + 41_000,
    });
    const again = w.update({
      sector,
      nodeId: 1,
      position: null,
      nowMs: now + 50_000,
    });
    expect(again[0]?.kind).toBe('loss');
  });

  it('keeps a loss latch when an equal or older position is replayed', () => {
    const w = new AlertSectorWatcher();
    const now = 1_000_000;
    w.update({
      sector,
      nodeId: 1,
      position: { lat: 40, lon: -105 },
      nowMs: now,
      observedAtMs: now,
    });
    expect(
      w.update({
        sector,
        nodeId: 1,
        position: null,
        nowMs: now + 6000,
      })[0]?.kind,
    ).toBe('loss');
    w.update({
      sector,
      nodeId: 1,
      position: { lat: 40, lon: -105 },
      nowMs: now + 7000,
      observedAtMs: now,
    });
    expect(
      w.update({
        sector,
        nodeId: 1,
        position: null,
        nowMs: now + 20_000,
      }),
    ).toEqual([]);
    w.update({
      sector,
      nodeId: 1,
      position: { lat: 40, lon: -105 },
      nowMs: now + 21_000,
      observedAtMs: now + 21_000,
    });
    expect(
      w.update({
        sector,
        nodeId: 1,
        position: null,
        nowMs: now + 30_000,
      })[0]?.kind,
    ).toBe('loss');
  });

  it('rejects unmonitored nodes and stays linear over large watch lists', () => {
    const nodeIds = Array.from({ length: 8_000 }, (_, i) => i + 1);
    const largeSector = { ...sector, nodeIds, debounceSamples: 1, minAlertIntervalMs: 0 };
    const w = new AlertSectorWatcher();
    const now = 1_000_000;
    for (const nodeId of nodeIds) {
      expect(
        w.update({
          sector: largeSector,
          nodeId,
          position: { lat: 41, lon: -105 },
          nowMs: now,
        }),
      ).toEqual([]);
    }
    expect(
      w.update({
        sector: largeSector,
        nodeId: 99_999,
        position: { lat: 40, lon: -105 },
        nowMs: now,
      }),
    ).toEqual([]);
  });

  it('applies true hysteresis margin, treats observedAtMs=0 as fallback nowMs, and prunes removed sectors (MAP-03)', () => {
    const w = new AlertSectorWatcher();
    const s = {
      ...sector,
      debounceSamples: 1,
      minAlertIntervalMs: 0,
      marginM: 25,
    };
    const now = 1_000_000;
    // 510m north of center (outside 500m radius, inside 525m hysteresis band): initial state is outside.
    const bandPoint = { lat: 40 + 510 / 111_320, lon: -105 };
    expect(
      w.update({ sector: s, nodeId: 1, position: bandPoint, nowMs: now, observedAtMs: 0 }),
    ).toEqual([]);
    // Moving strictly inside triggers enter.
    expect(
      w.update({ sector: s, nodeId: 1, position: { lat: 40, lon: -105 }, nowMs: now + 10 })[0]
        ?.kind,
    ).toBe('enter');
    // Moving back to 510m (within 500 + 25m hysteresis) does NOT trigger exit.
    expect(w.update({ sector: s, nodeId: 1, position: bandPoint, nowMs: now + 20 })).toEqual([]);
    // Moving to 540m (past 500 + 25m) triggers exit.
    const farPoint = { lat: 40 + 540 / 111_320, lon: -105 };
    expect(w.update({ sector: s, nodeId: 1, position: farPoint, nowMs: now + 30 })[0]?.kind).toBe(
      'exit',
    );
    // Loss fires cleanly even though initial observedAtMs was 0.
    expect(w.update({ sector: s, nodeId: 1, position: null, nowMs: now + 10_000 })[0]?.kind).toBe(
      'loss',
    );
    // Pruning drops deleted sector state.
    w.pruneSectors(new Set());
    expect(
      w.update({ sector: s, nodeId: 1, position: { lat: 40, lon: -105 }, nowMs: now + 20_000 }),
    ).toEqual([]);
  });
});
