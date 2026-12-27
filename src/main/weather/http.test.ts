// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  fetchBounded,
  readBoundedResponseBody,
  WEATHER_MAX_REDIRECTS,
  weatherUserAgent,
} from './http';

function streamResponse(chunks: Uint8Array[], init: ResponseInit = {}) {
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk);
        controller.close();
      },
    }),
    init,
  );
}

function baseOpts(fetchImpl: (...args: never[]) => Promise<Response>) {
  return {
    timeoutMs: 1000,
    maxBytes: 1024,
    accept: 'application/json',
    userAgent: 'agent',
    deps: { fetchImpl: fetchImpl as never },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('weather http helpers', () => {
  it('builds the project user agent', () => {
    expect(weatherUserAgent('1.2.3')).toBe(
      'mesh-client/1.2.3 (+https://github.com/Colorado-Mesh/mesh-client)',
    );
  });

  it('reads bounded response bodies for streamed, empty, oversize, and failed streams', async () => {
    await expect(readBoundedResponseBody(new Response('abc'), 10)).resolves.toEqual(
      Buffer.from('abc'),
    );
    await expect(readBoundedResponseBody(new Response(null), 10)).resolves.toBeNull();
    await expect(readBoundedResponseBody(new Response(''), 10)).resolves.toBeNull();
    await expect(readBoundedResponseBody(new Response('123456'), 3)).resolves.toBeNull();

    const encoder = new TextEncoder();
    await expect(
      readBoundedResponseBody(streamResponse([encoder.encode('ab'), encoder.encode('cd')]), 3),
    ).resolves.toBeNull();
    await expect(
      readBoundedResponseBody(streamResponse([encoder.encode('ab'), encoder.encode('cd')]), 10),
    ).resolves.toEqual(Buffer.from('abcd'));

    const cancel = vi.fn().mockRejectedValue(new Error('cancel failed'));
    const failing = {
      body: {
        getReader: () => ({
          read: vi.fn().mockRejectedValue(new Error('stream broke')),
          cancel,
        }),
      },
    } as unknown as Response;
    await expect(readBoundedResponseBody(failing, 10)).resolves.toBeNull();
    expect(cancel).toHaveBeenCalled();

    const cancelOk = vi.fn().mockRejectedValue(new Error('cancel failed'));
    const tooBig = {
      body: {
        getReader: () => ({
          read: vi.fn().mockResolvedValue({ done: false, value: encoder.encode('12345') }),
          cancel: cancelOk,
        }),
      },
    } as unknown as Response;
    await expect(readBoundedResponseBody(tooBig, 2)).resolves.toBeNull();
    expect(cancelOk).toHaveBeenCalled();

    const cancelFails = vi.fn().mockRejectedValue(new Error('cancel failed'));
    const cancelFail = {
      body: {
        getReader: () => ({
          read: vi.fn().mockResolvedValue({ done: false, value: encoder.encode('1') }),
          cancel: cancelFails,
        }),
      },
    } as unknown as Response;
    await expect(readBoundedResponseBody(cancelFail, 0)).resolves.toBeNull();
    expect(cancelFails).toHaveBeenCalled();

    const noReader = {
      body: null,
      arrayBuffer: vi.fn().mockResolvedValue(new TextEncoder().encode('abc').buffer),
    } as unknown as Response;
    await expect(readBoundedResponseBody(noReader, 3)).resolves.toEqual(Buffer.from('abc'));
    await expect(readBoundedResponseBody(noReader, 2)).resolves.toBeNull();
  });

  it('rejects malformed, non-https, unlisted, and fetch-failed requests', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await expect(fetchBounded('not a url', baseOpts(vi.fn()))).resolves.toBeNull();
      await expect(
        fetchBounded('http://api.open-meteo.com/v1', baseOpts(vi.fn())),
      ).resolves.toBeNull();
      await expect(fetchBounded('https://evil.example/v1', baseOpts(vi.fn()))).resolves.toBeNull();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('host rejected'));

      await expect(
        fetchBounded(
          'https://api.open-meteo.com/v1',
          baseOpts(vi.fn().mockRejectedValue(new Error('network down'))),
        ),
      ).resolves.toBeNull();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('fetch failed'));

      const failure = vi.fn().mockResolvedValue(new Response('no', { status: 500 }));
      await expect(
        fetchBounded('https://api.open-meteo.com/v1', baseOpts(failure)),
      ).resolves.toBeNull();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('upstream status 500'));
    } finally {
      warn.mockRestore();
    }
  });

  it('enforces content types, redirects, and returns accepted bodies', async () => {
    const okFetch = vi.fn().mockResolvedValue(
      new Response('{"ok":true}', {
        status: 200,
        headers: { 'content-type': 'application/json; charset=utf-8' },
      }),
    );
    await expect(fetchBounded('https://api.open-meteo.com/v1', baseOpts(okFetch))).resolves.toEqual(
      {
        body: Buffer.from('{"ok":true}'),
        contentType: 'application/json',
      },
    );
    expect(okFetch).toHaveBeenCalledWith(
      'https://api.open-meteo.com/v1',
      expect.objectContaining({
        method: 'GET',
        headers: { Accept: 'application/json', 'User-Agent': 'agent' },
        signal: expect.anything(),
      }),
    );

    const noType = vi.fn().mockResolvedValue(
      new Response(new TextEncoder().encode('abc'), {
        status: 200,
        headers: { 'content-type': '' },
      }),
    );
    await expect(fetchBounded('https://api.open-meteo.com/v1', baseOpts(noType))).resolves.toEqual({
      body: Buffer.from('abc'),
      contentType: 'application/octet-stream',
    });

    const wildcard = vi
      .fn()
      .mockResolvedValue(
        new Response('abc', { status: 200, headers: { 'content-type': 'image/png' } }),
      );
    await expect(
      fetchBounded('https://api.open-meteo.com/v1', {
        ...baseOpts(wildcard),
        accept: 'image/*',
      }),
    ).resolves.toEqual({ body: Buffer.from('abc'), contentType: 'image/png' });

    const star = vi
      .fn()
      .mockResolvedValue(
        new Response('abc', { status: 200, headers: { 'content-type': 'text/plain' } }),
      );
    await expect(
      fetchBounded('https://api.open-meteo.com/v1', {
        ...baseOpts(star),
        accept: '*/*',
      }),
    ).resolves.toEqual({ body: Buffer.from('abc'), contentType: 'text/plain' });

    const mismatch = vi
      .fn()
      .mockResolvedValue(
        new Response('abc', { status: 200, headers: { 'content-type': 'text/html' } }),
      );
    await expect(
      fetchBounded('https://api.open-meteo.com/v1', baseOpts(mismatch)),
    ).resolves.toBeNull();

    const redirectFetch = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: '/next' } }))
      .mockResolvedValueOnce(
        new Response('done', {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    await expect(
      fetchBounded('https://api.open-meteo.com/v1', baseOpts(redirectFetch)),
    ).resolves.toEqual({ body: Buffer.from('done'), contentType: 'application/json' });
    expect(redirectFetch).toHaveBeenCalledTimes(2);
    expect(redirectFetch).toHaveBeenLastCalledWith(
      'https://api.open-meteo.com/next',
      expect.anything(),
    );

    await expect(
      fetchBounded(
        'https://api.open-meteo.com/v1',
        baseOpts(vi.fn().mockResolvedValue(new Response(null, { status: 301 }))),
      ),
    ).resolves.toBeNull();

    const badRedirect = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 302, headers: { location: 'http://[bad' } }));
    await expect(
      fetchBounded('https://api.open-meteo.com/v1', baseOpts(badRedirect)),
    ).resolves.toBeNull();

    const tooManyRedirects = vi
      .fn()
      .mockResolvedValue(
        new Response(null, { status: 307, headers: { location: 'https://api.open-meteo.com/x' } }),
      );
    await expect(
      fetchBounded('https://api.open-meteo.com/v1', baseOpts(tooManyRedirects)),
    ).resolves.toBeNull();
    expect(tooManyRedirects).toHaveBeenCalledTimes(WEATHER_MAX_REDIRECTS + 1);
  });
});
