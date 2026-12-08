import { describe, expect, it } from 'vitest';

import type { MeshNode } from '@/renderer/lib/types';
import { MS_PER_HOUR } from '@/shared/timeConstants';

import { buildWatchedNodesGlance, countPacketsToday } from './buildWatchedNodesGlance';

function node(id: number, lastHeard: number, name = `Node ${id}`): MeshNode {
  return {
    node_id: id,
    long_name: name,
    short_name: `N${id}`,
    hw_model: 'Test',
    snr: 1,
    battery: 100,
    last_heard: lastHeard,
    latitude: 40,
    longitude: -105,
  };
}

describe('countPacketsToday', () => {
  it('counts only matching node ids since local midnight', () => {
    const now = new Date(2026, 5, 15, 15, 0, 0).getTime();
    const midnight = new Date(2026, 5, 15, 0, 0, 0).getTime();
    const observations = [
      { nodeId: 1, ts: midnight + 1_000 },
      { nodeId: 1, ts: midnight - 1 },
      { nodeId: 2, ts: midnight + 2_000 },
      { nodeId: 1, ts: now },
    ];
    expect(countPacketsToday(observations, 1, now)).toBe(2);
  });
});

describe('buildWatchedNodesGlance', () => {
  it('filters to watched ids and maps stale to quiet', () => {
    // Fixed local midday so packetsToday is independent of wall-clock run time.
    const now = new Date(2026, 5, 15, 12, 0, 0).getTime();
    const rows = buildWatchedNodesGlance({
      watchedNodeIds: new Set([1, 3]),
      nodes: new Map([
        [1, node(1, now - 30_000, 'Alpha')],
        [2, node(2, now, 'Beta')],
        [3, node(3, now - 5 * MS_PER_HOUR, 'Gamma')],
      ]),
      observations: [
        { nodeId: 1, ts: now - 1_000 },
        { nodeId: 1, ts: now - 2_000 },
        { nodeId: 3, ts: now - 3_000 },
      ],
      nowMs: now,
      staleThresholdMs: 2 * MS_PER_HOUR,
      offlineThresholdMs: 24 * MS_PER_HOUR,
    });
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      nodeId: 1,
      name: 'Alpha',
      status: 'online',
      packetsToday: 2,
    });
    expect(rows.find((r) => r.nodeId === 3)).toMatchObject({
      name: 'Gamma',
      status: 'quiet',
      packetsToday: 1,
    });
  });

  it('includes watched ids missing from the node map as offline', () => {
    const rows = buildWatchedNodesGlance({
      watchedNodeIds: new Set([99]),
      nodes: new Map(),
      nowMs: Date.now(),
    });
    expect(rows).toEqual([
      {
        nodeId: 99,
        name: '#99',
        lastHeardMs: 0,
        status: 'offline',
        packetsToday: 0,
      },
    ]);
  });
});
