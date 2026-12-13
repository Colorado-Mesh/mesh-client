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
