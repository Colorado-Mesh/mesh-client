// @vitest-environment node
import type { LookupAddress } from 'node:dns';
import type { LookupFunction } from 'node:net';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { agentConnectOpts } = vi.hoisted(() => ({
  agentConnectOpts: [] as { lookup?: LookupFunction; port?: number; servername?: string }[],
}));

vi.mock('node:dns/promises', () => ({
  default: {
    lookup: vi.fn(),
  },
  lookup: vi.fn(),
}));

vi.mock('undici', () => {
  class MockAgent {
    constructor(opts: {
      connect?: { lookup?: LookupFunction; port?: number; servername?: string };
    }) {
      if (opts.connect) agentConnectOpts.push(opts.connect);
    }
    close = vi.fn().mockResolvedValue(undefined);
  }
  return {
    Agent: MockAgent,
    fetch: vi.fn(),
  };
});

import dns from 'node:dns/promises';

import { fetch as undiciFetch } from 'undici';

import {
  canonicalizeYouTubeWatchUrl,
  clearLinkPreviewCachesForTests,
  decodeLinkPreviewHtmlEntities,
  extractMetaContent,
  fetchLinkPreview,
  isBlockedHostname,
  isBlockedHostnameResolved,
  isLikelyDirectImageUrl,
  isLinkPreviewImageMime,
  isYouTubePreviewHostname,
  LINK_PREVIEW_IMAGE_CACHE_MAX_BYTES,
  LINK_PREVIEW_IMAGE_MAX_BYTES,
  LINK_PREVIEW_MAX_META_ATTR_CHARS,
  LINK_PREVIEW_MAX_REDIRECTS,
  LINK_PREVIEW_RATE_LIMIT_MAX,
  parseMetaTagAttributes,
  resetLinkPreviewRateLimitForTests,
  scanNextMetaTag,
  shouldProxyPreviewImageUrl,
} from './fetchLinkPreview';

const mockDnsLookup = vi.mocked(dns.lookup);
const mockFetch = vi.mocked(undiciFetch);

type UndiciFetchResponse = Awaited<ReturnType<typeof undiciFetch>>;

function mockUndiciResponse(partial: object): UndiciFetchResponse {
  return partial as UndiciFetchResponse;
}

beforeEach(() => {
  mockFetch.mockReset();
  mockDnsLookup.mockReset();
  mockDnsLookup.mockResolvedValue({ address: '93.184.216.34', family: 4 });
  agentConnectOpts.length = 0;
  clearLinkPreviewCachesForTests();
});

afterEach(() => {
  mockFetch.mockReset();
  clearLinkPreviewCachesForTests();
});

function makeStreamResponse(
  html: string,
  contentType = 'text/html; charset=utf-8',
): UndiciFetchResponse {
  const encoder = new TextEncoder();
  const bytes = encoder.encode(html);
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
  return mockUndiciResponse({
    ok: true,
    status: 200,
    headers: new Headers({ 'content-type': contentType }),
    body: stream,
  });
}

function makeImageResponse(chunks: Uint8Array[]): UndiciFetchResponse {
  return mockUndiciResponse({
    ok: true,
    status: 200,
    headers: new Headers({ 'content-type': 'image/png' }),
    body: new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk);
        controller.close();
      },
    }),
  });
}

