// SPDX-FileCopyrightText: 2026 mesh-client contributors
// SPDX-License-Identifier: GPL-3.0-or-later
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MEDIA_BLOCK, mediaKind, openWav, RangeCache, WindowedPlayer } from './quantlinksMedia';

/** Mono 16-bit WAV whose samples count seconds. */
function wav(seconds: number, rate = 48000): Uint8Array {
  const data = seconds * rate * 2;
  const bytes = new Uint8Array(44 + data);
  const v = new DataView(bytes.buffer);
  const tag = (at: number, s: string) => {
    for (let i = 0; i < 4; i++) bytes[at + i] = s.charCodeAt(i);
  };
  tag(0, 'RIFF');
  v.setUint32(4, 36 + data, true);
  tag(8, 'WAVE');
  tag(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint16(34, 16, true);
  v.setUint16(32, 2, true);
  tag(36, 'data');
  v.setUint32(40, data, true);
  for (let s = 0; s < seconds; s++) v.setInt16(44 + s * rate * 2, s * 100, true);
  return bytes;
}

function cacheOf(bytes: Uint8Array) {
  const fetchRange = vi.fn((at: number, n: number) => Promise.resolve(bytes.slice(at, at + n)));
  return { fetchRange, cache: new RangeCache(bytes.length, fetchRange) };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('quantlinks media', () => {
  it('caches blocks, crosses boundaries, and retries failures', async () => {
    const bytes = new Uint8Array(MEDIA_BLOCK + 10);
    bytes[MEDIA_BLOCK - 1] = 1;
    bytes[MEDIA_BLOCK] = 2;
    const { fetchRange, cache } = cacheOf(bytes);
    fetchRange.mockRejectedValueOnce(new Error('offline'));
    await expect(cache.read(0, 4)).rejects.toThrow('offline');
    expect([...(await cache.read(MEDIA_BLOCK - 1, 2))]).toEqual([1, 2]);
    expect((await cache.read(MEDIA_BLOCK + 5, 100)).length).toBe(5);
    expect(fetchRange).toHaveBeenCalledTimes(3);
  });

  it('seeks in a WAV without reading what lies between', async () => {
    const bytes = wav(40);
    const { fetchRange, cache } = cacheOf(bytes);
    const audio = await openWav(cache);
    expect(audio?.duration).toBe(40);
    const window = await audio!.window(35);
    expect(window.channels[0][0]).toBeCloseTo(3500 / 32768);
    const offsets = fetchRange.mock.calls.map(([at]) => at);
    expect(offsets).toContain(0);
    expect(offsets.every((at) => at === 0 || at >= 12 * MEDIA_BLOCK)).toBe(true);
  });

  it('rejects malformed headers and active content types', async () => {
    expect(await openWav(cacheOf(new Uint8Array(100)).cache)).toBeNull();
    const bytes = wav(1);
    bytes[32] = 7;
    expect(await openWav(cacheOf(bytes).cache)).toBeNull();
    expect(mediaKind('image/svg+xml')).toBeNull();
    expect(mediaKind('text/html')).toBeNull();
  });

  it('pauses and reports a failed range', async () => {
    vi.stubGlobal(
      'AudioContext',
      class {
        currentTime = 0;
        resume = () => Promise.resolve();
        close = () => Promise.resolve();
      },
    );
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    const changed = vi.fn();
    const failure = new Error('revoked');
    const window = vi.fn(() => Promise.reject(failure));
    const player = new WindowedPlayer({ duration: 60, window }, changed);
    player.seek(90);
    expect(player.position).toBe(60);
    player.seek(20);
    player.play();
    await vi.waitFor(() => {
      expect(changed).toHaveBeenLastCalledWith(false, failure);
    });
    expect(window).toHaveBeenCalledWith(20);
    expect(player.playing).toBe(false);
    expect(player.position).toBe(20);
    player.close();
  });
});
