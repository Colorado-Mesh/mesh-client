import { describe, expect, it, vi } from 'vitest';

import type { MeshNode } from '@/renderer/lib/types';

import {
  clearMeshcoreScanRecoveryAfterOperatorWrite,
  createMeshcoreScanDriver,
  diffMeshcoreNodesHeard,
  meshcoreScanRecoveryKey,
  meshcoreScanSnapshotFromSelfInfo,
  normalizeMeshcoreScanSnapshot,
  recoverPendingMeshcoreScan,
} from './meshcoreScan';
import {
  clearProfileScanRecovery,
  listProfileScanRecoveries,
  saveProfileScanRecovery,
} from './recoveryStorage';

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
    expect(
      meshcoreScanSnapshotFromSelfInfo({
        radioFreq: 910_525,
        radioBw: 250,
        radioSf: 11,
        radioCr: 5,
        txPower: 17,
      }),
    ).toEqual({ freq: 910_525_000, bw: 250_000, sf: 11, cr: 5, txPower: 17 });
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
      { id: '1', name: 'Alpha', hops: 2, model: 'Heltec', snr: 7 },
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
      { id: '1', name: 'Heard', model: 'Heltec', snr: 6 },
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

  it('binds writes to the captured radio token and fails when no radio is connected', async () => {
    const token = { connection: {}, setupGeneration: 7 };
    const applyRadioParams = vi.fn().mockResolvedValue(undefined);
    const applyRadioParamsWithToken = vi.fn().mockResolvedValue(undefined);
    const driver = createMeshcoreScanDriver({
      selfInfo: {
        radioFreq: 915_000_000,
        radioBw: 250_000,
        radioSf: 10,
        radioCr: 5,
        txPower: 17,
      },
      applyRadioParams,
      applyRadioParamsWithToken,
      captureWriteToken: () => token,
      getNodes: () => new Map(),
    });
    await driver.prepare?.();
    await driver.applyProfile({
      id: 'profile',
      protocol: 'meshcore',
      label: 'Profile',
      frequencyHz: 910_525_000,
      bandwidthHz: 62_500,
      spreadingFactor: 7,
      codingRate: 5,
    });
    await driver.restore();
    expect(applyRadioParams).not.toHaveBeenCalled();
    expect(applyRadioParamsWithToken).toHaveBeenNthCalledWith(
      1,
      token,
      {
        freq: 910_525_000,
        bw: 62_500,
        sf: 7,
        cr: 5,
        txPower: 17,
      },
      {
        freq: 915_000_000,
        bw: 250_000,
        sf: 10,
        cr: 5,
        txPower: 17,
      },
    );
    expect(applyRadioParamsWithToken.mock.calls[1]?.slice(0, 2)).toEqual([
      token,
      {
        freq: 915_000_000,
        bw: 250_000,
        sf: 10,
        cr: 5,
        txPower: 17,
      },
    ]);

    const disconnected = createMeshcoreScanDriver({
      selfInfo: {
        radioFreq: 915_000_000,
        radioBw: 250_000,
        radioSf: 10,
        radioCr: 5,
        txPower: 17,
      },
      applyRadioParams,
      captureWriteToken: () => null,
      getNodes: () => new Map(),
    });
    expect(() => disconnected.prepare?.()).toThrow('Not connected to radio');
  });

  it('refuses to overwrite settings changed after the scan applied them', async () => {
    const key = 'meshcore:conflict-test';
    clearProfileScanRecovery(key);
    let current = {
      radioFreq: 915_000_000,
      radioBw: 250_000,
      radioSf: 10,
      radioCr: 5,
      txPower: 17,
    };
    const applyRadioParams = vi.fn(
      (params: { freq: number; bw: number; sf: number; cr: number; txPower: number }) => {
        current = {
          radioFreq: params.freq,
          radioBw: params.bw,
          radioSf: params.sf,
          radioCr: params.cr,
          txPower: params.txPower,
        };
        return Promise.resolve();
      },
    );
    const driver = createMeshcoreScanDriver({
      selfInfo: current,
      applyRadioParams,
      getCurrentRadioParams: () => current,
      recoveryKey: key,
      getNodes: () => new Map(),
    });
    await driver.prepare?.();
    await driver.applyProfile({
      id: 'profile',
      protocol: 'meshcore',
      label: 'Profile',
      frequencyHz: 910_525_000,
      bandwidthHz: 62_500,
      spreadingFactor: 7,
      codingRate: 5,
    });
    // Operator changes the radio from another panel before scan cleanup.
    current = { ...current, radioFreq: 920_000_000 };
    await expect(driver.restore()).rejects.toThrow('changed during the scan');
    expect(current.radioFreq).toBe(920_000_000);
    expect(listProfileScanRecoveries(key)).toEqual([]);
  });

  it('recovers an interrupted scan only when the radio still holds the applied profile', async () => {
    const key = 'meshcore:recovery-test';
    clearProfileScanRecovery(key);
    const snapshot = {
      freq: 915_000_000,
      bw: 250_000,
      sf: 10,
      cr: 5,
      txPower: 17,
    };
    const applied = {
      freq: 910_525_000,
      bw: 62_500,
      sf: 7,
      cr: 5,
      txPower: 17,
    };
    saveProfileScanRecovery(key, snapshot, [applied]);
    let current = {
      radioFreq: applied.freq,
      radioBw: applied.bw,
      radioSf: applied.sf,
      radioCr: applied.cr,
      txPower: applied.txPower,
    };
    const applyRadioParams = vi.fn(
      (params: { freq: number; bw: number; sf: number; cr: number; txPower: number }) => {
        current = {
          radioFreq: params.freq,
          radioBw: params.bw,
          radioSf: params.sf,
          radioCr: params.cr,
          txPower: params.txPower,
        };
        return Promise.resolve();
      },
    );
    const result = await recoverPendingMeshcoreScan({
      key,
      getCurrentRadioParams: () => current,
      applyRadioParams,
    });
    expect(result).toEqual({ recovered: true, skipped: false, errors: [] });
    expect(applyRadioParams).toHaveBeenCalledWith(snapshot);
    expect(listProfileScanRecoveries(key)).toEqual([]);
  });

  it('keeps the acknowledged profile separate from a failing pending write and restores original settings', async () => {
    const key = 'meshcore:pending-write';
    clearProfileScanRecovery(key);
    const snapshot = {
      radioFreq: 915_000_000,
      radioBw: 250_000,
      radioSf: 10,
      radioCr: 5,
      txPower: 17,
    };
    let current = { ...snapshot };
    const applyRadioParams = vi.fn(
      (params: { freq: number; bw: number; sf: number; cr: number; txPower: number }) => {
        current = {
          radioFreq: params.freq,
          radioBw: params.bw,
          radioSf: params.sf,
          radioCr: params.cr,
          txPower: params.txPower,
        };
        if (applyRadioParams.mock.calls.length === 1) {
          return Promise.reject(new Error('tx power failed'));
        }
        return Promise.resolve();
      },
    );
    const driver = createMeshcoreScanDriver({
      selfInfo: snapshot,
      applyRadioParams,
      getCurrentRadioParams: () => current,
      recoveryKey: key,
      getNodes: () => new Map(),
    });
    await driver.prepare?.();
    await expect(
      driver.applyProfile({
        id: 'profile',
        protocol: 'meshcore',
        label: 'Profile',
        frequencyHz: 910_525_000,
        bandwidthHz: 62_500,
        spreadingFactor: 7,
        codingRate: 5,
      }),
    ).rejects.toThrow('tx power failed');
    await driver.restore();
    expect(applyRadioParams).toHaveBeenLastCalledWith({
      freq: 915_000_000,
      bw: 250_000,
      sf: 10,
      cr: 5,
      txPower: 17,
    });
    expect(listProfileScanRecoveries(key)).toEqual([]);
  });

  it('fences the next profile write when the operator changes settings during a dwell', async () => {
    let current = {
      radioFreq: 915_000_000,
      radioBw: 250_000,
      radioSf: 10,
      radioCr: 5,
      txPower: 17,
    };
    const applyRadioParams = vi.fn(
      (params: { freq: number; bw: number; sf: number; cr: number; txPower: number }) => {
        current = {
          radioFreq: params.freq,
          radioBw: params.bw,
          radioSf: params.sf,
          radioCr: params.cr,
          txPower: params.txPower,
        };
        return Promise.resolve();
      },
    );
    const driver = createMeshcoreScanDriver({
      selfInfo: current,
      applyRadioParams,
      getCurrentRadioParams: () => current,
      getNodes: () => new Map(),
    });
    await driver.prepare?.();
    const first = {
      id: 'first',
      protocol: 'meshcore' as const,
      label: 'First',
      frequencyHz: 910_525_000,
      bandwidthHz: 62_500,
      spreadingFactor: 7,
      codingRate: 5,
    };
    await driver.applyProfile(first);
    current = { ...current, radioFreq: 920_000_000 };
    await expect(
      driver.applyProfile({ ...first, id: 'second', frequencyHz: 915_800_000 }),
    ).rejects.toThrow('refusing to overwrite newer settings');
    expect(applyRadioParams).toHaveBeenCalledTimes(1);
    expect(current.radioFreq).toBe(920_000_000);
  });

  it('preserves recovery state when the captured connection is replaced before cleanup', async () => {
    const key = 'meshcore:connection-replaced';
    clearProfileScanRecovery(key);
    const snapshot = {
      radioFreq: 915_000_000,
      radioBw: 250_000,
      radioSf: 10,
      radioCr: 5,
      txPower: 17,
    };
    const token = { connection: {}, setupGeneration: 3 };
    let tokenCurrent = true;
    const applyRadioParamsWithToken = vi.fn().mockResolvedValue(undefined);
    const driver = createMeshcoreScanDriver({
      selfInfo: snapshot,
      applyRadioParams: vi.fn().mockResolvedValue(undefined),
      applyRadioParamsWithToken,
      captureWriteToken: () => token,
      isWriteTokenCurrent: () => tokenCurrent,
      getCurrentRadioParams: () => snapshot,
      recoveryKey: key,
      getNodes: () => new Map(),
    });
    await driver.prepare?.();
    await driver.applyProfile({
      id: 'profile',
      protocol: 'meshcore',
      label: 'Profile',
      frequencyHz: 910_525_000,
      bandwidthHz: 62_500,
      spreadingFactor: 7,
      codingRate: 5,
    });
    tokenCurrent = false;
    await expect(driver.restore()).rejects.toThrow('recovery remains queued');
    expect(listProfileScanRecoveries(key)).toHaveLength(1);
  });

  it('restores a kHz firmware snapshot in Hz after an interrupted scan', async () => {
    const key = 'meshcore:khz-recovery';
    clearProfileScanRecovery(key);
    const snapshot = meshcoreScanSnapshotFromSelfInfo({
      radioFreq: 910_525,
      radioBw: 250,
      radioSf: 11,
      radioCr: 5,
      txPower: 17,
    });
    expect(snapshot).toEqual({ freq: 910_525_000, bw: 250_000, sf: 11, cr: 5, txPower: 17 });
    const applied = { freq: 869_525_000, bw: 62_500, sf: 7, cr: 5, txPower: 17 };
    saveProfileScanRecovery(key, snapshot, [applied]);
    const applyRadioParams = vi.fn().mockResolvedValue(undefined);
    const result = await recoverPendingMeshcoreScan({
      key,
      getCurrentRadioParams: () => ({
        radioFreq: 869_525,
        radioBw: 62.5,
        radioSf: 7,
        radioCr: 5,
        txPower: 17,
      }),
      applyRadioParams,
    });
    expect(result).toEqual({ recovered: true, skipped: false, errors: [] });
    expect(applyRadioParams).toHaveBeenCalledWith(snapshot);
  });

  it('skips recovery without an error when the radio no longer holds the scan profile', async () => {
    const key = 'meshcore:skip-recovery';
    clearProfileScanRecovery(key);
    saveProfileScanRecovery(key, { freq: 915_000_000, bw: 250_000, sf: 10, cr: 5, txPower: 17 }, [
      { freq: 910_525_000, bw: 62_500, sf: 7, cr: 5, txPower: 17 },
    ]);
    const applyRadioParams = vi.fn().mockResolvedValue(undefined);
    const result = await recoverPendingMeshcoreScan({
      key,
      getCurrentRadioParams: () => ({
        radioFreq: 920_000_000,
        radioBw: 250_000,
        radioSf: 10,
        radioCr: 5,
        txPower: 17,
      }),
      applyRadioParams,
    });
    expect(result).toEqual({ recovered: false, skipped: true, errors: [] });
    expect(applyRadioParams).not.toHaveBeenCalled();
    expect(listProfileScanRecoveries(key)).toEqual([]);
  });

  it('normalizes a kHz journal snapshot before restore and keeps the journal if migration fails', async () => {
    expect(
      normalizeMeshcoreScanSnapshot({
        freq: 910_525,
        bw: 250,
        sf: 11,
        cr: 5,
        txPower: 17,
      }),
    ).toEqual({ freq: 910_525_000, bw: 250_000, sf: 11, cr: 5, txPower: 17 });
    expect(
      normalizeMeshcoreScanSnapshot({
        freq: 910_525_000,
        bw: 250_000,
        sf: 11,
        cr: 5,
        txPower: 17,
      }),
    ).toEqual({ freq: 910_525_000, bw: 250_000, sf: 11, cr: 5, txPower: 17 });

    const key = 'meshcore:khz-journal';
    clearProfileScanRecovery(key);
    saveProfileScanRecovery(key, { freq: 910_525, bw: 250, sf: 11, cr: 5, txPower: 17 }, [
      { freq: 869_525_000, bw: 62_500, sf: 7, cr: 5, txPower: 17 },
    ]);
    const applyRadioParams = vi.fn().mockResolvedValue(undefined);
    const recovered = await recoverPendingMeshcoreScan({
      key,
      getCurrentRadioParams: () => ({
        radioFreq: 869_525,
        radioBw: 62.5,
        radioSf: 7,
        radioCr: 5,
        txPower: 17,
      }),
      applyRadioParams,
    });
    expect(recovered).toEqual({ recovered: true, skipped: false, errors: [] });
    expect(applyRadioParams).toHaveBeenCalledWith({
      freq: 910_525_000,
      bw: 250_000,
      sf: 11,
      cr: 5,
      txPower: 17,
    });

    saveProfileScanRecovery(key, { freq: 'bad' }, [
      { freq: 869_525_000, bw: 62_500, sf: 7, cr: 5, txPower: 17 },
    ]);
    const failed = await recoverPendingMeshcoreScan({
      key,
      getCurrentRadioParams: () => ({
        radioFreq: 869_525_000,
        radioBw: 62_500,
        radioSf: 7,
        radioCr: 5,
        txPower: 17,
      }),
      applyRadioParams,
    });
    expect(failed.errors).toEqual([
      'Pending MeshCore scan recovery journal could not be normalized.',
    ]);
    expect(listProfileScanRecoveries(key)).toHaveLength(1);
    clearProfileScanRecovery(key);
  });

  it('clears the pending journal after an operator radio write', async () => {
    const key = meshcoreScanRecoveryKey('radio-1');
    clearProfileScanRecovery(key);
    saveProfileScanRecovery(key, { freq: 915_000_000, bw: 250_000, sf: 10, cr: 5, txPower: 17 }, [
      { freq: 910_525_000, bw: 62_500, sf: 7, cr: 5, txPower: 17 },
    ]);
    clearMeshcoreScanRecoveryAfterOperatorWrite('radio-1');
    const applyRadioParams = vi.fn().mockResolvedValue(undefined);
    const result = await recoverPendingMeshcoreScan({
      key,
      getCurrentRadioParams: () => ({
        radioFreq: 910_525_000,
        radioBw: 62_500,
        radioSf: 7,
        radioCr: 5,
        txPower: 17,
      }),
      applyRadioParams,
    });
    expect(result).toEqual({ recovered: false, skipped: false, errors: [] });
    expect(applyRadioParams).not.toHaveBeenCalled();
  });
});
