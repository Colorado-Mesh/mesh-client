import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { MeshCoreChannelRaw } from './meshcore/meshcoreHookTypes';
import { readRadioChannels } from './meshcore/meshcoreRadioChatSync';
import { fetchMeshcoreInitChannels, readMeshcoreChannelsWithRetry } from './meshcoreChannelFetch';

vi.mock('./meshcore/meshcoreRadioChatSync', async (importOriginal) => {
  // eslint-disable-next-line @typescript-eslint/consistent-type-imports -- vi.importOriginal needs typeof import()
  const actual = await importOriginal<typeof import('./meshcore/meshcoreRadioChatSync')>();
  return {
    ...actual,
    readRadioChannels: vi.fn(),
    runRadioChatOperation: vi.fn((_conn: unknown, work: () => Promise<unknown>) => work()),
  };
});

describe('readMeshcoreChannelsWithRetry', () => {
  it('returns the first non-empty snapshot without retrying', async () => {
    const readOnce = vi.fn().mockResolvedValue([{ name: 'Public' }]);

    await expect(readMeshcoreChannelsWithRetry(readOnce, { delayMs: 0 })).resolves.toEqual([
      { name: 'Public' },
    ]);
    expect(readOnce).toHaveBeenCalledTimes(1);
  });

  it('re-reads an empty snapshot until the radio answers', async () => {
    const readOnce = vi
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValue([{ name: 'Public' }]);

    await expect(
      readMeshcoreChannelsWithRetry(readOnce, { delayMs: 0, attempts: 3 }),
    ).resolves.toEqual([{ name: 'Public' }]);
    expect(readOnce).toHaveBeenCalledTimes(3);
  });

  it('returns the last empty snapshot once attempts are exhausted', async () => {
    const readOnce = vi.fn().mockResolvedValue([]);

    await expect(
      readMeshcoreChannelsWithRetry(readOnce, { delayMs: 0, attempts: 2 }),
    ).resolves.toEqual([]);
    expect(readOnce).toHaveBeenCalledTimes(2);
  });

  it('stops retrying when the setup is cancelled', async () => {
    const readOnce = vi.fn().mockResolvedValue([]);
    const isCancelled = vi.fn().mockReturnValue(true);

    await expect(
      readMeshcoreChannelsWithRetry(readOnce, { delayMs: 0, attempts: 3, isCancelled }),
    ).resolves.toEqual([]);
    expect(readOnce).toHaveBeenCalledTimes(1);
  });
});

describe('fetchMeshcoreInitChannels', () => {
  const secret = new Uint8Array(16).fill(1);

  beforeEach(() => {
    vi.mocked(readRadioChannels).mockReset();
  });

  function mockConn(getChannels: () => Promise<MeshCoreChannelRaw[]>) {
    return {
      getChannels,
      on: vi.fn(),
      off: vi.fn(),
      sendToRadioFrame: vi.fn().mockResolvedValue(undefined),
    };
  }

  it('prefers indexed reads over the SDK scan', async () => {
    const indexed = [
      { channelIdx: 0, name: 'Public', secret },
      { channelIdx: 1, name: 'Ops', secret },
    ];
    vi.mocked(readRadioChannels).mockResolvedValue(indexed);
    const getChannels = vi.fn().mockResolvedValue([{ channelIdx: 0, name: 'Public', secret }]);
    const conn = mockConn(getChannels);
    await expect(fetchMeshcoreInitChannels(conn, { delayMs: 0 })).resolves.toEqual({
      channels: indexed,
      complete: true,
      sendReady: true,
    });
    expect(readRadioChannels).toHaveBeenCalled();
    expect(getChannels).not.toHaveBeenCalled();
  });

  it.each([
    'Radio did not report a supported channel capacity',
    'Radio chat read timed out',
    'Radio chat read failed',
  ])('falls back to the SDK scan when indexed dump fails: %s', async (message) => {
    vi.mocked(readRadioChannels).mockRejectedValue(new Error(message));
    const fromSdk = [{ channelIdx: 0, name: 'Public', secret }];
    const conn = mockConn(() => Promise.resolve(fromSdk));
    await expect(fetchMeshcoreInitChannels(conn, { delayMs: 0, attempts: 1 })).resolves.toEqual({
      channels: fromSdk,
      complete: false,
      sendReady: message === 'Radio did not report a supported channel capacity',
    });
    if (message === 'Radio did not report a supported channel capacity') {
      expect(readRadioChannels).toHaveBeenCalledTimes(1);
    } else {
      expect(readRadioChannels).toHaveBeenCalledTimes(2);
    }
  });

  it('retries a timed-out indexed dump before the SDK fallback', async () => {
    const indexed = [{ channelIdx: 0, name: 'Public', secret }];
    vi.mocked(readRadioChannels)
      .mockRejectedValueOnce(new Error('Radio chat read timed out'))
      .mockResolvedValueOnce(indexed);
    const getChannels = vi.fn();
    const conn = mockConn(getChannels);
    await expect(fetchMeshcoreInitChannels(conn, { delayMs: 0 })).resolves.toEqual({
      channels: indexed,
      complete: true,
      sendReady: true,
    });
    expect(getChannels).not.toHaveBeenCalled();
  });

  it('treats a full 40-slot SDK scan as complete', async () => {
    vi.mocked(readRadioChannels).mockRejectedValue(
      new Error('Radio did not report a supported channel capacity'),
    );
    const fromSdk = Array.from({ length: 40 }, (_, channelIdx) => ({
      channelIdx,
      name: channelIdx === 0 ? 'Public' : `Channel ${channelIdx}`,
      secret,
    }));
    const conn = mockConn(() => Promise.resolve(fromSdk));
    await expect(fetchMeshcoreInitChannels(conn, { delayMs: 0, attempts: 1 })).resolves.toEqual({
      channels: fromSdk,
      complete: true,
      sendReady: true,
    });
  });

  it('rethrows when both the indexed read and the SDK scan fail', async () => {
    vi.mocked(readRadioChannels).mockRejectedValue(new Error('Radio chat read timed out'));
    const conn = mockConn(() => Promise.reject(new Error('SDK channels unavailable')));
    await expect(fetchMeshcoreInitChannels(conn, { delayMs: 0, attempts: 1 })).rejects.toThrow(
      'SDK channels unavailable',
    );
  });
});
