import { describe, expect, it, vi } from 'vitest';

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

  function mockConn(getChannels: () => Promise<MeshCoreChannelRaw[]>) {
    return {
      getChannels,
      on: vi.fn(),
      off: vi.fn(),
      sendToRadioFrame: vi.fn().mockResolvedValue(undefined),
    };
  }

  it('keeps a non-empty SDK snapshot without indexed fallback', async () => {
    vi.mocked(readRadioChannels).mockClear();
    const conn = mockConn(() => Promise.resolve([{ channelIdx: 0, name: 'Public', secret }]));
    await expect(fetchMeshcoreInitChannels(conn, { delayMs: 0 })).resolves.toEqual([
      { channelIdx: 0, name: 'Public', secret },
    ]);
    expect(readRadioChannels).not.toHaveBeenCalled();
  });

  it('falls back to indexed reads when the SDK scan stays empty', async () => {
    const indexed = [{ channelIdx: 0, name: 'Public', secret }];
    vi.mocked(readRadioChannels).mockResolvedValue(indexed);
    const conn = mockConn(() => Promise.resolve([]));
    await expect(fetchMeshcoreInitChannels(conn, { delayMs: 0, attempts: 2 })).resolves.toEqual(
      indexed,
    );
    expect(readRadioChannels).toHaveBeenCalled();
  });

  it('keeps empty when indexed dump reports unsupported capacity', async () => {
    vi.mocked(readRadioChannels).mockRejectedValue(
      new Error('Radio did not report a supported channel capacity'),
    );
    const conn = mockConn(() => Promise.resolve([]));
    await expect(fetchMeshcoreInitChannels(conn, { delayMs: 0, attempts: 1 })).resolves.toEqual([]);
  });
});
