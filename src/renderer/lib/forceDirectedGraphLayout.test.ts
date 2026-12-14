import { describe, expect, it, vi } from 'vitest';

import {
  FORCE_GRAPH_DEFAULTS,
  FORCE_REPULSION_FULL_PAIR_CAP,
  type ForceEdge,
  type SimNodeState,
  springLengthForEdge,
  startForceSimulationLoop,
  stepForceSimulation,
} from './forceDirectedGraphLayout';

describe('forceDirectedGraphLayout', () => {
  it('springLengthForEdge uses kind defaults', () => {
    expect(springLengthForEdge({ source: 'a', target: 'b', kind: 'direct' })).toBe(
      FORCE_GRAPH_DEFAULTS.springLenDirect,
    );
    expect(springLengthForEdge({ source: 'a', target: 'b', kind: 'relay' })).toBe(
      FORCE_GRAPH_DEFAULTS.springLenRelay,
    );
    expect(
      springLengthForEdge({ source: 'a', target: 'b', kind: 'direct', springLength: 99 }),
    ).toBe(99);
  });

  it('repels two unconnected nodes', () => {
    const nodes: SimNodeState[] = [
      { id: 'a', x: 200, y: 200, vx: 0, vy: 0 },
      { id: 'b', x: 210, y: 200, vx: 0, vy: 0 },
    ];
    const startDist = Math.abs(nodes[1].x - nodes[0].x);
    for (let i = 0; i < 40; i++) {
      stepForceSimulation(nodes, [], 400, 400);
    }
    const endDist = Math.hypot(nodes[1].x - nodes[0].x, nodes[1].y - nodes[0].y);
    expect(endDist).toBeGreaterThan(startDist);
  });

  it('settles connected pair near direct spring length', () => {
    const edges: ForceEdge[] = [{ source: 'a', target: 'b', kind: 'direct' }];
    const nodes: SimNodeState[] = [
      { id: 'a', x: 100, y: 200, vx: 0, vy: 0 },
      { id: 'b', x: 300, y: 200, vx: 0, vy: 0 },
    ];
    for (let i = 0; i < 120; i++) {
      stepForceSimulation(nodes, edges, 400, 400);
    }
    const dist = Math.hypot(nodes[1].x - nodes[0].x, nodes[1].y - nodes[0].y);
    expect(dist).toBeGreaterThan(FORCE_GRAPH_DEFAULTS.springLenDirect - 40);
    expect(dist).toBeLessThan(FORCE_GRAPH_DEFAULTS.springLenDirect + 40);
  });

  it('grid repulsion path runs for graphs above the full-pair cap', () => {
    const n = FORCE_REPULSION_FULL_PAIR_CAP + 20;
    const nodes: SimNodeState[] = Array.from({ length: n }, (_, i) => ({
      id: `n${i}`,
      x: 50 + (i % 40) * 10,
      y: 50 + Math.floor(i / 40) * 10,
      vx: 0,
      vy: 0,
    }));
    expect(() => {
      stepForceSimulation(nodes, [], 800, 600);
    }).not.toThrow();
    expect(nodes.every((node) => Number.isFinite(node.x) && Number.isFinite(node.y))).toBe(true);
  });

  it('startForceSimulationLoop skips redundant onFrame pushes once nodes settle', () => {
    const callbacks: FrameRequestCallback[] = [];
    const origRaf = globalThis.requestAnimationFrame;
    const origCancel = globalThis.cancelAnimationFrame;
    globalThis.requestAnimationFrame = (cb) => {
      callbacks.push(cb);
      return callbacks.length;
    };
    globalThis.cancelAnimationFrame = () => {};
    try {
      const nodes: SimNodeState[] = [{ id: 'only', x: 200, y: 200, vx: 0, vy: 0 }];
      const onFrame = vi.fn();
      const stop = startForceSimulationLoop({
        getSimNodes: () => nodes,
        getEdges: () => [],
        getDimensions: () => ({ width: 400, height: 400 }),
        onFrame,
      });
      for (let i = 0; i < 60; i += 1) {
        callbacks.shift()?.(i * 16);
      }
      const callsAfterSettle = onFrame.mock.calls.length;
      for (let i = 60; i < 120; i += 1) {
        callbacks.shift()?.(i * 16);
      }
      expect(onFrame.mock.calls.length).toBe(callsAfterSettle);
      stop();
    } finally {
      globalThis.requestAnimationFrame = origRaf;
      globalThis.cancelAnimationFrame = origCancel;
    }
  });

  it('startForceSimulationLoop publishes once small cumulative viewport drift crosses threshold', () => {
    const callbacks: FrameRequestCallback[] = [];
    const origRaf = globalThis.requestAnimationFrame;
    const origCancel = globalThis.cancelAnimationFrame;
    globalThis.requestAnimationFrame = (cb) => {
      callbacks.push(cb);
      return callbacks.length;
    };
    globalThis.cancelAnimationFrame = () => {};
    try {
      let width = 400;
      const nodes: SimNodeState[] = [{ id: 'self', x: 200, y: 200, vx: 0, vy: 0 }];
      let lastPublishedX = 200;
      const onFrame = vi.fn((ns: SimNodeState[]) => {
        lastPublishedX = ns[0].x;
      });
      const stop = startForceSimulationLoop({
        getSimNodes: () => nodes,
        getEdges: () => [],
        getDimensions: () => ({ width, height: 400 }),
        onFrame,
      });
      // Let it settle at x = 200.
      for (let i = 0; i < 30; i += 1) {
        callbacks.shift()?.(i * 16);
      }
      const settledCalls = onFrame.mock.calls.length;
      // Slowly widen the viewport by 0.25px every 10 frames so every single step stays < 0.02px.
      for (let step = 0; step < 40; step += 1) {
        width += 0.25;
        for (let f = 0; f < 10; f += 1) {
          callbacks.shift()?.((30 + step * 10 + f) * 16);
        }
      }
      expect(onFrame.mock.calls.length).toBeGreaterThan(settledCalls);
      expect(lastPublishedX).toBeGreaterThan(201);
      stop();
    } finally {
      globalThis.requestAnimationFrame = origRaf;
      globalThis.cancelAnimationFrame = origCancel;
    }
  });
});
