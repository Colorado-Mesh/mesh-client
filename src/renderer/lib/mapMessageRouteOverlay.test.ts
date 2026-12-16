import { describe, expect, it } from 'vitest';

import type { ChatMessageRouteMapStep } from './chatMessageRouteView';
import { buildMapMessageRouteOverlay } from './mapMessageRouteOverlay';

function step(
  key: string,
  kind: ChatMessageRouteMapStep['kind'],
  candidates: { nodeId: number; name: string }[],
  preferredNodeId?: number,
): ChatMessageRouteMapStep {
  return {
    key,
    kind,
    label: '',
    candidates,
    ...(preferredNodeId != null ? { preferredNodeId } : {}),
  };
}

const POSITIONS = new Map([
  [1, { lat: 39.1, lon: -105.1 }],
  [2, { lat: 39.2, lon: -105.2 }],
  [3, { lat: 39.3, lon: -105.3 }],
  [4, { lat: 39.4, lon: -105.4 }],
]);

describe('buildMapMessageRouteOverlay', () => {
  it('draws a confirmed polyline through single unambiguous stops', () => {
    const steps = [
      step('sender', 'sender', [{ nodeId: 1, name: 'Sender' }], 1),
      step('relay:0', 'relay', [{ nodeId: 2, name: 'Repeater' }], 2),
      step('self', 'self', [{ nodeId: 3, name: '' }], 3),
    ];
    const overlay = buildMapMessageRouteOverlay({ steps, positions: POSITIONS });
    expect(overlay.steps).toHaveLength(3);
    expect(overlay.edges).toHaveLength(2);
    expect(overlay.edges.every((edge) => edge.kind === 'confirmed')).toBe(true);
    expect(overlay.steps[2].positioned).toHaveLength(1);
  });

  it('splits the line when a stop has no position instead of bridging across it', () => {
    const steps = [
      step('sender', 'sender', [{ nodeId: 1, name: 'Sender' }], 1),
      step('relay:0', 'relay', [{ nodeId: 99, name: 'No position' }], 99),
      step('self', 'self', [{ nodeId: 3, name: '' }], 3),
    ];
    const overlay = buildMapMessageRouteOverlay({ steps, positions: POSITIONS });
    expect(overlay.edges).toHaveLength(0);
    expect(overlay.steps[1].missingPositionCount).toBe(1);
    expect(overlay.hasKnownPositions).toBe(true);
  });

  it('uses dashed possible edges to every candidate of an ambiguous hop', () => {
    const steps = [
      step('sender', 'sender', [{ nodeId: 1, name: 'Sender' }], 1),
      step(
        'relay:0',
        'relay',
        [
          { nodeId: 2, name: 'North' },
          { nodeId: 3, name: 'South' },
        ],
        2,
      ),
      step('self', 'self', [{ nodeId: 4, name: '' }], 4),
    ];
    const overlay = buildMapMessageRouteOverlay({ steps, positions: POSITIONS });
    expect(overlay.edges.map((edge) => edge.kind)).toEqual([
      'possible',
      'possible',
      'possible',
      'possible',
    ]);
    const relay = overlay.steps[1];
    expect(relay.positioned).toHaveLength(2);
    expect(relay.positioned.every((candidate) => candidate.ambiguous)).toBe(true);
    expect(relay.positioned.find((candidate) => candidate.nodeId === 2)?.preferred).toBe(true);
  });

  it('invents no edge between two ambiguous stops', () => {
    const steps = [
      step(
        'relay:0',
        'relay',
        [
          { nodeId: 1, name: 'A' },
          { nodeId: 2, name: 'B' },
        ],
        1,
      ),
      step(
        'relay:1',
        'relay',
        [
          { nodeId: 3, name: 'C' },
          { nodeId: 4, name: 'D' },
        ],
        3,
      ),
    ];
    const overlay = buildMapMessageRouteOverlay({ steps, positions: POSITIONS });
    expect(overlay.edges).toEqual([]);
  });

  it('marks only the selected step', () => {
    const steps = [
      step('sender', 'sender', [{ nodeId: 1, name: 'Sender' }], 1),
      step('self', 'self', [{ nodeId: 3, name: '' }], 3),
    ];
    const overlay = buildMapMessageRouteOverlay({
      steps,
      positions: POSITIONS,
      selectedStepKey: 'self',
    });
    expect(overlay.steps[0].selected).toBe(false);
    expect(overlay.steps[1].selected).toBe(true);
    expect(overlay.steps[1].positioned[0]?.selected).toBe(true);
  });

  it('reports when no stop has a usable position (0,0 is not usable)', () => {
    const steps = [
      step('sender', 'sender', [{ nodeId: 1, name: 'Sender' }], 1),
      step('self', 'self', [{ nodeId: 3, name: '' }], 3),
    ];
    const overlay = buildMapMessageRouteOverlay({
      steps,
      positions: new Map([
        [1, { lat: 0, lon: 0 }],
        [3, null],
      ]),
      selectedStepKey: 'sender',
    });
    expect(overlay.hasKnownPositions).toBe(false);
    expect(overlay.steps[0].missingPositionCount).toBe(1);
  });

  it('keeps a possible edge when an ambiguous stop has only one positioned candidate', () => {
    const steps = [
      step('sender', 'sender', [{ nodeId: 1, name: 'Sender' }], 1),
      step(
        'relay:0',
        'relay',
        [
          { nodeId: 2, name: 'Positioned' },
          { nodeId: 99, name: 'No position' },
        ],
        2,
      ),
      step('self', 'self', [{ nodeId: 3, name: '' }], 3),
    ];
    const overlay = buildMapMessageRouteOverlay({ steps, positions: POSITIONS });
    expect(overlay.edges.every((edge) => edge.kind === 'possible')).toBe(true);
    expect(overlay.edges).toHaveLength(2);
  });

  it('invents no edge between two ambiguous stops with one positioned candidate each', () => {
    const steps = [
      step(
        'relay:0',
        'relay',
        [
          { nodeId: 1, name: 'A' },
          { nodeId: 99, name: 'A2' },
        ],
        1,
      ),
      step(
        'relay:1',
        'relay',
        [
          { nodeId: 2, name: 'B' },
          { nodeId: 98, name: 'B2' },
        ],
        2,
      ),
    ];
    const overlay = buildMapMessageRouteOverlay({ steps, positions: POSITIONS });
    expect(overlay.edges).toEqual([]);
  });
});
