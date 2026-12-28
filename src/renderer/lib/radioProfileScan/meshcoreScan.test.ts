import { describe, expect, it, vi } from 'vitest';

import type { MeshNode } from '@/renderer/lib/types';

import {
  createMeshcoreScanDriver,
  diffMeshcoreNodesHeard,
  meshcoreScanSnapshotFromSelfInfo,
} from './meshcoreScan';

const baseNode: MeshNode = {
  node_id: 1,
  long_name: 'Alpha',
  short_name: 'A',
  hw_model: 'Heltec',
  snr: 6,
  battery: 0,
  last_heard: 100,
  latitude: null,
  longitude: null,
};

describe('MeshCore scan driver', () => {
  it('requires a complete self-info snapshot', () => {
    expect(meshcoreScanSnapshotFromSelfInfo(null)).toBeNull();
    expect(
      meshcoreScanSnapshotFromSelfInfo({
        radioFreq: 915_000_000,
        radioBw: undefined,
        radioSf: 10,
        radioCr: 5,
        txPower: 17,
      }),
    ).toBeNull();
    expect(
      meshcoreScanSnapshotFromSelfInfo({
        radioFreq: 915_000_000,
        radioBw: 250_000,
        radioSf: 10,
        radioCr: 5,
        txPower: 17,
      }),
    ).toEqual({ freq: 915_000_000, bw: 250_000, sf: 10, cr: 5, txPower: 17 });
  });

  it('detects only nodes whose last-heard advanced during the dwell', () => {
    const before = new Map<number, MeshNode>([
      [1, baseNode],
      [2, { ...baseNode, node_id: 2, long_name: 'Unchanged', last_heard: 100 }],
    ]);
    const after = new Map<number, MeshNode>([
      [1, { ...baseNode, last_heard: 101, snr: 7, hops_away: 2 }],
      [2, { ...baseNode, node_id: 2, long_name: 'Unchanged', last_heard: 100 }],
      [3, { ...baseNode, node_id: 3, long_name: 'Charlie', last_heard: 99, hw_model: '' }],
    ]);
    expect(diffMeshcoreNodesHeard(before, after)).toEqual([
      { id: '1', name: 'Alpha', detail: '2 hops · Heltec', snr: 7 },
      { id: '3', name: 'Charlie', snr: 6 },
    ]);
  });

  it('retunes and restores the captured radio parameters', async () => {
    const applyRadioParams = vi.fn().mockResolvedValue(undefined);
    let nodes = new Map<number, MeshNode>([[1, baseNode]]);
    const driver = createMeshcoreScanDriver({
      selfInfo: {
        radioFreq: 902_000_000,
        radioBw: 250_000,
        radioSf: 10,
        radioCr: 5,
        txPower: 14,
      },
      applyRadioParams,
      getNodes: () => nodes,
    });
    await driver.prepare?.();
    await driver.applyProfile({
      id: 'meshcore_usa',
      protocol: 'meshcore',
      label: 'USA',
      frequencyHz: 910_525_000,
      bandwidthHz: 62_500,
      spreadingFactor: 7,
      codingRate: 5,
    });
    expect(applyRadioParams).toHaveBeenLastCalledWith({
      freq: 910_525_000,
      bw: 62_500,
      sf: 7,
      cr: 5,
      txPower: 14,
    });
    nodes = new Map([[1, { ...baseNode, long_name: 'Heard', last_heard: 200 }]]);
    expect(await driver.collectHits(expect.objectContaining({ id: 'meshcore_usa' }), 0)).toEqual([
      { id: '1', name: 'Heard', detail: 'Heltec', snr: 6 },
    ]);
    await driver.restore();
    expect(applyRadioParams).toHaveBeenLastCalledWith({
      freq: 902_000_000,
      bw: 250_000,
      sf: 10,
      cr: 5,
      txPower: 14,
    });
  });
});
