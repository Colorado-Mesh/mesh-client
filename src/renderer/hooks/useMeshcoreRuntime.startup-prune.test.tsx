import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@liamcottle/meshcore.js', () => ({
  CayenneLpp: { parse: vi.fn().mockReturnValue([]) },
  Connection: class {
    close = vi.fn().mockResolvedValue(undefined);
    on() {
      return undefined;
    }
    off() {
      return undefined;
    }
    once() {
      return undefined;
    }
    emit() {
      return undefined;
    }
  },
  SerialConnection: class {
    close = vi.fn().mockResolvedValue(undefined);
  },
  WebSerialConnection: class {
    close = vi.fn().mockResolvedValue(undefined);
  },
}));

import {
  hasMeshcoreColdStoreHydrated,
  resetMeshcoreColdStoreHydratedForTests,
} from '../lib/meshcoreColdStoreHydration';
import { resetStartupDbPruneForTests, runStartupDbPrune } from '../lib/startupDbPrune';
import { type ConsoleWarnMock, mockConsoleWarn } from '../lib/vitestConsoleMock';
import { useMeshcoreRuntime } from '../runtime/useMeshcoreRuntime';
import { resetMeshcoreRuntimeElectronMocks } from '../vitestClearHelpers';

describe('useMeshcoreRuntime mount load and the startup prune', () => {
  let warn: ConsoleWarnMock;

  beforeEach(() => {
    warn = mockConsoleWarn();
    resetMeshcoreRuntimeElectronMocks();
    resetStartupDbPruneForTests();
    resetMeshcoreColdStoreHydratedForTests();
    vi.mocked(window.electronAPI.db.migrateRfStubNodes).mockResolvedValue(0);
  });

  afterEach(() => {
    resetStartupDbPruneForTests();
    vi.mocked(window.electronAPI.db.migrateRfStubNodes).mockResolvedValue(0);
    warn.restore();
  });

  it('reads contacts and messages only after the startup prune settles', async () => {
    let releasePrune: () => void = () => undefined;
    vi.mocked(window.electronAPI.db.migrateRfStubNodes).mockReturnValue(
      new Promise<number>((resolve) => {
        releasePrune = () => {
          resolve(0);
        };
      }),
    );
    let pruneSettled = false;
    const prune = runStartupDbPrune().finally(() => {
      pruneSettled = true;
    });

    renderHook(() => useMeshcoreRuntime());
    await act(async () => {});

    // The prune is still running, so the mount load must not have read SQLite yet.
    expect(pruneSettled).toBe(false);
    expect(window.electronAPI.db.getMeshcoreIdentityHydration).not.toHaveBeenCalled();

    releasePrune();
    await act(async () => {
      await prune;
    });
    await act(async () => {});

    expect(window.electronAPI.db.getMeshcoreIdentityHydration).toHaveBeenCalled();
  });

  it('reads at mount without waiting when no startup prune has started', async () => {
    renderHook(() => useMeshcoreRuntime());
    await act(async () => {});

    expect(window.electronAPI.db.getMeshcoreIdentityHydration).toHaveBeenCalled();
  });

  it('claims legacy MeshCore rows for the mount identity before reading its snapshot', async () => {
    vi.mocked(window.electronAPI.db.claimLegacyMtMcIdentity).mockClear();
    renderHook(() => useMeshcoreRuntime());
    await act(async () => {});

    const claim = vi.mocked(window.electronAPI.db.claimLegacyMtMcIdentity);
    const snapshot = vi.mocked(window.electronAPI.db.getMeshcoreIdentityHydration);
    expect(claim).toHaveBeenCalled();
    expect(claim.mock.calls[0]?.[0]).toBe('meshcore');
    // App skips its claim+hydrate when the mount snapshot lands, so the claim must come first.
    expect(claim.mock.calls[0]?.[1]).toBe(snapshot.mock.calls[0]?.[0]);
    expect(claim.mock.invocationCallOrder[0]).toBeLessThan(snapshot.mock.invocationCallOrder[0]);
  });

  it('marks the mount identity cold-hydrated only after a successful legacy claim', async () => {
    vi.mocked(window.electronAPI.db.claimLegacyMtMcIdentity).mockResolvedValue({
      messages: 0,
      contacts: 0,
    });
    renderHook(() => useMeshcoreRuntime());
    await act(async () => {});

    const id = vi.mocked(window.electronAPI.db.getMeshcoreIdentityHydration).mock.calls[0]?.[0];
    expect(hasMeshcoreColdStoreHydrated(id)).toBe(true);
  });

  it('leaves the mount identity unmarked when the legacy claim fails so App falls back', async () => {
    vi.mocked(window.electronAPI.db.claimLegacyMtMcIdentity).mockRejectedValueOnce(
      new Error('db busy'),
    );
    renderHook(() => useMeshcoreRuntime());
    await act(async () => {});

    const snapshot = vi.mocked(window.electronAPI.db.getMeshcoreIdentityHydration);
    expect(snapshot).toHaveBeenCalled();
    expect(hasMeshcoreColdStoreHydrated(snapshot.mock.calls[0]?.[0])).toBe(false);
  });
});
