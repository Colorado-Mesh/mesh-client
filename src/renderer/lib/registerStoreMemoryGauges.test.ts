// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { useDiagnosticsStore } from '../stores/diagnosticsStore';
import { useNodeStore } from '../stores/nodeStore';
import { useReticulumIdentityActivityStore } from '../stores/reticulumIdentityActivityStore';
import {
  collectMemoryGauges,
  MAX_MEMORY_GAUGES,
  resetMemoryGaugeProvidersForTests,
} from './memoryGaugeRegistry';
import {
  registerStoreMemoryGauges,
  resetStoreMemoryGaugesRegisteredForTests,
} from './registerStoreMemoryGauges';

describe('registerStoreMemoryGauges', () => {
  beforeEach(() => {
    resetMemoryGaugeProvidersForTests();
    resetStoreMemoryGaugesRegisteredForTests();
  });
  afterEach(() => {
    resetMemoryGaugeProvidersForTests();
    resetStoreMemoryGaugesRegisteredForTests();
    useNodeStore.setState({ nodes: {} });
    useReticulumIdentityActivityStore.setState({ byDestination: new Map() });
  });

  it('reports counts for registered stores and is idempotent', () => {
    registerStoreMemoryGauges();
    registerStoreMemoryGauges();
    useNodeStore.setState({
      nodes: {
        a: { 1: { nodeId: 1 }, 2: { nodeId: 2 } },
        b: { 3: { nodeId: 3 } },
      },
    });
    useReticulumIdentityActivityStore.setState({
      byDestination: new Map([
        ['d1', [{ destination_hash: 'd1', aspect: 'lxmf.delivery', last_seen: 1 }]],
        [
          'd2',
          [
            { destination_hash: 'd2', aspect: 'lxmf.delivery', last_seen: 1 },
            { destination_hash: 'd2', aspect: 'nomadnetwork.node', last_seen: 1 },
          ],
        ],
      ]),
    });
    const hop = new Map([
      [
        7,
        [
          { t: 1, h: 1 },
          { t: 2, h: 2 },
        ],
      ],
    ]);
    useDiagnosticsStore.setState({ hopHistory: hop });

    const gauges = collectMemoryGauges();
    expect(gauges['node.total']).toBe(3);
    expect(gauges['node.maxBucket']).toBe(2);
    expect(gauges['node.identities']).toBe(2);
    expect(gauges['rnsActivity.destinations']).toBe(2);
    expect(gauges['rnsActivity.rows']).toBe(3);
    expect(gauges['diag.hopNodes']).toBe(1);
    expect(gauges['diag.hopPoints']).toBe(2);
    expect(gauges['raw.device']).toBe(0);
    expect(gauges['mcCache.advertNames']).toBe(0);
    expect(gauges['mcCache.rfTransport']).toBe(0);
    expect(gauges['mcCache.rfHopThrottle']).toBe(0);
    // Capped/sparse counts are intentionally not gauged.
    expect(gauges['path.nodes']).toBeUndefined();
    expect(Object.keys(gauges).length).toBeLessThan(MAX_MEMORY_GAUGES);
  });
});
