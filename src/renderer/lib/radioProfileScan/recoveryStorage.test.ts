import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  clearProfileScanRecovery,
  listProfileScanRecoveries,
  saveProfileScanRecovery,
} from './recoveryStorage';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('profile scan recovery storage', () => {
  it('keeps a failed in-memory write authoritative over stale localStorage data', () => {
    const disk = new Map<string, string>();
    let failWrites = false;
    const localStorageMock = {
      getItem: vi.fn((key: string) => disk.get(key) ?? null),
      setItem: vi.fn((key: string, value: string) => {
        if (failWrites) throw new Error('quota exceeded');
        disk.set(key, value);
      }),
      removeItem: vi.fn((key: string) => {
        if (failWrites) throw new Error('quota exceeded');
        disk.delete(key);
      }),
    };
    vi.stubGlobal('localStorage', localStorageMock);
    clearProfileScanRecovery('meshcore:storage-test');

    saveProfileScanRecovery('meshcore:storage-test', { freq: 915_000_000 }, { freq: 910_525_000 });
    const persisted = localStorageMock.getItem('mesh-client:profileScanRecovery:v1');
    expect(persisted).not.toBeNull();

    failWrites = true;
    saveProfileScanRecovery('meshcore:storage-test', { freq: 915_000_000 }, { freq: 905_000_000 });
    expect(listProfileScanRecoveries('meshcore:')).toEqual([
      {
        key: 'meshcore:storage-test',
        snapshot: { freq: 915_000_000 },
        applied: { freq: 905_000_000 },
      },
    ]);

    failWrites = false;
    saveProfileScanRecovery('meshcore:storage-test', { freq: 915_000_000 }, { freq: 900_000_000 });
    expect(listProfileScanRecoveries('meshcore:')).toEqual([
      {
        key: 'meshcore:storage-test',
        snapshot: { freq: 915_000_000 },
        applied: { freq: 900_000_000 },
      },
    ]);
    expect(localStorageMock.setItem).toHaveBeenCalledTimes(3);
    expect(disk.get('mesh-client:profileScanRecovery:v1')).toContain('900000000');
    clearProfileScanRecovery('meshcore:storage-test');
  });
});
