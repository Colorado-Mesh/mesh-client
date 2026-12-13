import { describe, expect, it, vi } from 'vitest';

import { fetchPinnedCustomXyzTile } from './pinned-custom-tile-fetch';

describe('fetchPinnedCustomXyzTile', () => {
  it('returns null for a host that resolves to a private address', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const buf = await fetchPinnedCustomXyzTile(
      'https://tiles.example/1/2/3.png',
      'tiles.example',
      'test',
      new AbortController().signal,
      { resolveHost: () => Promise.resolve(['10.0.0.8']) },
    );
    expect(buf).toBeNull();
    warn.mockRestore();
  });

  it('rethrows DNS failures instead of treating them as a blocked host', async () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    await expect(
      fetchPinnedCustomXyzTile(
        'https://tiles.example/1/2/3.png',
        'tiles.example',
        'test',
        new AbortController().signal,
        { resolveHost: () => Promise.reject(new Error('ENOTFOUND')) },
      ),
    ).rejects.toThrow('ENOTFOUND');
    debug.mockRestore();
  });

  it('falls back to the next public address when the first connect fails', async () => {
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    let calls = 0;
    const fetchImpl = vi.fn(() => {
      calls += 1;
      if (calls === 1) return Promise.reject(new Error('unreachable'));
      return Promise.resolve(new Response(png, { status: 200 }));
    });
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    const buf = await fetchPinnedCustomXyzTile(
      'https://tiles.example/1/2/3.png',
      'tiles.example',
      'test',
      new AbortController().signal,
      {
        resolveHost: () => Promise.resolve(['1.1.1.1', '93.184.216.34']),
        fetchImpl,
      },
    );
    expect(buf).not.toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    debug.mockRestore();
  });

  it('rejects when the tile abort signal fires during DNS', async () => {
    const controller = new AbortController();
    const pending = fetchPinnedCustomXyzTile(
      'https://tiles.example/1/2/3.png',
      'tiles.example',
      'test',
      controller.signal,
      { resolveHost: () => new Promise(() => {}) },
    );
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });
});
