// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { connectionDriver } from '../lib/drivers/ConnectionDriver';
import { getMeshcomSession } from '../lib/sessions/meshcomSession';

const openGate = vi.hoisted(() => {
  let resolveOpen: (value: {
    driverIdentityId: string;
    transportId: string;
    handle: object;
  }) => void = () => {};
  const pending = new Promise<{
    driverIdentityId: string;
    transportId: string;
    handle: object;
  }>((resolve) => {
    resolveOpen = resolve;
  });
  return {
    pending,
    resolveOpen,
    open: vi.fn(),
  };
});

vi.mock('../hooks/openMeshComTransport', () => ({
  openMeshComTransport: (...args: unknown[]) => {
    openGate.open(...args);
    return openGate.pending;
  },
}));

import { useMeshcomRuntime } from './useMeshcomRuntime';

describe('useMeshcomRuntime disconnect during open', () => {
  beforeEach(() => {
    openGate.open.mockClear();
  });

  it('does not attach an open that resolves after disconnect', async () => {
    const release = vi
      .spyOn(connectionDriver, 'retireOpenTransport')
      .mockResolvedValue({ liveSibling: false, samePortSibling: false });
    const { result, unmount } = renderHook(() => useMeshcomRuntime());
    let connectPromise: Promise<void> = Promise.resolve();
    act(() => {
      connectPromise = getMeshcomSession().connect('udp', '10.1.2.3');
      void connectPromise.catch(() => {});
    });
    await waitFor(() => {
      expect(openGate.open).toHaveBeenCalled();
    });

    await act(async () => {
      await result.current.disconnect();
    });
    expect(result.current.state.status).toBe('disconnected');

    await act(async () => {
      openGate.resolveOpen({
        driverIdentityId: 'meshcom-id',
        transportId: 'late-transport',
        handle: {},
      });
      await connectPromise;
    });

    expect(result.current.state.status).toBe('disconnected');
    expect(release).toHaveBeenCalledWith('late-transport', expect.anything());
    release.mockRestore();
    unmount();
  });
});
