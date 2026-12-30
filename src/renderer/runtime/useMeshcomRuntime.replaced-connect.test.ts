// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { connectionDriver } from '../lib/drivers/ConnectionDriver';
import { getMeshcomSession } from '../lib/sessions/meshcomSession';

/** Pending opens by host. */
const opens = vi.hoisted(() => new Map<string, (err: Error) => void>());

vi.mock('../hooks/openMeshComTransport', () => ({
  openMeshComTransport: (_type: string, opts: { host: string }) =>
    new Promise((_resolve, reject) => {
      opens.set(opts.host, reject);
    }),
}));

import { useMeshcomRuntime } from './useMeshcomRuntime';

describe('useMeshcomRuntime when a connect is replaced', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('leaves the newer connect alone when the cancelled one fails later', async () => {
    const { result, unmount } = renderHook(() => useMeshcomRuntime());
    const connect = async (host: string) => {
      let error: unknown = null;
      act(() => {
        void getMeshcomSession()
          .connect('tcp', host)
          .catch((e: unknown) => {
            error = e;
          });
      });
      await waitFor(() => {
        expect(opens.has(host)).toBe(true);
      });
      return () => error;
    };
    const firstError = await connect('10.0.0.7');
    await act(async () => {
      await result.current.disconnect();
    });
    const secondError = await connect('10.0.0.8');
    const disconnect = vi.spyOn(connectionDriver, 'disconnect').mockResolvedValue(undefined);
    const disconnectTransport = vi
      .spyOn(connectionDriver, 'disconnectTransport')
      .mockResolvedValue(undefined);

    await act(async () => {
      opens.get('10.0.0.7')!(new Error('connection timeout'));
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(firstError()).toBeInstanceOf(Error);
    });

    expect(secondError()).toBeNull();
    expect(result.current.state.status).toBe('connecting');
    expect(disconnect).not.toHaveBeenCalled();
    expect(disconnectTransport).not.toHaveBeenCalled();
    unmount();
  });
});
