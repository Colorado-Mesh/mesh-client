import { describe, expect, it } from 'vitest';

import { isColoradoMeshObserverAreaAllowed } from './meshcoreObserver';

describe('isColoradoMeshObserverAreaAllowed', () => {
  it('accepts meshcore/test explicitly', () => {
    expect(isColoradoMeshObserverAreaAllowed('meshcore/test')).toBe(true);
    expect(isColoradoMeshObserverAreaAllowed('  MESHCORE/TEST  ')).toBe(true);
  });

  it('rejects areas on the Colorado broker blocklist (e.g. WBU)', () => {
    expect(isColoradoMeshObserverAreaAllowed('meshcore/WBU')).toBe(false);
    expect(isColoradoMeshObserverAreaAllowed('meshcore/SEA')).toBe(false);
  });

  it('accepts the broker allowlist and rejects malformed prefixes', () => {
    expect(isColoradoMeshObserverAreaAllowed('meshcore/DEN')).toBe(true);
    expect(isColoradoMeshObserverAreaAllowed('meshcore/COS')).toBe(true);
    expect(isColoradoMeshObserverAreaAllowed('meshcore/den')).toBe(true);
    expect(isColoradoMeshObserverAreaAllowed('')).toBe(false);
    expect(isColoradoMeshObserverAreaAllowed('meshcore')).toBe(false);
    expect(isColoradoMeshObserverAreaAllowed('meshcore/DEN/extra')).toBe(false);
    expect(isColoradoMeshObserverAreaAllowed('other/DEN')).toBe(false);
  });
});
