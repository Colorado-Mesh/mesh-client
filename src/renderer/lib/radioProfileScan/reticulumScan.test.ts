import { describe, expect, it, vi } from 'vitest';

import {
  createReticulumScanDriver,
  fetchReticulumScanInterfaces,
  isReticulumRnodeScanInterface,
  normalizeReticulumInterfaceType,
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

  it('patches an RNode interface per profile, detects new announces, and restores', async () => {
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
    let peerCalls = 0;
    const proxyGet = vi.fn((path: string): Promise<unknown> => {
      if (path === '/api/v1/interfaces') return Promise.resolve({ interfaces: [iface] });
      if (path === '/api/v1/peers') {
        peerCalls += 1;
        return Promise.resolve({
          peers:
            peerCalls === 1
              ? [{ destination_hash: 'aa11', display_name: 'Alpha', last_seen: 100, hops: 1 }]
              : [
                  { destination_hash: 'aa11', display_name: 'Alpha', last_seen: 120, hops: 1 },
                  { destination_hash: 'bb22', display_name: 'Beta', last_seen: 50, hops: 2 },
                  { destination_hash: 'cc33', last_seen: 40 },
                ],
        });
      }
      return Promise.reject(new Error(`unexpected GET ${path}`));
    });
    const proxyPut = vi.fn().mockResolvedValue({});
    const driver = createReticulumScanDriver({
      interfaceId: 'rnode-1',
      proxyGet,
      proxyPut,
    });
    await driver.prepare?.();
    await driver.applyProfile({
      id: 'rnode_us',
      protocol: 'reticulum',
      label: 'United States',
      frequencyHz: 914_875_000,
      bandwidthHz: 125_000,
      spreadingFactor: 8,
      codingRate: 5,
    });
    expect(proxyPut).toHaveBeenLastCalledWith('/api/v1/interfaces/rnode-1', {
      frequency: 914_875_000,
      bandwidth: 125_000,
      spreading_factor: 8,
      coding_rate: 5,
      txpower: 14,
    });
    expect(await driver.collectHits(expect.objectContaining({ id: 'rnode_us' }), 0)).toEqual([
      { id: 'aa11', name: 'Alpha', detail: '1 hop' },
      { id: 'bb22', name: 'Beta', detail: '2 hops' },
      { id: 'cc33', name: 'cc33' },
    ]);
    await driver.restore();
    expect(proxyPut).toHaveBeenLastCalledWith('/api/v1/interfaces/rnode-1', {
      frequency: 914_875_000,
      bandwidth: 125_000,
      spreading_factor: 8,
      coding_rate: 5,
      txpower: 14,
    });
  });

  it('fails prepare when interface is missing or incomplete', async () => {
    const proxyGet = vi.fn().mockResolvedValue({ interfaces: [] });
    const driver = createReticulumScanDriver({
      interfaceId: 'missing',
      proxyGet,
      proxyPut: vi.fn(),
    });
    await expect(driver.prepare?.()).rejects.toThrow(
      'Selected RNode interface has no complete RF snapshot',
    );
  });
});
