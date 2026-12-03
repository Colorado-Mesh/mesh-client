// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  clampTopologyMaxHops,
  DEFAULT_TOPOLOGY_MAX_HOPS,
  readTopologyMaxHops,
  topologyMaxHopsStorageKey,
  writeTopologyMaxHops,
} from './topologyMaxHopsStorage';

describe('topologyMaxHopsStorage', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('defaults to 2 hops when nothing is stored', () => {
    expect(readTopologyMaxHops('reticulum')).toBe(DEFAULT_TOPOLOGY_MAX_HOPS);
    expect(readTopologyMaxHops('meshtastic')).toBe(2);
    expect(readTopologyMaxHops('meshcore')).toBe(2);
    expect(readTopologyMaxHops('meshcom')).toBe(2);
  });

  it('round-trips numeric hops and Show all (null) independently per protocol', () => {
    writeTopologyMaxHops('reticulum', 5);
    writeTopologyMaxHops('meshcore', null);
    writeTopologyMaxHops('meshtastic', 1);

    expect(readTopologyMaxHops('reticulum')).toBe(5);
    expect(readTopologyMaxHops('meshcore')).toBeNull();
    expect(readTopologyMaxHops('meshtastic')).toBe(1);
    expect(readTopologyMaxHops('meshcom')).toBe(DEFAULT_TOPOLOGY_MAX_HOPS);
  });

  it('falls back to default for corrupt or out-of-range stored values', () => {
    for (const bad of ['', '0', '-3', '129', 'abc', '2hops', 'NaN']) {
      localStorage.setItem(topologyMaxHopsStorageKey('reticulum'), bad);
      expect(readTopologyMaxHops('reticulum')).toBe(DEFAULT_TOPOLOGY_MAX_HOPS);
    }
  });

  it('ignores non-finite writes and clamps numeric writes to [1, 128]', () => {
    writeTopologyMaxHops('reticulum', Number.NaN);
    expect(localStorage.getItem(topologyMaxHopsStorageKey('reticulum'))).toBeNull();

    writeTopologyMaxHops('reticulum', 0);
    expect(readTopologyMaxHops('reticulum')).toBe(1);

    writeTopologyMaxHops('reticulum', 200);
    expect(readTopologyMaxHops('reticulum')).toBe(128);
  });

  it('falls back gracefully when localStorage throws', () => {
    const getSpy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    const setSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    try {
      expect(readTopologyMaxHops('reticulum')).toBe(DEFAULT_TOPOLOGY_MAX_HOPS);
      expect(() => {
        writeTopologyMaxHops('reticulum', 3);
      }).not.toThrow();
    } finally {
      getSpy.mockRestore();
      setSpy.mockRestore();
    }
  });

  it('clamps numeric values to available presets while preserving null', () => {
    expect(clampTopologyMaxHops(null, [1, 2, 3, 5, 7])).toBeNull();
    expect(clampTopologyMaxHops(3, [1, 2, 3, 5, 7])).toBe(3);
    expect(clampTopologyMaxHops(16, [1, 2, 3, 5, 7])).toBe(7);
    expect(clampTopologyMaxHops(4, [1, 2, 3, 5, 7])).toBe(3);
    expect(clampTopologyMaxHops(0, [1, 2, 3])).toBe(1);
    expect(clampTopologyMaxHops(2, [])).toBeNull();
  });
});
