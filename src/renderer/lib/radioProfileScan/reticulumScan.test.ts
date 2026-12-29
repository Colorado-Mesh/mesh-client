import { describe, expect, it, vi } from 'vitest';

import {
  clearProfileScanRecovery,
  listProfileScanRecoveries,
  saveProfileScanRecovery,
} from './recoveryStorage';
import {
  assertReticulumProxyOk,
  createReticulumScanDriver,
  fetchReticulumScanInterfaces,
  isReticulumRnodeScanInterface,
  normalizeReticulumInterfaceType,
  recoverPendingReticulumScans,
  reticulumScanSnapshotFromInterface,
} from './reticulumScan';

describe('Reticulum scan driver', () => {
  it('normalizes interface types and selects enabled RNode interfaces', () => {
    expect(normalizeReticulumInterfaceType('RNodeInterface')).toBe('rnode');
    expect(normalizeReticulumInterfaceType('rnode')).toBe('rnode');
    expect(isReticulumRnodeScanInterface({ enabled: true, type: 'RNodeInterface' })).toBe(true);
    expect(isReticulumRnodeScanInterface({ enabled: false, type: 'rnode' })).toBe(false);
    expect(isReticulumRnodeScanInterface({ enabled: true, type: 'TCPClientInterface' })).toBe(
      false,
    );
    expect(
      reticulumScanSnapshotFromInterface({
        id: 'a',
        name: 'A',
        type: 'rnode',
        enabled: true,
        frequency: 914_875_000,
        bandwidth: 125_000,
        spreading_factor: 8,
        coding_rate: 5,
        txpower: null,
      }),
    ).toEqual({
      interfaceName: 'A',
      frequency: 914_875_000,
      bandwidth: 125_000,
      spreading_factor: 8,
      coding_rate: 5,
      txpower: 7,
    });
    expect(
      reticulumScanSnapshotFromInterface({
        id: 'a',
        name: 'A',
        type: 'rnode',
        enabled: true,
        frequency: 914_875_000,
        bandwidth: null,
        spreading_factor: 8,
        coding_rate: 5,
      }),
    ).toBeNull();
  });

  it('fetches enabled RNode interfaces sorted by name', async () => {
    const proxyGet = vi.fn().mockResolvedValue({
      interfaces: [
        { id: 'z', name: 'Zulu', type: 'RNodeInterface', enabled: true },
        { id: 'a', name: 'Alpha', type: 'rnode', enabled: true },
        { id: 't', name: 'TCP', type: 'TCPClientInterface', enabled: true },
        { id: 'd', name: 'Disabled', type: 'rnode', enabled: false },
      ],
    });
    const rows = await fetchReticulumScanInterfaces(proxyGet);
    expect(rows.map((row) => row.id)).toEqual(['a', 'z']);
    expect(proxyGet).toHaveBeenCalledWith('/api/v1/interfaces');
  });

  it('patches an RNode interface per profile, detects interface announces, activates, and restores', async () => {
    const iface = {
      id: 'rnode-1',
      name: 'RNode',
      type: 'rnode',
      enabled: true,
      frequency: 914_875_000,
      bandwidth: 125_000,
      spreading_factor: 8,
      coding_rate: 5,
      txpower: 14,
    };
    const original = { ...iface };
    let peerCalls = 0;
    const proxyGet = vi.fn((path: string): Promise<unknown> => {
      if (path === '/api/v1/interfaces') return Promise.resolve({ interfaces: [{ ...iface }] });
      if (path === '/api/v1/peers') {
        peerCalls += 1;
        return Promise.resolve({
          peers:
            peerCalls === 1
              ? [
                  {
                    destination_hash: 'aa11',
                    display_name: 'Alpha',
                    last_seen: 100,
                    hops: 1,
                    interface: 'RNode',
                  },
                  {
                    destination_hash: 'dd44',
                    display_name: 'Other',
                    last_seen: 10,
                    hops: 1,
                    interface: 'TCP',
                  },
                ]
              : [
                  {
                    destination_hash: 'aa11',
                    display_name: 'Alpha',
                    last_seen: 120,
                    hops: 1,
                    interface: 'RNode',
                  },
                  {
                    destination_hash: 'bb22',
                    display_name: 'Beta',
                    last_seen: 50,
                    hops: 2,
                    interface: 'RNode',
                  },
                  {
                    destination_hash: 'cc33',
                    last_seen: 40,
                    interface: 'RNode',
                  },
                  {
                    destination_hash: 'ee55',
                    display_name: 'Via TCP',
                    last_seen: 80,
                    hops: 1,
                    interface: 'TCP',
                  },
                ],
        });
      }
      return Promise.reject(new Error(`unexpected GET ${path}`));
    });
    const proxyPut = vi.fn((_path: string, body: unknown): Promise<unknown> => {
      Object.assign(iface, body as Record<string, unknown>);
      return Promise.resolve({ ok: true });
    });
    const activate = vi.fn().mockResolvedValue(undefined);
    const driver = createReticulumScanDriver({
      interfaceId: 'rnode-1',
      proxyGet,
      proxyPut,
      activate,
    });
    await driver.prepare?.();
    await driver.applyProfile({
      id: 'rnode_us',
      protocol: 'reticulum',
      label: 'United States',
      frequencyHz: 910_525_000,
      bandwidthHz: 62_500,
      spreadingFactor: 7,
      codingRate: 5,
    });
    expect(proxyPut).toHaveBeenLastCalledWith('/api/v1/interfaces/rnode-1', {
      frequency: 910_525_000,
      bandwidth: 62_500,
      spreading_factor: 7,
      coding_rate: 5,
      txpower: 14,
      expected_rf: {
        frequency: 914_875_000,
        bandwidth: 125_000,
        spreading_factor: 8,
        coding_rate: 5,
        txpower: 14,
      },
    });
    expect(activate).toHaveBeenCalledTimes(1);
    expect(activate).toHaveBeenNthCalledWith(1, { suppressAnnounces: true });
    expect(await driver.collectHits(expect.objectContaining({ id: 'rnode_us' }), 0)).toEqual([
      { id: 'aa11', name: 'Alpha', hops: 1 },
      { id: 'bb22', name: 'Beta', hops: 2 },
      { id: 'cc33', name: 'cc33' },
    ]);
    await driver.restore();
    expect(proxyPut).toHaveBeenLastCalledWith('/api/v1/interfaces/rnode-1', {
      frequency: original.frequency,
      bandwidth: original.bandwidth,
      spreading_factor: original.spreading_factor,
      coding_rate: original.coding_rate,
      txpower: original.txpower,
      expected_rf: {
        frequency: 910_525_000,
        bandwidth: 62_500,
        spreading_factor: 7,
        coding_rate: 5,
        txpower: original.txpower,
      },
    });
    expect(activate).toHaveBeenCalledTimes(2);
    expect(activate.mock.calls[1]).toEqual([]);
    expect(listProfileScanRecoveries('reticulum:')).toEqual([]);
  });

  it('surfaces sidecar ok:false responses for apply and restore', async () => {
    const iface = {
      id: 'rnode-1',
      name: 'RNode',
      type: 'rnode',
      enabled: true,
      frequency: 914_875_000,
      bandwidth: 125_000,
      spreading_factor: 8,
      coding_rate: 5,
      txpower: 14,
    };
    const proxyGet = vi.fn().mockResolvedValue({ interfaces: [iface], peers: [] });
    const proxyPut = vi.fn().mockResolvedValue({ ok: false, error: 'validation rejected patch' });
    const activate = vi.fn().mockResolvedValue(undefined);
    const driver = createReticulumScanDriver({
      interfaceId: 'rnode-1',
      proxyGet,
      proxyPut,
      activate,
    });
    await driver.prepare?.();
    await expect(
      driver.applyProfile({
        id: 'rnode_us',
        protocol: 'reticulum',
        label: 'United States',
        frequencyHz: 910_525_000,
        bandwidthHz: 62_500,
        spreadingFactor: 7,
        codingRate: 5,
      }),
    ).rejects.toThrow('validation rejected patch');
    expect(activate).not.toHaveBeenCalled();
    expect(() => {
      assertReticulumProxyOk({ ok: false, error: 'denied' }, 'fallback');
    }).toThrow('denied');
    expect(() => {
      assertReticulumProxyOk({ ok: true }, 'fallback');
    }).not.toThrow();
  });

  it('recovers interrupted scans only when the interface still holds the scan profile', async () => {
    clearProfileScanRecovery('reticulum:rnode-recover');
    const snapshot = {
      interfaceName: 'RNode',
      frequency: 914_875_000,
      bandwidth: 125_000,
      spreading_factor: 8,
      coding_rate: 5,
      txpower: 14,
    };
    const applied = {
      frequency: 910_525_000,
      bandwidth: 62_500,
      spreading_factor: 7,
      coding_rate: 5,
      txpower: 14,
    };
    saveProfileScanRecovery('reticulum:rnode-recover', snapshot, applied);
    const iface = {
      id: 'rnode-recover',
      name: 'RNode',
      type: 'rnode',
      enabled: true,
      ...applied,
      txpower: 14,
    };
    const proxyGet = vi.fn().mockResolvedValue({ interfaces: [iface] });
    const proxyPut = vi.fn((_path: string, body: unknown): Promise<unknown> => {
      Object.assign(iface, body as Record<string, unknown>);
      return Promise.resolve({ ok: true });
    });
    const activate = vi.fn().mockResolvedValue(undefined);
    const result = await recoverPendingReticulumScans({ proxyGet, proxyPut, activate });
    expect(result).toEqual({ recovered: ['RNode'], skipped: [], errors: [] });
    expect(proxyPut).toHaveBeenCalledWith('/api/v1/interfaces/rnode-recover', {
      frequency: snapshot.frequency,
      bandwidth: snapshot.bandwidth,
      spreading_factor: snapshot.spreading_factor,
      coding_rate: snapshot.coding_rate,
      txpower: snapshot.txpower,
      expected_rf: applied,
    });
    expect(activate).toHaveBeenCalledTimes(1);
    expect(listProfileScanRecoveries('reticulum:')).toEqual([]);
  });

  it('refuses to restore over interface settings changed after the scan applied them', async () => {
    clearProfileScanRecovery('reticulum:rnode-conflict');
    const iface = {
      id: 'rnode-conflict',
      name: 'RNode',
      type: 'rnode',
      enabled: true,
      frequency: 914_875_000,
      bandwidth: 125_000,
      spreading_factor: 8,
      coding_rate: 5,
      txpower: 14,
    };
    const proxyGet = vi.fn(() => Promise.resolve({ interfaces: [{ ...iface }], peers: [] }));
    const proxyPut = vi.fn((_path: string, body: unknown): Promise<unknown> => {
      Object.assign(iface, body as Record<string, unknown>);
      return Promise.resolve({ ok: true });
    });
    const activate = vi.fn().mockResolvedValue(undefined);
    const driver = createReticulumScanDriver({
      interfaceId: 'rnode-conflict',
      proxyGet,
      proxyPut,
      activate,
    });
    await driver.prepare?.();
    await driver.applyProfile({
      id: 'rnode_scan',
      protocol: 'reticulum',
      label: 'Test',
      frequencyHz: 910_525_000,
      bandwidthHz: 62_500,
      spreadingFactor: 7,
      codingRate: 5,
    });
    // Operator edits the interface from another panel before cleanup.
    iface.frequency = 920_000_000;
    await expect(driver.restore()).rejects.toThrow('changed during the scan');
    expect(iface.frequency).toBe(920_000_000);
    expect(activate).toHaveBeenCalledTimes(1);
    expect(listProfileScanRecoveries('reticulum:')).toEqual([]);
  });
  it('fails prepare when interface is missing or incomplete', async () => {
    const proxyGet = vi.fn().mockResolvedValue({ interfaces: [] });
    const driver = createReticulumScanDriver({
      interfaceId: 'missing',
      proxyGet,
      proxyPut: vi.fn(),
      activate: vi.fn().mockResolvedValue(undefined),
    });
    await expect(driver.prepare?.()).rejects.toThrow(
      'Selected RNode interface has no complete RF snapshot',
    );
  });

  it('preserves a TX-power-only operator edit instead of restoring the snapshot', async () => {
    clearProfileScanRecovery('reticulum:rnode-tx-conflict');
    const iface = {
      id: 'rnode-tx-conflict',
      name: 'RNode',
      type: 'rnode',
      enabled: true,
      frequency: 914_875_000,
      bandwidth: 125_000,
      spreading_factor: 8,
      coding_rate: 5,
      txpower: 14,
    };
    const proxyGet = vi.fn(() => Promise.resolve({ interfaces: [{ ...iface }], peers: [] }));
    const proxyPut = vi.fn((_path: string, body: unknown): Promise<unknown> => {
      const patch = { ...(body as Record<string, unknown>) };
      delete patch.expected_rf;
      Object.assign(iface, patch);
      return Promise.resolve({ ok: true });
    });
    const activate = vi.fn().mockResolvedValue(undefined);
    const driver = createReticulumScanDriver({
      interfaceId: 'rnode-tx-conflict',
      proxyGet,
      proxyPut,
      activate,
    });
    await driver.prepare?.();
    await driver.applyProfile({
      id: 'rnode_us',
      protocol: 'reticulum',
      label: 'United States',
      frequencyHz: 910_525_000,
      bandwidthHz: 62_500,
      spreadingFactor: 7,
      codingRate: 5,
    });
    iface.txpower = 20;
    await expect(driver.restore()).rejects.toThrow('changed during the scan');
    expect(iface.txpower).toBe(20);
    expect(listProfileScanRecoveries('reticulum:')).toEqual([]);
  });

  it('keeps a recovery record when activation fails and retries activation later', async () => {
    clearProfileScanRecovery('reticulum:rnode-activate');
    const snapshot = {
      interfaceName: 'RNode',
      frequency: 914_875_000,
      bandwidth: 125_000,
      spreading_factor: 8,
      coding_rate: 5,
      txpower: 14,
    };
    const applied = {
      frequency: 910_525_000,
      bandwidth: 62_500,
      spreading_factor: 7,
      coding_rate: 5,
      txpower: 14,
    };
    saveProfileScanRecovery('reticulum:rnode-activate', snapshot, applied);
    const proxyGet = vi.fn().mockResolvedValue({
      interfaces: [
        { id: 'rnode-activate', name: 'RNode', type: 'rnode', enabled: true, ...snapshot },
      ],
    });
    const proxyPut = vi.fn().mockResolvedValue({ ok: true });
    const activate = vi.fn().mockRejectedValueOnce(new Error('stack restart failed'));
    const first = await recoverPendingReticulumScans({ proxyGet, proxyPut, activate });
    expect(first.errors).toEqual(['stack restart failed']);
    expect(proxyPut).not.toHaveBeenCalled();
    expect(listProfileScanRecoveries('reticulum:')).toHaveLength(1);

    activate.mockResolvedValueOnce(undefined);
    const second = await recoverPendingReticulumScans({ proxyGet, proxyPut, activate });
    expect(second).toEqual({ recovered: ['RNode'], skipped: [], errors: [] });
    expect(proxyPut).not.toHaveBeenCalled();
    expect(activate).toHaveBeenCalledTimes(2);
    expect(listProfileScanRecoveries('reticulum:')).toEqual([]);
  });

  it('journals recovery before the mutating scan PUT', async () => {
    clearProfileScanRecovery('reticulum:rnode-journal');
    const iface = {
      id: 'rnode-journal',
      name: 'RNode',
      type: 'rnode',
      enabled: true,
      frequency: 914_875_000,
      bandwidth: 125_000,
      spreading_factor: 8,
      coding_rate: 5,
      txpower: 14,
    };
    const proxyGet = vi.fn((path: string): Promise<unknown> => {
      if (path === '/api/v1/interfaces') return Promise.resolve({ interfaces: [{ ...iface }] });
      return Promise.resolve({ peers: [] });
    });
    const proxyPut = vi.fn((_path: string, body: unknown): Promise<unknown> => {
      expect(listProfileScanRecoveries('reticulum:rnode-journal')).toHaveLength(1);
      const patch = { ...(body as Record<string, unknown>) };
      delete patch.expected_rf;
      Object.assign(iface, patch);
      return Promise.resolve({ ok: true });
    });
    const driver = createReticulumScanDriver({
      interfaceId: 'rnode-journal',
      proxyGet,
      proxyPut,
      activate: vi.fn().mockResolvedValue(undefined),
    });
    await driver.prepare?.();
    await driver.applyProfile({
      id: 'rnode_us',
      protocol: 'reticulum',
      label: 'United States',
      frequencyHz: 910_525_000,
      bandwidthHz: 62_500,
      spreadingFactor: 7,
      codingRate: 5,
    });
    expect(proxyPut).toHaveBeenCalled();
    clearProfileScanRecovery('reticulum:rnode-journal');
  });

  it('keeps acknowledged profile A recoverable while profile B PUT outcome is unknown', async () => {
    clearProfileScanRecovery('reticulum:rnode-pending');
    const iface = {
      id: 'rnode-pending',
      name: 'RNode',
      type: 'rnode',
      enabled: true,
      frequency: 914_875_000,
      bandwidth: 125_000,
      spreading_factor: 8,
      coding_rate: 5,
      txpower: 14,
    };
    let putCount = 0;
    const proxyGet = vi.fn((path: string): Promise<unknown> => {
      if (path === '/api/v1/interfaces') return Promise.resolve({ interfaces: [{ ...iface }] });
      return Promise.resolve({ peers: [] });
    });
    const proxyPut = vi.fn((_path: string, body: unknown): Promise<unknown> => {
      putCount += 1;
      if (putCount === 2) return Promise.reject(new Error('put B failed'));
      const patch = { ...(body as Record<string, unknown>) };
      delete patch.expected_rf;
      Object.assign(iface, patch);
      return Promise.resolve({ ok: true });
    });
    const driver = createReticulumScanDriver({
      interfaceId: 'rnode-pending',
      proxyGet,
      proxyPut,
      activate: vi.fn().mockResolvedValue(undefined),
    });
    await driver.prepare?.();
    await driver.applyProfile({
      id: 'profile-a',
      protocol: 'reticulum',
      label: 'A',
      frequencyHz: 910_525_000,
      bandwidthHz: 62_500,
      spreadingFactor: 7,
      codingRate: 5,
    });
    let failRollbackGet = false;
    proxyGet.mockImplementation((path: string): Promise<unknown> => {
      if (path === '/api/v1/interfaces') {
        if (failRollbackGet) return Promise.reject(new Error('rollback get failed'));
        return Promise.resolve({ interfaces: [{ ...iface }] });
      }
      return Promise.resolve({ peers: [] });
    });
    proxyPut.mockImplementation((_path: string, body: unknown): Promise<unknown> => {
      putCount += 1;
      if (putCount === 2) {
        failRollbackGet = true;
        return Promise.reject(new Error('put B failed'));
      }
      const patch = { ...(body as Record<string, unknown>) };
      delete patch.expected_rf;
      Object.assign(iface, patch);
      return Promise.resolve({ ok: true });
    });
    await expect(
      driver.applyProfile({
        id: 'profile-b',
        protocol: 'reticulum',
        label: 'B',
        frequencyHz: 869_525_000,
        bandwidthHz: 125_000,
        spreadingFactor: 8,
        codingRate: 5,
      }),
    ).rejects.toThrow('put B failed');
    const journal = listProfileScanRecoveries('reticulum:rnode-pending');
    expect(journal).toHaveLength(1);
    expect(journal[0]?.applied).toEqual([
      {
        frequency: 910_525_000,
        bandwidth: 62_500,
        spreading_factor: 7,
        coding_rate: 5,
        txpower: 14,
      },
      {
        frequency: 869_525_000,
        bandwidth: 125_000,
        spreading_factor: 8,
        coding_rate: 5,
        txpower: 14,
      },
    ]);
    proxyGet.mockImplementation((path: string): Promise<unknown> => {
      if (path === '/api/v1/interfaces') return Promise.resolve({ interfaces: [{ ...iface }] });
      return Promise.resolve({ peers: [] });
    });
    await driver.restore();
    expect(iface.frequency).toBe(914_875_000);
    expect(listProfileScanRecoveries('reticulum:rnode-pending')).toEqual([]);
  });

  it('rethrows the original PUT error when the rollback GET fails', async () => {
    const iface = {
      id: 'rnode-put-get',
      name: 'RNode',
      type: 'rnode',
      enabled: true,
      frequency: 914_875_000,
      bandwidth: 125_000,
      spreading_factor: 8,
      coding_rate: 5,
      txpower: 14,
    };
    let getCount = 0;
    const proxyGet = vi.fn((path: string): Promise<unknown> => {
      if (path !== '/api/v1/interfaces') return Promise.resolve({ peers: [] });
      getCount += 1;
      if (getCount > 2) return Promise.reject(new Error('rollback get failed'));
      return Promise.resolve({ interfaces: [{ ...iface }] });
    });
    const driver = createReticulumScanDriver({
      interfaceId: 'rnode-put-get',
      proxyGet,
      proxyPut: vi.fn().mockRejectedValue(new Error('put failed')),
      activate: vi.fn().mockResolvedValue(undefined),
    });
    await driver.prepare?.();
    await expect(
      driver.applyProfile({
        id: 'rnode_us',
        protocol: 'reticulum',
        label: 'United States',
        frequencyHz: 910_525_000,
        bandwidthHz: 62_500,
        spreadingFactor: 7,
        codingRate: 5,
      }),
    ).rejects.toThrow('put failed');
    expect(listProfileScanRecoveries('reticulum:rnode-put-get')).toHaveLength(1);
    clearProfileScanRecovery('reticulum:rnode-put-get');
  });

  it('restores a disabled RNode and keeps the journal when the interface is absent', async () => {
    clearProfileScanRecovery('reticulum:rnode-disabled');
    const snapshot = {
      interfaceName: 'RNode',
      frequency: 914_875_000,
      bandwidth: 125_000,
      spreading_factor: 8,
      coding_rate: 5,
      txpower: 14,
    };
    const applied = {
      frequency: 910_525_000,
      bandwidth: 62_500,
      spreading_factor: 7,
      coding_rate: 5,
      txpower: 14,
    };
    saveProfileScanRecovery('reticulum:rnode-disabled', snapshot, applied);
    const iface = {
      id: 'rnode-disabled',
      name: 'RNode',
      type: 'rnode',
      enabled: false,
      ...applied,
    };
    const proxyGet = vi.fn().mockResolvedValue({ interfaces: [iface] });
    const proxyPut = vi.fn((_path: string, body: unknown): Promise<unknown> => {
      Object.assign(iface, body as Record<string, unknown>);
      return Promise.resolve({ ok: true });
    });
    const activate = vi.fn().mockResolvedValue(undefined);
    const restored = await recoverPendingReticulumScans({ proxyGet, proxyPut, activate });
    expect(restored).toEqual({ recovered: ['RNode'], skipped: [], errors: [] });
    expect(proxyPut).toHaveBeenCalled();

    saveProfileScanRecovery('reticulum:rnode-missing', snapshot, applied);
    const missing = await recoverPendingReticulumScans({
      proxyGet: vi.fn().mockResolvedValue({ interfaces: [] }),
      proxyPut,
      activate,
    });
    expect(missing).toEqual({ recovered: [], skipped: [], errors: [] });
    expect(listProfileScanRecoveries('reticulum:rnode-missing')).toHaveLength(1);
    clearProfileScanRecovery('reticulum:rnode-missing');
  });

  it('skips recovery without an error when interface settings already changed', async () => {
    clearProfileScanRecovery('reticulum:rnode-skip');
    saveProfileScanRecovery(
      'reticulum:rnode-skip',
      {
        interfaceName: 'RNode',
        frequency: 914_875_000,
        bandwidth: 125_000,
        spreading_factor: 8,
        coding_rate: 5,
        txpower: 14,
      },
      {
        frequency: 910_525_000,
        bandwidth: 62_500,
        spreading_factor: 7,
        coding_rate: 5,
        txpower: 14,
      },
    );
    const result = await recoverPendingReticulumScans({
      proxyGet: vi.fn().mockResolvedValue({
        interfaces: [
          {
            id: 'rnode-skip',
            name: 'RNode',
            type: 'rnode',
            enabled: true,
            frequency: 920_000_000,
            bandwidth: 125_000,
            spreading_factor: 8,
            coding_rate: 5,
            txpower: 14,
          },
        ],
      }),
      proxyPut: vi.fn(),
      activate: vi.fn(),
    });
    expect(result).toEqual({ recovered: [], skipped: ['RNode'], errors: [] });
    expect(listProfileScanRecoveries('reticulum:rnode-skip')).toEqual([]);
  });
});
