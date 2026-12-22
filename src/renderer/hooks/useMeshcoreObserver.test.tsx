import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MESHCORE_OBSERVER_STORAGE_KEY } from '../lib/meshcoreObserverFlags';
import { saveMeshcoreObserverSettings } from '../lib/meshcoreObserverSettings';
import {
  resetMeshcoreObserverStoreForTests,
  useMeshcoreObserverStore,
} from '../stores/meshcoreObserverStore';
import { useMeshcoreObserver } from './useMeshcoreObserver';

const engine = vi.hoisted(() => ({ loaded: vi.fn(), start: vi.fn(), stop: vi.fn() }));

vi.mock('../lib/meshcoreObserverEngine', () => {
  engine.loaded();
  return {
    startMeshcoreObserver: () => {
      engine.start();
      return engine.stop;
    },
  };
});

const RUNTIME = {
  state: { status: 'configured' as const, firmwareVersion: 'v1.12.0', manufacturerModel: 'V3' },
  selfInfo: { name: 'Base', publicKey: new Uint8Array(32).fill(1), radioFreq: 910525 },
  meshcoreLocalStats: null,
  isRadioLinkClosed: () => false,
};

const ON = { enabled: true, topicPrefix: 'meshcore/DEN', analyzers: ['waev' as const] };

describe('useMeshcoreObserver', () => {
  beforeEach(() => {
    localStorage.removeItem(MESHCORE_OBSERVER_STORAGE_KEY);
    resetMeshcoreObserverStoreForTests();
    engine.start.mockClear();
    engine.stop.mockClear();
  });

  afterEach(() => {
    localStorage.removeItem(MESHCORE_OBSERVER_STORAGE_KEY);
  });

  it('never loads the observer while it is off, then starts it when turned on', async () => {
    const { unmount } = renderHook(() => {
      useMeshcoreObserver(RUNTIME);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(engine.loaded).not.toHaveBeenCalled();

    act(() => {
      saveMeshcoreObserverSettings(ON);
    });
    await vi.waitFor(() => {
      expect(engine.start).toHaveBeenCalledTimes(1);
    });
    // A later change is the engine's business; it must not start twice.
    act(() => {
      saveMeshcoreObserverSettings({ ...ON, enabled: false });
      saveMeshcoreObserverSettings(ON);
    });
    expect(engine.start).toHaveBeenCalledTimes(1);

    unmount();
    expect(engine.stop).toHaveBeenCalledTimes(1);
  });

  it('starts by itself at launch when it was left on', async () => {
    saveMeshcoreObserverSettings(ON);
    const { unmount } = renderHook(() => {
      useMeshcoreObserver(RUNTIME);
    });
    await vi.waitFor(() => {
      expect(engine.start).toHaveBeenCalledTimes(1);
    });
    unmount();
  });

  it('is mounted once, by App, with the MeshCore runtime', () => {
    const app = readFileSync(join(import.meta.dirname, '..', 'App.tsx'), 'utf-8');
    expect(app.split('useMeshcoreObserver(').length - 1).toBe(1);
    expect(app).toContain('useMeshcoreObserver(meshcoreRuntime);');
  });

  it('keeps the connected radio in the store', () => {
    const { rerender } = renderHook(
      (runtime: Parameters<typeof useMeshcoreObserver>[0]) => {
        useMeshcoreObserver(runtime);
      },
      { initialProps: RUNTIME },
    );
    expect(useMeshcoreObserverStore.getState().radio).toEqual({
      status: 'configured',
      firmwareVersion: 'v1.12.0',
      manufacturerModel: 'V3',
      selfInfo: RUNTIME.selfInfo,
      localStats: null,
      isLinkClosed: RUNTIME.isRadioLinkClosed,
    });
    const before = useMeshcoreObserverStore.getState().radio;
    rerender({ ...RUNTIME });
    expect(useMeshcoreObserverStore.getState().radio).toBe(before);
    rerender({ ...RUNTIME, state: { ...RUNTIME.state, status: 'disconnected' as never } });
    expect(useMeshcoreObserverStore.getState().radio?.status).toBe('disconnected');
  });
});