/** Extracts the normalized hostname from a mocked fetch input. */
function fetchRequestHostname(input: string | URL | Request): string | null {
  try {
    const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    return new URL(href).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/** Invokes a captured socket lookup and returns its selected address. */
function runPinnedLookup(
  lookup: LookupFunction | undefined,
  all = false,
): Promise<{ address: string | LookupAddress[]; family?: number }> {
  if (!lookup) throw new Error('expected a pinned lookup function');
  return new Promise((resolve, reject) => {
    lookup('attacker.example', { all }, (err, address, family) => {
      if (err) {
        reject(err);
        return;
      }
      resolve({ address, family });
    });
  });
}

describe('isBlockedHostname', () => {
  it('blocks dotted-decimal IPv4', () => {
    expect(isBlockedHostname('192.168.1.1')).toBe(true);
    expect(isBlockedHostname('10.0.0.1')).toBe(true);
    expect(isBlockedHostname('127.0.0.1')).toBe(true);
  });

  it('blocks localhost', () => {
    expect(isBlockedHostname('localhost')).toBe(true);
    expect(isBlockedHostname('LOCALHOST')).toBe(true);
  });

  it('blocks IPv6 loopback forms', () => {
    expect(isBlockedHostname('[::1]')).toBe(true);
    expect(isBlockedHostname('::1')).toBe(true);
  });

  it('blocks 0.0.0.0', () => {
    expect(isBlockedHostname('0.0.0.0')).toBe(true);
  });

  it('allows public hostnames', () => {
    expect(isBlockedHostname('example.com')).toBe(false);
    expect(isBlockedHostname('sub.example.org')).toBe(false);
  });
});

describe('isBlockedHostnameResolved', () => {
  it('blocks hostnames that resolve to private IPv4', async () => {
    mockDnsLookup.mockResolvedValue({ address: '10.0.0.5', family: 4 });
    await expect(isBlockedHostnameResolved('metadata.example.internal')).resolves.toBe(true);
  });

  it('allows hostnames that resolve to public IPv4', async () => {
    mockDnsLookup.mockResolvedValue({ address: '93.184.216.34', family: 4 });
    await expect(isBlockedHostnameResolved('example.com')).resolves.toBe(false);
  });

  it('requests verbatim (unsorted) DNS results when resolving a hostname', async () => {
    await expect(isBlockedHostnameResolved('example.com')).resolves.toBe(false);
    expect(mockDnsLookup).toHaveBeenCalledWith('example.com', { order: 'verbatim' });
  });

  it.each([
    '::ffff:7f00:1',
    '::ffff:c0a8:101',
    '::ffff:a9fe:a9fe',
    '::ffff:e000:1',
    '::ffff:0:0',
    '64:ff9b::7f00:1',
    '64:ff9b:1::7f00:1',
    '::',
    'fd00::1',
    'fe80::1',
    'fe80::1%en0',
    'ff02::1',
    '2001:db8::1',
    '2001::1',
    '2002:808:808::1',
    '100::1',
    '2001:2::1',
  ])('blocks non-global IPv6 address %s', async (address) => {
    await expect(isBlockedHostnameResolved(address)).resolves.toBe(true);
  });

  it('blocks a hostname that resolves to mapped IPv4 loopback', async () => {
    mockDnsLookup.mockResolvedValue({ address: '::ffff:7f00:1', family: 6 });
    await expect(isBlockedHostnameResolved('attacker.example')).resolves.toBe(true);
  });

  it.each(['2001:4860:4860::8888', '::ffff:808:808', '64:ff9b::808:808'])(
    'allows global IPv6 address %s',
    async (address) => {
      await expect(isBlockedHostnameResolved(address)).resolves.toBe(false);
    },
  );

  it('blocks when DNS lookup fails', async () => {
    mockDnsLookup.mockRejectedValue(new Error('ENOTFOUND'));
    await expect(isBlockedHostnameResolved('missing.example.com')).resolves.toBe(true);
  });
});

describe('shouldProxyPreviewImageUrl', () => {
  it('proxies GitHub opengraph CDN', () => {
    expect(
      shouldProxyPreviewImageUrl(
        'https://opengraph.githubassets.com/52768cefbf1a3fa13ca046289d01a61233c6ad064abe523c29e2cf8e7771f81b/Colorado-Mesh/mesh-client',
      ),
    ).toBe(true);
  });

  it('does not proxy arbitrary image hosts', () => {
    expect(shouldProxyPreviewImageUrl('https://example.com/img.png')).toBe(false);
  });
});

describe('isLinkPreviewImageMime / isLikelyDirectImageUrl', () => {
  it('accepts raster MIME types and rejects svg/json', () => {
    expect(isLinkPreviewImageMime('image/jpeg; charset=binary')).toBe(true);
    expect(isLinkPreviewImageMime('image/png')).toBe(true);
    expect(isLinkPreviewImageMime('image/webp')).toBe(true);
    expect(isLinkPreviewImageMime('image/svg+xml')).toBe(false);
    expect(isLinkPreviewImageMime('application/json')).toBe(false);
  });

  it('detects image path extensions ignoring query', () => {
    expect(isLikelyDirectImageUrl('https://cdn.example.com/a/photo.JPG?w=800')).toBe(true);
    expect(isLikelyDirectImageUrl('https://cdn.example.com/a/photo.png')).toBe(true);
    expect(isLikelyDirectImageUrl('https://cdn.example.com/a/photo.webp')).toBe(true);
    expect(isLikelyDirectImageUrl('https://example.com/page')).toBe(false);
    expect(isLikelyDirectImageUrl('not a url')).toBe(false);
  });
});

describe('YouTube URL helpers', () => {
  it.each([
    ['https://youtu.be/path_id-123?v=query_id123', 'path_id-123'],
    ['https://www.youtu.be/?v=query_id123', null],
    ['https://music.youtube.com/live/path_id-123?v=query_id123', 'query_id123'],
    ['https://m.youtube.com/embed/path_id-123?v=invalid', 'path_id-123'],
    ['https://www.youtube.com//shorts//path_id-123/extra', 'path_id-123'],
    ['https://youtube.com/unknown/path_id-123?v=invalid', null],
    ['https://not-youtu.be/path_id-123', null],
  ])('preserves query/path precedence for %s', (input, expectedId) => {
    expect(canonicalizeYouTubeWatchUrl(new URL(input))).toBe(
      expectedId ? `https://www.youtube.com/watch?v=${expectedId}` : null,
    );
  });

  it('recognizes YouTube hosts', () => {
    expect(isYouTubePreviewHostname('www.youtube.com')).toBe(true);
    expect(isYouTubePreviewHostname('youtu.be')).toBe(true);
    expect(isYouTubePreviewHostname('m.youtube.com')).toBe(true);
    expect(isYouTubePreviewHostname('example.com')).toBe(false);
  });

  it('canonicalizes watch, short, embed, and youtu.be URLs', () => {
    expect(canonicalizeYouTubeWatchUrl(new URL('https://youtu.be/dQw4w9WgXcQ'))).toBe(
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    );
    expect(
      canonicalizeYouTubeWatchUrl(new URL('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10')),
    ).toBe('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    expect(canonicalizeYouTubeWatchUrl(new URL('https://www.youtube.com/shorts/dQw4w9WgXcQ'))).toBe(
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    );
    expect(canonicalizeYouTubeWatchUrl(new URL('https://www.youtube.com/embed/dQw4w9WgXcQ'))).toBe(
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    );
    expect(canonicalizeYouTubeWatchUrl(new URL('https://www.youtube.com/'))).toBeNull();
  });
});

describe('fetchLinkPreview', () => {
  it('returns null for invalid URL', async () => {
    expect(await fetchLinkPreview('not a url')).toBeNull();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('returns null for non-http(s) protocols', async () => {
    expect(await fetchLinkPreview('ftp://example.com')).toBeNull();
    expect(await fetchLinkPreview('file:///etc/passwd')).toBeNull();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('returns null for localhost URLs (SSRF guard)', async () => {
    expect(await fetchLinkPreview('http://localhost/admin')).toBeNull();
    expect(await fetchLinkPreview('http://localhost:8080/api')).toBeNull();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('returns null for IPv6 loopback URLs (SSRF guard)', async () => {
    expect(await fetchLinkPreview('http://[::1]/')).toBeNull();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('returns null when DNS resolves to mapped IPv4 loopback (SSRF guard)', async () => {
    mockDnsLookup.mockResolvedValue({ address: '::ffff:7f00:1', family: 6 });
    expect(await fetchLinkPreview('https://attacker.example/page')).toBeNull();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('pins the socket lookup to the validated DNS address', async () => {
    mockDnsLookup.mockResolvedValue({ address: '93.184.216.34', family: 4 });
    mockFetch.mockResolvedValue(makeStreamResponse('<title>Pinned</title>'));

    await fetchLinkPreview('https://attacker.example/page');

    // SSRF check in uncached + per-hop allow check in HTML redirect guard + pin lookup.
    expect(mockDnsLookup).toHaveBeenCalledTimes(3);
    const connect = agentConnectOpts.at(-1);
    await expect(runPinnedLookup(connect?.lookup)).resolves.toEqual({
      address: '93.184.216.34',
      family: 4,
    });
    await expect(runPinnedLookup(connect?.lookup, true)).resolves.toEqual({
      address: [{ address: '93.184.216.34', family: 4 }],
      family: undefined,
    });
    expect(connect?.servername).toBe('attacker.example');
    expect(mockDnsLookup).toHaveBeenCalledTimes(3);
  });

  it('allows a global IPv6 literal', async () => {
    mockFetch.mockResolvedValue(makeStreamResponse('<title>IPv6</title>'));
    expect(await fetchLinkPreview('https://[2001:4860:4860::8888]/')).toEqual({
      title: 'IPv6',
      description: undefined,
      image: undefined,
    });
    expect(mockFetch).toHaveBeenCalledTimes(1);
    const connect = agentConnectOpts.at(-1);
    await expect(runPinnedLookup(connect?.lookup)).resolves.toEqual({
      address: '2001:4860:4860::8888',
      family: 6,
    });
    expect(connect?.servername).toBeUndefined();
  });

  it('returns null for IPv4 address URLs', async () => {
    expect(await fetchLinkPreview('http://192.168.1.1/')).toBeNull();
    expect(await fetchLinkPreview('http://10.0.0.1/path')).toBeNull();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('returns null when fetch response is not ok', async () => {
    mockFetch.mockResolvedValue(
      mockUndiciResponse({ ok: false, status: 404, headers: new Headers() }),
    );
    expect(await fetchLinkPreview('https://example.com/missing')).toBeNull();
  });

  it('returns null for redirects without a Location header', async () => {
    mockFetch.mockResolvedValue(
      mockUndiciResponse({
        ok: false,
        status: 301,
        headers: new Headers(),
        type: 'opaqueredirect',
      }),
    );
    expect(await fetchLinkPreview('https://example.com')).toBeNull();
  });

  it('follows a single HTTPS redirect to scrape Open Graph metadata', async () => {
    mockFetch
      .mockResolvedValueOnce(
        mockUndiciResponse({
          ok: false,
          status: 301,
          headers: new Headers({ location: 'https://dest.example.com/ruling' }),
        }),
      )
      .mockResolvedValueOnce(
        makeStreamResponse(
          [
            '<meta property="og:title" content="FCC Ruling">',
            '<meta property="og:description" content="Latest order">',
          ].join('\n'),
        ),
      );

    expect(await fetchLinkPreview('https://tinyurl.com/2pry8wax')).toEqual({
      title: 'FCC Ruling',
      description: 'Latest order',
      image: undefined,
    });
    expect(mockFetch).toHaveBeenNthCalledWith(
      1,
      'https://tinyurl.com/2pry8wax',
      expect.objectContaining({ redirect: 'manual' }),
    );
    expect(mockFetch).toHaveBeenNthCalledWith(
      2,
      'https://dest.example.com/ruling',
      expect.objectContaining({ redirect: 'manual' }),
    );
  });

  it('resolves relative Location against the redirecting URL', async () => {
    mockFetch
      .mockResolvedValueOnce(
        mockUndiciResponse({
          ok: false,
          status: 302,
          headers: new Headers({ location: '/final' }),
        }),
      )
      .mockResolvedValueOnce(makeStreamResponse('<title>Relative hop</title>'));

    expect(await fetchLinkPreview('https://short.example.com/abc')).toEqual({
      title: 'Relative hop',
      description: undefined,
      image: undefined,
    });
    expect(mockFetch).toHaveBeenNthCalledWith(
      2,
      'https://short.example.com/final',
      expect.objectContaining({ redirect: 'manual' }),
    );
  });

  it('returns null when an HTML redirect targets http', async () => {
    mockFetch.mockResolvedValue(
      mockUndiciResponse({
        ok: false,
        status: 302,
        headers: new Headers({ location: 'http://dest.example.com/page' }),
      }),
    );
    expect(await fetchLinkPreview('https://tinyurl.com/abc')).toBeNull();
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('returns null when an HTML redirect targets a private host', async () => {
    mockFetch.mockResolvedValue(
      mockUndiciResponse({
        ok: false,
        status: 302,
        headers: new Headers({ location: 'https://127.0.0.1/admin' }),
      }),
    );
    expect(await fetchLinkPreview('https://tinyurl.com/abc')).toBeNull();
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('returns null when HTML redirects exceed the hop cap', async () => {
    mockFetch.mockImplementation(() =>
      Promise.resolve(
        mockUndiciResponse({
          ok: false,
          status: 302,
          headers: new Headers({ location: 'https://hop.example.com/next' }),
        }),
      ),
    );
    expect(await fetchLinkPreview('https://tinyurl.com/loop')).toBeNull();
    // Initial fetch + LINK_PREVIEW_MAX_REDIRECTS follow-ups, then fail closed.
    expect(mockFetch).toHaveBeenCalledTimes(LINK_PREVIEW_MAX_REDIRECTS + 1);
  });

  it('passes redirect:manual to fetch', async () => {
    mockFetch.mockResolvedValue(
      mockUndiciResponse({ ok: false, status: 301, headers: new Headers() }),
    );
    await fetchLinkPreview('https://example.com');
    expect(mockFetch).toHaveBeenCalledWith(
      'https://example.com',
      expect.objectContaining({ redirect: 'manual' }),
    );
  });

  it('returns null for non-HTML non-image content-type', async () => {
    mockFetch.mockResolvedValue(
      mockUndiciResponse({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
      }),
    );
    expect(await fetchLinkPreview('https://example.com/api')).toBeNull();
  });

  it('returns kind:image for direct https JPEG/PNG URLs', async () => {
    const pngBytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    mockFetch.mockResolvedValue(
      mockUndiciResponse({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'image/png' }),
        body: new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(pngBytes);
            c.close();
          },
        }),
      }),
    );
    const result = await fetchLinkPreview('https://cdn.example.com/photos/shot.png');
    expect(result).toEqual({
      title: 'shot.png',
      image: expect.stringMatching(/^data:image\/png;base64,/),
      kind: 'image',
    });
  });

  it.each(['extension', 'content-type', 'og'])(
    'preserves chunk bytes and typed-array offsets for %s images',
    async (route) => {
      const expected = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      const first = Uint8Array.from([99, ...expected.subarray(0, 3), 99]).subarray(1, 4);
      const last = Uint8Array.from([99, ...expected.subarray(3), 99]).subarray(1, 6);
      mockFetch.mockImplementation(((input: string | URL | Request) => {
        if (route === 'og' && fetchRequestHostname(input) === 'example.com') {
          return Promise.resolve(
            makeStreamResponse(
              '<title>Chunks</title><meta property="og:image" content="https://cdn.example.com/image.png">',
            ),
          );
        }
        return Promise.resolve(makeImageResponse([first, last]));
      }) as typeof undiciFetch);
      const url =
        route === 'extension'
          ? 'https://cdn.example.com/image.png'
          : route === 'og'
            ? 'https://example.com/page'
            : 'https://cdn.example.com/image';
      const result = await fetchLinkPreview(url);
      expect(result?.image).toBe(`data:image/png;base64,${expected.toString('base64')}`);
      expect(result?.kind).toBe(route === 'og' ? undefined : 'image');
    },
  );

  it.each([
    ['https://cdn.example.com/%E0%A4%A.png', '%E0%A4%A.png'],
    ['https://cdn.example.com/a%20b.png', 'a b.png'],
    ['https://cdn.example.com/', 'cdn.example.com'],
  ])('preserves direct-image title fallback for %s', async (url, title) => {
    mockFetch.mockResolvedValue(
      makeImageResponse([Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])]),
    );
    expect((await fetchLinkPreview(url))?.title).toBe(title);
  });

  it.each([-1, 0, 1])('keeps the image cache boundary at cap offset %i', async (delta) => {
    const bytes = new Uint8Array(LINK_PREVIEW_IMAGE_CACHE_MAX_BYTES + delta);
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    let imageFetches = 0;
    mockFetch.mockImplementation(((input: string | URL | Request) => {
      if (fetchRequestHostname(input) === 'cdn.example.com') {
        imageFetches++;
        return Promise.resolve(makeImageResponse([bytes]));
      }
      return Promise.resolve(
        makeStreamResponse(
          '<title>Cache cap</title><meta property="og:image" content="https://cdn.example.com/shared.png">',
        ),
      );
    }) as typeof undiciFetch);
    for (const page of ['first', 'second']) {
      expect((await fetchLinkPreview(`https://example.com/${page}`))?.image).toBe(
        `data:image/png;base64,${Buffer.from(bytes).toString('base64')}`,
      );
    }
    expect(imageFetches).toBe(delta <= 0 ? 1 : 2);
  });

  it('evicts negative image cache entries at the same cap as cached images', async () => {
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7]);
    const firstUrl = 'https://cdn.example.com/negative-first.png';
    let firstSucceeds = false;
    let firstFetches = 0;
    mockFetch.mockImplementation(((input: string | URL | Request) => {
      const href =
        typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (href === firstUrl) {
        firstFetches++;
        if (firstSucceeds) return Promise.resolve(makeImageResponse([png]));
      }
      return Promise.resolve(mockUndiciResponse({ ok: false, status: 404 }));
    }) as typeof undiciFetch);

    // Populate both caches past their caps with distinct failed images. The preview cache cap
    // (256) is larger than the image cache cap (128), so the first preview entry is evicted and
    // the re-fetch below reaches the image cache.
    resetLinkPreviewRateLimitForTests();
    expect(await fetchLinkPreview(firstUrl)).toBeNull();
    for (let i = 0; i < 300; i++) {
      resetLinkPreviewRateLimitForTests();
      await fetchLinkPreview(`https://cdn.example.com/negative-${i}.png`);
    }
    expect(firstFetches).toBeGreaterThan(0);

    firstSucceeds = true;
    resetLinkPreviewRateLimitForTests();
    const result = await fetchLinkPreview(firstUrl);
    expect(result).toEqual({
      title: 'negative-first.png',
      image: expect.stringMatching(/^data:image\/png;base64,/),
      kind: 'image',
    });
  });

  it('caps image bytes and cancels the reader at the same limit', async () => {
    const bytes = new Uint8Array(LINK_PREVIEW_IMAGE_MAX_BYTES + 32);
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const cancel = vi.fn().mockResolvedValue(undefined);
    mockFetch.mockResolvedValue(
      mockUndiciResponse({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'image/png' }),
        body: {
          getReader: () => ({ read: () => Promise.resolve({ done: false, value: bytes }), cancel }),
        },
      }),
    );
    const result = await fetchLinkPreview('https://cdn.example.com/image');
    const actual = Buffer.from(result!.image!.split(',')[1], 'base64');
    expect(actual.length).toBe(LINK_PREVIEW_IMAGE_MAX_BYTES);
    expect(actual.equals(Buffer.from(bytes.subarray(0, LINK_PREVIEW_IMAGE_MAX_BYTES)))).toBe(true);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('retains image redirect headers, hop limit and body cleanup', async () => {
    const cancel = vi.fn().mockResolvedValue(undefined);
    mockFetch.mockImplementation(((input: string | URL | Request) => {
      if (fetchRequestHostname(input) === 'example.com') {
        return Promise.resolve(
          makeStreamResponse(
            '<title>Redirect cap</title><meta property="og:image" content="https://cdn.example.com/loop.png">',
          ),
        );
      }
      return Promise.resolve(
        mockUndiciResponse({
          ok: false,
          status: 302,
          headers: new Headers({ location: '/loop.png' }),
          body: {
            getReader: () => ({
              read: () => Promise.resolve({ done: true, value: undefined }),
              cancel,
            }),
          },
        }),
      );
    }) as typeof undiciFetch);
    expect(await fetchLinkPreview('https://example.com/page')).toEqual({
      title: 'Redirect cap',
      description: undefined,
      image: undefined,
    });
    expect(mockFetch).toHaveBeenCalledTimes(LINK_PREVIEW_MAX_REDIRECTS + 2);
    expect(cancel).toHaveBeenCalledTimes(LINK_PREVIEW_MAX_REDIRECTS + 1);
    const calls = mockFetch.mock.calls;
    expect(calls[0][1]).toEqual(
      expect.objectContaining({
        method: 'GET',
        redirect: 'manual',
        headers: { Accept: 'text/html,image/*,*/*;q=0.8' },
      }),
    );
    for (const call of calls.slice(1))
      expect(call[1]).toEqual(
        expect.objectContaining({
          method: 'GET',
          redirect: 'manual',
          headers: { Accept: 'image/*' },
        }),
      );
  });

  it('rejects http Content-Type image embeds (HTTPS-only)', async () => {
    const jpegBytes = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]);
    mockFetch.mockResolvedValue(
      mockUndiciResponse({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'image/jpeg' }),
        body: new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(jpegBytes);
            c.close();
          },
        }),
      }),
    );
    expect(await fetchLinkPreview('http://cdn.example.com/media/abc123')).toBeNull();
  });

  it('rejects mislabeled image bodies that fail magic-byte sniff', async () => {
    mockFetch.mockResolvedValue(
      mockUndiciResponse({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'image/png' }),
        body: new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(new TextEncoder().encode('<html>not a png</html>'));
            c.close();
          },
        }),
      }),
    );
    expect(await fetchLinkPreview('https://cdn.example.com/media/abc123')).toBeNull();
  });

  it('cancels unused bodies on non-OK responses so Agents can close', async () => {
    const cancel = vi.fn().mockResolvedValue(undefined);
    mockFetch.mockResolvedValue(
      mockUndiciResponse({
        ok: false,
        status: 404,
        headers: new Headers({ 'content-type': 'text/html' }),
        body: {
          cancel,
          getReader: () => ({
            read: () => Promise.resolve({ done: true as const, value: undefined }),
            cancel,
          }),
        },
      }),
    );
    expect(await fetchLinkPreview('https://example.com/missing')).toBeNull();
    expect(cancel).toHaveBeenCalled();
  });

  it('discards redirect bodies so Agents close on hop follow', async () => {
    const pngBytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const cancel = vi.fn().mockResolvedValue(undefined);
    mockFetch
      .mockResolvedValueOnce(
        mockUndiciResponse({
          ok: false,
          status: 302,
          headers: new Headers({ location: 'https://cdn.example.com/final.png' }),
          body: {
            cancel,
            getReader: () => ({
              read: () => Promise.resolve({ done: true as const, value: undefined }),
              cancel,
            }),
          },
        }),
      )
      .mockResolvedValueOnce(
        mockUndiciResponse({
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'image/png' }),
          body: new ReadableStream<Uint8Array>({
            start(c) {
              c.enqueue(pngBytes);
              c.close();
            },
          }),
        }),
      );
    const result = await fetchLinkPreview('https://cdn.example.com/redir.png');
    expect(result?.kind).toBe('image');
    expect(cancel).toHaveBeenCalled();
  });

  it('returns kind:image for image/* Content-Type without path extension', async () => {
    const jpegBytes = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]);
    mockFetch.mockResolvedValue(
      mockUndiciResponse({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'image/jpeg; charset=binary' }),
        body: new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(jpegBytes);
            c.close();
          },
        }),
      }),
    );
    const result = await fetchLinkPreview('https://cdn.example.com/media/abc123');
    expect(result).toEqual({
      title: 'abc123',
      image: expect.stringMatching(/^data:image\/jpeg;base64,/),
      kind: 'image',
    });
  });

  it('rejects direct image/svg+xml URL bodies', async () => {
    const svgBytes = new TextEncoder().encode('<svg onload="alert(1)"></svg>');
    mockFetch.mockResolvedValue(
      mockUndiciResponse({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'image/svg+xml' }),
        body: new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(svgBytes);
            c.close();
          },
        }),
      }),
    );
    expect(await fetchLinkPreview('https://cdn.example.com/x.svg')).toBeNull();
  });

  it('fetches YouTube watch URLs via oEmbed (title + thumbnail)', async () => {
    const thumbBytes = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]);
    const oembed = {
      title: 'Never Gonna Give You Up',
      author_name: 'Rick Astley',
      thumbnail_url: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
    };
    mockFetch.mockImplementation(((input: string | URL | Request) => {
      const href =
        typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (href.includes('youtube.com/oembed')) {
        const json = JSON.stringify(oembed);
        return Promise.resolve(makeStreamResponse(json, 'application/json'));
      }
      if (fetchRequestHostname(input) === 'i.ytimg.com') {
        return Promise.resolve(
          mockUndiciResponse({
            ok: true,
            status: 200,
            headers: new Headers({ 'content-type': 'image/jpeg' }),
            body: new ReadableStream<Uint8Array>({
              start(c) {
                c.enqueue(thumbBytes);
                c.close();
              },
            }),
          }),
        );
      }
      return Promise.resolve(
        mockUndiciResponse({ ok: false, status: 404, headers: new Headers() }),
      );
    }) as typeof undiciFetch);

    const result = await fetchLinkPreview('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    expect(result).toEqual({
      title: 'Never Gonna Give You Up',
      description: 'Rick Astley',
      image: expect.stringMatching(/^data:image\/jpeg;base64,/),
    });
    expect(
      mockFetch.mock.calls.some((c) => typeof c[0] === 'string' && c[0].includes('/oembed?')),
    ).toBe(true);
  });

  it('fetches youtu.be and shorts URLs via oEmbed', async () => {
    const oembed = {
      title: 'Short clip',
      author_name: 'Creator',
      thumbnail_url: 'https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg',
    };
    mockFetch.mockImplementation(((input: string | URL | Request) => {
      const href =
        typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (href.includes('youtube.com/oembed')) {
        expect(href).toContain(encodeURIComponent('https://www.youtube.com/watch?v=abcdefghijk'));
        return Promise.resolve(makeStreamResponse(JSON.stringify(oembed), 'application/json'));
      }
      if (fetchRequestHostname(input) === 'i.ytimg.com') {
        return Promise.resolve(
          mockUndiciResponse({
            ok: true,
            status: 200,
            headers: new Headers({ 'content-type': 'image/jpeg' }),
            body: new ReadableStream<Uint8Array>({
              start(c) {
                c.enqueue(Uint8Array.from([0xff, 0xd8]));
                c.close();
              },
            }),
          }),
        );
      }
      return Promise.resolve(
        mockUndiciResponse({ ok: false, status: 404, headers: new Headers() }),
      );
    }) as typeof undiciFetch);

    const short = await fetchLinkPreview('https://youtu.be/abcdefghijk');
    expect(short?.title).toBe('Short clip');
    clearLinkPreviewCachesForTests();

    const shorts = await fetchLinkPreview('https://www.youtube.com/shorts/abcdefghijk');
    expect(shorts?.title).toBe('Short clip');
  });

  it('returns null when body is null', async () => {
    mockFetch.mockResolvedValue(
      mockUndiciResponse({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'text/html' }),
        body: null,
      }),
    );
    expect(await fetchLinkPreview('https://example.com')).toBeNull();
  });

  it('returns null when body is empty', async () => {
    const emptyStream = new ReadableStream<Uint8Array>({
      start(c) {
        c.close();
      },
    });
    mockFetch.mockResolvedValue(
      mockUndiciResponse({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'text/html' }),
        body: emptyStream,
      }),
    );
    expect(await fetchLinkPreview('https://example.com')).toBeNull();
  });

  it('returns null when OG title is absent', async () => {
    mockFetch.mockResolvedValue(makeStreamResponse('<html><body>no title here</body></html>'));
    expect(await fetchLinkPreview('https://example.com')).toBeNull();
  });

  it('parses og:title in property-first attribute order', async () => {
    const html = `<meta property="og:title" content="My Page Title">`;
    mockFetch.mockResolvedValue(makeStreamResponse(html));
    const result = await fetchLinkPreview('https://example.com');
    expect(result?.title).toBe('My Page Title');
  });

  it('parses og:title in content-first attribute order', async () => {
    const html = `<meta content="Reversed Title" property="og:title">`;
    mockFetch.mockResolvedValue(makeStreamResponse(html));
    const result = await fetchLinkPreview('https://example.com');
    expect(result?.title).toBe('Reversed Title');
  });

  it('falls back to <title> tag when og:title absent', async () => {
    const html = `<html><head><title>Plain Title</title></head></html>`;
    mockFetch.mockResolvedValue(makeStreamResponse(html));
    const result = await fetchLinkPreview('https://example.com');
    expect(result?.title).toBe('Plain Title');
  });

  it('decodes a minimal set of HTML entities in meta content', () => {
    expect(decodeLinkPreviewHtmlEntities('a &amp; b &lt;c&gt; &quot;d&quot; &#39;e&apos;')).toBe(
      `a & b <c> "d" 'e'`,
    );
    // &amp; must be unescaped last so &amp;lt; does not become <
    expect(decodeLinkPreviewHtmlEntities('&amp;lt;')).toBe('&lt;');
  });

  it('parses meta attributes regardless of order and extras', () => {
    expect(
      parseMetaTagAttributes('property="og:title" data-react-helmet="true" content="Album"'),
    ).toEqual({
      property: 'og:title',
      'data-react-helmet': 'true',
      content: 'Album',
    });
    expect(
      parseMetaTagAttributes(`name='twitter:image' content='https://cdn.example/x.jpg'`),
    ).toEqual({
      name: 'twitter:image',
      content: 'https://cdn.example/x.jpg',
    });
  });

  it('extracts meta content when extra attributes sit between property and content', () => {
    const html = `<meta property="og:title" data-react-helmet="true" content="imgur.com">`;
    expect(extractMetaContent(html, { property: 'og:title' })).toBe('imgur.com');
  });

  it.each([-Infinity, -1, 0, 1, 1.5, NaN, Infinity])(
    'preserves scanner start-index behavior for %s',
    (from) => {
      const html = '<meta content="ok">';
      expect(scanNextMetaTag(html, from)).toEqual(
        from <= 0 ? { attrText: ' content="ok"', nextIndex: html.length } : null,
      );
    },
  );

  it('keeps duplicate attributes last-wins and skips their final empty content', () => {
    const attrs = 'PROPERTY="wrong" property="og:title" CONTENT="first" content=""';
    expect(parseMetaTagAttributes(attrs)).toEqual({ property: 'og:title', content: '' });
    expect(
      extractMetaContent(`<META ${attrs}><meta content='next' property='og:title'/>`, {
        property: 'OG:TITLE',
      }),
    ).toBe('next');
  });

  it('keeps first matching tag order when both property and name are requested', () => {
    expect(
      extractMetaContent(
        '<meta name="description" content="first"><meta property="og:title" content="second">',
        { property: 'og:title', name: 'description' },
      ),
    ).toBe('first');
  });

  it('does not recover a fake opener inside an unterminated quoted suffix', () => {
    const html =
      '<meta content="' + '<metal>'.repeat(8192) + "<meta property='og:title' content='fake'>";
    expect(scanNextMetaTag(html, 0)).toBeNull();
    expect(extractMetaContent(html, { property: 'og:title' })).toBeUndefined();
  });

  it.each(['\t', '\r\n', '/', ' '])('keeps meta opener boundary %j', (boundary) => {
    const html = `<MeTa${boundary}property='og:title' content='&amp;apos; &APOS; &#39;'>`;
    expect(extractMetaContent(html, { property: 'og:title' })).toBe("&apos; ' '");
  });

  it('extracts meta content when a quoted attribute embeds a literal >', () => {
    const html = `<meta property="og:title" content="A > B"><meta name="description" content="ok">`;
    expect(extractMetaContent(html, { property: 'og:title' })).toBe('A > B');
    expect(extractMetaContent(html, { name: 'description' })).toBe('ok');
  });

  it('decodes &gt; inside a quoted meta attribute value', () => {
    const html = `<meta property="og:title" content="A &gt; B">`;
    expect(extractMetaContent(html, { property: 'og:title' })).toBe('A > B');
    expect(parseMetaTagAttributes('content="A &gt; B"').content).toBe('A > B');
  });

  it('advances past a completed meta tag and ignores an unterminated opener suffix', () => {
    const html =
      `<meta property="og:title" content="Before">` +
      `<meta property="og:description" content="never closed`;
    expect(extractMetaContent(html, { property: 'og:title' })).toBe('Before');
    expect(extractMetaContent(html, { property: 'og:description' })).toBeUndefined();
    const first = scanNextMetaTag(html, 0);
    expect(first?.attrText).toContain('og:title');
    expect(scanNextMetaTag(html, first!.nextIndex)).toBeNull();
  });

  it('skips non-meta openers like <metal> without treating them as tags', () => {
    const html = `<metal property="og:title" content="nope"><meta property="og:title" content="yes">`;
    expect(extractMetaContent(html, { property: 'og:title' })).toBe('yes');
  });

  it('skips oversized meta attr text and continues to a later valid tag', () => {
    const longToken = 'x'.repeat(LINK_PREVIEW_MAX_META_ATTR_CHARS + 1);
    const html = `<meta ${longToken}>` + `<meta property="og:title" content="after oversized">`;
    expect(extractMetaContent(html, { property: 'og:title' })).toBe('after oversized');
  });

  it('produces a preview when og:title contains an embedded greater-than', async () => {
    const html = `<meta property="og:title" content="Score A &gt; B">`;
    mockFetch.mockResolvedValue(makeStreamResponse(html));
    const result = await fetchLinkPreview('https://example.com');
    expect(result).toEqual({ title: 'Score A > B' });
  });

  it('parses Imgur-style React Helmet OG tags with interleaved attributes', async () => {
    const html = [
      `<title>Imgur: The magic of the Internet</title>`,
      `<meta property="og:title" data-react-helmet="true" content="imgur.com">`,
      `<meta property="og:description" data-react-helmet="true" content="Discover the magic">`,
      `<meta property="og:image" data-react-helmet="true" content="https://i.imgur.com/ryoxde9.jpeg?fb">`,
    ].join('');
    const jpegBytes = Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]);
    mockFetch.mockImplementation(((input: string | URL | Request) => {
      const href =
        typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      let hostname = '';
      try {
        hostname = new URL(href).hostname.toLowerCase();
      } catch {
        // catch-no-log-ok test mock may receive partial URLs
      }
      if (hostname === 'i.imgur.com') {
        return Promise.resolve(
          mockUndiciResponse({
            ok: true,
            status: 200,
            headers: new Headers({ 'content-type': 'image/jpeg' }),
            body: new ReadableStream<Uint8Array>({
              start(c) {
                c.enqueue(jpegBytes);
                c.close();
              },
            }),
          }),
        );
      }
      return Promise.resolve(makeStreamResponse(html));
    }) as typeof undiciFetch);
    const result = await fetchLinkPreview('https://imgur.com/a/lo1IoGq');
    expect(result).toEqual({
      title: 'imgur.com',
      description: 'Discover the magic',
      image: expect.stringMatching(/^data:image\/jpeg;base64,/),
    });
  });

  it('parses single-quoted meta attributes', async () => {
    const html = `<meta property='og:title' content='Quoted Title'>`;
    mockFetch.mockResolvedValue(makeStreamResponse(html));
    const result = await fetchLinkPreview('https://example.com');
    expect(result?.title).toBe('Quoted Title');
  });

  it('falls back to twitter:image when og:image is absent', async () => {
    const html = [
      `<meta property="og:title" content="Tweet Card">`,
      `<meta name="twitter:image" content="https://example.com/tw.png">`,
    ].join('\n');
    const pngBytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    mockFetch.mockImplementation(((input: string | URL | Request) => {
      const href =
        typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (href.endsWith('/tw.png')) {
        return Promise.resolve(
          mockUndiciResponse({
            ok: true,
            status: 200,
            headers: new Headers({ 'content-type': 'image/png' }),
            body: new ReadableStream<Uint8Array>({
              start(c) {
                c.enqueue(pngBytes);
                c.close();
              },
            }),
          }),
        );
      }
      return Promise.resolve(makeStreamResponse(html));
    }) as typeof undiciFetch);
    const result = await fetchLinkPreview('https://example.com');
    expect(result).toEqual({
      title: 'Tweet Card',
      image: expect.stringMatching(/^data:image\/png;base64,/),
    });
  });

  it('decodes HTML entities in og:image URLs before fetch', async () => {
    const html = [
      `<meta property="og:title" content="Entity URL">`,
      `<meta property="og:image" content="https://example.com/a.jpg?x=1&amp;y=2">`,
    ].join('\n');
    const jpegBytes = Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]);
    const fetchedHrefs: string[] = [];
    mockFetch.mockImplementation(((input: string | URL | Request) => {
      const href =
        typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      fetchedHrefs.push(href);
      if (href.includes('/a.jpg')) {
        return Promise.resolve(
          mockUndiciResponse({
            ok: true,
            status: 200,
            headers: new Headers({ 'content-type': 'image/jpeg' }),
            body: new ReadableStream<Uint8Array>({
              start(c) {
                c.enqueue(jpegBytes);
                c.close();
              },
            }),
          }),
        );
      }
      return Promise.resolve(makeStreamResponse(html));
    }) as typeof undiciFetch);
    const result = await fetchLinkPreview('https://example.com');
    expect(fetchedHrefs.some((h) => h === 'https://example.com/a.jpg?x=1&y=2')).toBe(true);
    expect(result).toEqual({
      title: 'Entity URL',
      image: expect.stringMatching(/^data:image\/jpeg;base64,/),
    });
  });

  it('proxies https og:image URLs as data URLs in main (SSRF guard)', async () => {
    const html = [
      `<meta property="og:title" content="Title">`,
      `<meta property="og:description" content="Desc text">`,
      `<meta property="og:image" content="https://example.com/img.png">`,
    ].join('\n');
    const pngBytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    mockFetch.mockImplementation(((input: string | URL | Request) => {
      const host = fetchRequestHostname(input);
      const href =
        typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      let path = '';
      try {
        path = new URL(href).pathname;
      } catch {
        // catch-no-log-ok test mock may receive partial URLs
      }
      if (host === 'example.com' && path.endsWith('/img.png')) {
        return Promise.resolve(
          mockUndiciResponse({
            ok: true,
            status: 200,
            headers: new Headers({ 'content-type': 'image/png' }),
            body: new ReadableStream<Uint8Array>({
              start(c) {
                c.enqueue(pngBytes);
                c.close();
              },
            }),
          }),
        );
      }
      return Promise.resolve(makeStreamResponse(html));
    }) as typeof undiciFetch);
    const result = await fetchLinkPreview('https://example.com');
    expect(result).toEqual({
      title: 'Title',
      description: 'Desc text',
      image: expect.stringMatching(/^data:image\/png;base64,/),
    });
  });

  it('rejects image/svg+xml og:image responses (XML script/entity risk)', async () => {
    const html = [
      `<meta property="og:title" content="SVG trap">`,
      `<meta property="og:image" content="https://example.com/img.svg">`,
    ].join('\n');
    const svgBytes = new TextEncoder().encode('<svg onload="alert(1)"></svg>');
    mockFetch.mockImplementation(((input: string | URL | Request) => {
      const host = fetchRequestHostname(input);
      const href =
        typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      let path = '';
      try {
        path = new URL(href).pathname;
      } catch {
        // catch-no-log-ok test mock may receive partial URLs
      }
      if (host === 'example.com' && path.endsWith('/img.svg')) {
        return Promise.resolve(
          mockUndiciResponse({
            ok: true,
            status: 200,
            headers: new Headers({ 'content-type': 'image/svg+xml' }),
            body: new ReadableStream<Uint8Array>({
              start(c) {
                c.enqueue(svgBytes);
                c.close();
              },
            }),
          }),
        );
      }
      return Promise.resolve(makeStreamResponse(html));
    }) as typeof undiciFetch);

    const result = await fetchLinkPreview('https://example.com');
    expect(result?.title).toBe('SVG trap');
    expect(result?.image).toBeUndefined();
  });

  it('blocks proxied image fetch when og:image hostname resolves to private IPv4', async () => {
    const pageHtml = [
      `<meta property="og:title" content="DNS trap">`,
      `<meta property="og:image" content="https://opengraph.githubassets.com/abc/trap.png">`,
    ].join('\n');
    mockFetch.mockImplementation(((input: string | URL | Request) => {
      const host = fetchRequestHostname(input);
      if (host === 'opengraph.githubassets.com') {
        return Promise.resolve(
          mockUndiciResponse({
            ok: true,
            status: 200,
            headers: new Headers({ 'content-type': 'image/png' }),
            body: new ReadableStream<Uint8Array>({
              start(c) {
                c.enqueue(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
                c.close();
              },
            }),
          }),
        );
      }
      return Promise.resolve(makeStreamResponse(pageHtml));
    }) as typeof undiciFetch);
    mockDnsLookup.mockImplementation((hostname: string) => {
      if (hostname === 'opengraph.githubassets.com') {
        return Promise.resolve({ address: '10.0.0.8', family: 4 });
      }
      return Promise.resolve({ address: '93.184.216.34', family: 4 });
    });

    const result = await fetchLinkPreview('https://example.com/page');
    expect(result?.title).toBe('DNS trap');
    expect(result?.image).toBeUndefined();
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('blocks an og:image mapped IPv4 loopback literal', async () => {
    const pageHtml = [
      `<meta property="og:title" content="Mapped image trap">`,
      `<meta property="og:image" content="https://[::ffff:7f00:1]/secret.png">`,
    ].join('\n');
    mockFetch.mockResolvedValue(makeStreamResponse(pageHtml));

    const result = await fetchLinkPreview('https://example.com/page');
    expect(result?.title).toBe('Mapped image trap');
    expect(result?.image).toBeUndefined();
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('blocks proxied image fetch when redirect targets a private host', async () => {
    const pageHtml = [
      `<meta property="og:title" content="Redirect trap">`,
      `<meta property="og:image" content="https://opengraph.githubassets.com/abc/trap.png">`,
    ].join('\n');
    mockFetch.mockImplementation(((input: string | URL | Request) => {
      const host = fetchRequestHostname(input);
      if (host === 'opengraph.githubassets.com') {
        return Promise.resolve(
          mockUndiciResponse({
            ok: false,
            status: 302,
            headers: new Headers({ location: 'http://127.0.0.1/secret.png' }),
          }),
        );
      }
      return Promise.resolve(makeStreamResponse(pageHtml));
    }) as typeof undiciFetch);

    const result = await fetchLinkPreview('https://example.com/page');
    expect(result?.title).toBe('Redirect trap');
    expect(result?.image).toBeUndefined();
  });

  it('blocks an image redirect to a mapped IPv4 loopback literal', async () => {
    const pageHtml = [
      `<meta property="og:title" content="Mapped redirect trap">`,
      `<meta property="og:image" content="https://opengraph.githubassets.com/abc/trap.png">`,
    ].join('\n');
    mockFetch.mockImplementation(((input: string | URL | Request) => {
      if (fetchRequestHostname(input) === 'opengraph.githubassets.com') {
        return Promise.resolve(
          mockUndiciResponse({
            ok: false,
            status: 302,
            headers: new Headers({ location: 'https://[::ffff:7f00:1]/secret.png' }),
          }),
        );
      }
      return Promise.resolve(makeStreamResponse(pageHtml));
    }) as typeof undiciFetch);

    const result = await fetchLinkPreview('https://example.com/page');
    expect(result?.title).toBe('Mapped redirect trap');
    expect(result?.image).toBeUndefined();
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('proxies GitHub opengraph images as data URLs in main', async () => {
    const pageHtml = [
      `<meta property="og:title" content="mesh-client">`,
      `<meta property="og:image" content="https://opengraph.githubassets.com/abc/Colorado-Mesh/mesh-client">`,
    ].join('\n');
    const pngBytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const imageStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(pngBytes);
        controller.close();
      },
    });
    mockFetch.mockImplementation(((input: string | URL | Request) => {
      if (fetchRequestHostname(input) === 'opengraph.githubassets.com') {
        return Promise.resolve(
          mockUndiciResponse({
            ok: true,
            status: 200,
            headers: new Headers({ 'content-type': 'image/png' }),
            body: imageStream,
          }),
        );
      }
      return Promise.resolve(makeStreamResponse(pageHtml));
    }) as typeof undiciFetch);

    const result = await fetchLinkPreview('https://github.com/Colorado-Mesh/mesh-client');
    expect(result?.title).toBe('mesh-client');
    expect(result?.image).toMatch(/^data:image\/png;base64,/);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('omits image when GitHub opengraph CDN returns 429', async () => {
    const pageHtml = [
      `<meta property="og:title" content="mesh-client">`,
      `<meta property="og:image" content="https://opengraph.githubassets.com/abc/Colorado-Mesh/mesh-client">`,
    ].join('\n');
    mockFetch.mockImplementation(((input: string | URL | Request) => {
      if (fetchRequestHostname(input) === 'opengraph.githubassets.com') {
        return Promise.resolve(mockUndiciResponse({ ok: false, status: 429 }));
      }
      return Promise.resolve(makeStreamResponse(pageHtml));
    }) as typeof undiciFetch);

    const result = await fetchLinkPreview('https://github.com/Colorado-Mesh/mesh-client');
    expect(result).toEqual({ title: 'mesh-client', description: undefined, image: undefined });

    const cached = await fetchLinkPreview('https://github.com/Colorado-Mesh/mesh-client');
    expect(cached).toEqual(result);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('caches preview metadata by page URL', async () => {
    const html = `<meta property="og:title" content="Cached">`;
    mockFetch.mockResolvedValue(makeStreamResponse(html));
    await fetchLinkPreview('https://example.com/cached');
    await fetchLinkPreview('https://example.com/cached');
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('does not charge cache hits against the uncached rate limit', async () => {
    const html = `<meta property="og:title" content="Cached">`;
    mockFetch.mockResolvedValue(makeStreamResponse(html));
    await fetchLinkPreview('https://example.com/rate-cache');
    for (let i = 0; i < LINK_PREVIEW_RATE_LIMIT_MAX + 5; i++) {
      expect(await fetchLinkPreview('https://example.com/rate-cache')).toEqual({
        title: 'Cached',
        description: undefined,
        image: undefined,
      });
    }
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('does not charge joined in-flight requests against the uncached rate limit', async () => {
    let resolveFetch!: (value: UndiciFetchResponse) => void;
    const pending = new Promise<UndiciFetchResponse>((resolve) => {
      resolveFetch = resolve;
    });
    mockFetch.mockReturnValueOnce(pending);
    const p1 = fetchLinkPreview('https://example.com/dedup-rate');
    const p2 = fetchLinkPreview('https://example.com/dedup-rate');
    resolveFetch(makeStreamResponse(`<meta property="og:title" content="Dedup">`));
    await expect(Promise.all([p1, p2])).resolves.toEqual([
      { title: 'Dedup', description: undefined, image: undefined },
      { title: 'Dedup', description: undefined, image: undefined },
    ]);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('rate-limits new uncached preview fetches', async () => {
    mockFetch.mockImplementation(() =>
      Promise.resolve(makeStreamResponse(`<meta property="og:title" content="T">`)),
    );
    for (let i = 0; i < LINK_PREVIEW_RATE_LIMIT_MAX; i++) {
      expect(await fetchLinkPreview(`https://example.com/rate-${i}`)).not.toBeNull();
    }
    const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});
    try {
      expect(await fetchLinkPreview('https://example.com/rate-overflow')).toBeNull();
      expect(debugSpy.mock.calls.some((c) => String(c[0]).includes('rate limited'))).toBe(true);
    } finally {
      debugSpy.mockRestore();
    }
  });

  it('rejects http:// og:image (must be https)', async () => {
    const html = [
      `<meta property="og:title" content="Title">`,
      `<meta property="og:image" content="http://example.com/img.png">`,
    ].join('\n');
    mockFetch.mockResolvedValue(makeStreamResponse(html));
    const result = await fetchLinkPreview('https://example.com');
    expect(result?.image).toBeUndefined();
  });

  it('reads only up to LINK_PREVIEW_MAX_HTML_BYTES', async () => {
    const bigChunk = new Uint8Array(200_000).fill(65); // 200 KB of 'A'
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bigChunk);
        controller.close();
      },
    });
    mockFetch.mockResolvedValue(
      mockUndiciResponse({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'text/html' }),
        body: stream,
      }),
    );
    // No title in 200KB of 'A's → returns null without OOMing
    expect(await fetchLinkPreview('https://example.com')).toBeNull();
  });

  it('returns null and logs on fetch error', async () => {
    const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});
    mockFetch.mockRejectedValue(new Error('network failure'));
    expect(await fetchLinkPreview('https://example.com')).toBeNull();
    expect(debugSpy).toHaveBeenCalledWith(
      '[chat] fetchLinkPreview error:',
      expect.stringContaining('network failure'),
    );
  });

  it('returns null without unhandled rejection when body read times out', async () => {
    const timeoutErr = new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    const stream = new ReadableStream<Uint8Array>({
      pull() {
        return Promise.reject(timeoutErr);
      },
      cancel() {
        return Promise.reject(timeoutErr);
      },
    });
    mockFetch.mockResolvedValue(
      mockUndiciResponse({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'text/html' }),
        body: stream,
      }),
    );

    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      expect(await fetchLinkPreview('https://example.com/slow')).toBeNull();
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('does not leave unhandled rejection when image body reader cancel rejects', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);

    const pageHtml = [
      `<meta property="og:title" content="mesh-client">`,
      `<meta property="og:image" content="https://opengraph.githubassets.com/abc/Colorado-Mesh/mesh-client">`,
    ].join('\n');
    const cancelErr = new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    mockFetch.mockImplementation(((input: string | URL | Request) => {
      if (fetchRequestHostname(input) === 'opengraph.githubassets.com') {
        return Promise.resolve({
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'image/png' }),
          body: {
            getReader: () => ({
              read: () => Promise.resolve({ done: true, value: undefined }),
              cancel: () => Promise.reject(cancelErr),
            }),
          },
        } as unknown as Response);
      }
      return Promise.resolve(makeStreamResponse(pageHtml));
    }) as typeof undiciFetch);

    const result = await fetchLinkPreview('https://github.com/Colorado-Mesh/mesh-client');
    expect(result?.title).toBe('mesh-client');
    expect(result?.image).toBeUndefined();
    expect(unhandled).toHaveLength(0);
    process.off('unhandledRejection', onUnhandled);
  });

  it('rejects http URLs before DNS or network access', async () => {
    const html = `<meta property="og:title" content="HTTP Title">`;
    mockFetch.mockResolvedValue(makeStreamResponse(html));
    expect(await fetchLinkPreview('http://example.com/page')).toBeNull();
    expect(mockDnsLookup).not.toHaveBeenCalled();
    expect(mockFetch).not.toHaveBeenCalled();
    expect(agentConnectOpts).toHaveLength(0);
  });

  it('deduplicates concurrent preview fetches for the same URL', async () => {
    const html = `<meta property="og:title" content="Deduped">`;
    mockFetch.mockImplementation(
      () =>
        new Promise((resolve) => {
          setTimeout(() => {
            resolve(makeStreamResponse(html));
          }, 20);
        }),
    );
    const [a, b] = await Promise.all([
      fetchLinkPreview('https://example.com/dedup'),
      fetchLinkPreview('https://example.com/dedup'),
    ]);
    expect(a?.title).toBe('Deduped');
    expect(b?.title).toBe('Deduped');
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('returns null when resolved address is private for HTML fetch', async () => {
    mockDnsLookup.mockResolvedValue({ address: '10.0.0.5', family: 4 });
    expect(await fetchLinkPreview('https://metadata.example.internal/page')).toBeNull();
    expect(mockFetch).not.toHaveBeenCalled();
  });
});
