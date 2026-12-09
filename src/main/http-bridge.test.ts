// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  createMeshtasticHttpBridge,
  HTTP_FROMRADIO_MAX_RESPONSE_BYTES,
  httpPreflight,
  httpWriteToRadio,
} from './http-bridge';

function inputToUrlString(input: string | URL | Request): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

describe('Meshtastic HTTP bridge (MAIN-01 & MAIN-04)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('rejects authority/path injection in preflight, connect, and write before calling fetch', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const bridge = createMeshtasticHttpBridge({
      fetchImpl: fetchMock,
      onData: vi.fn(),
      onOversizedResponse: vi.fn(),
    });
    for (const bad of [
      '[a]@127.0.0.1:8080/secret#',
      '127.0.0.1:80/secret#',
      '127.0.0.1:80@evil.example/pwn#',
      'http://127.0.0.1',
      '127.0.0.1/',
    ]) {
      await expect(httpPreflight(bad, false, fetchMock)).rejects.toThrow('Invalid host format');
      await expect(bridge.connect(bad, false)).rejects.toThrow('Invalid host format');
      await expect(httpWriteToRadio(bad, false, new Uint8Array([1]), fetchMock)).rejects.toThrow(
        'Invalid host format',
      );
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('canonicalizes bare IPv6 hosts in preflight, polling, and write URLs', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn<typeof fetch>().mockImplementation((input) => {
      const url = inputToUrlString(input);
      if (url.endsWith('/json/report')) return Promise.resolve(new Response('{}', { status: 200 }));
      if (url.endsWith('/api/v1/toradio'))
        return Promise.resolve(new Response('', { status: 200 }));
      return Promise.resolve(new Response(new Uint8Array(0), { status: 200 }));
    });
    const bridge = createMeshtasticHttpBridge({
      fetchImpl: fetchMock,
      onData: vi.fn(),
      onOversizedResponse: vi.fn(),
      intervalMs: 1000,
    });
    const authority = await bridge.connect('fc00::1', false);
    expect(authority).toBe('[fc00::1]');
    await bridge.write(new Uint8Array([1, 2, 3]));
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchMock.mock.calls.map(([url]) => inputToUrlString(url))).toEqual([
      'http://[fc00::1]/json/report',
      'http://[fc00::1]/api/v1/toradio',
      'http://[fc00::1]/api/v1/fromradio?all=false',
    ]);
    bridge.disconnect();
  });

  it('does not feed non-2xx error bodies into http:data or tight-loop within a tick', async () => {
    vi.useFakeTimers();
    let fromradioCalls = 0;
    const cancelSpy = vi.fn();
    const fetchMock = vi.fn<typeof fetch>().mockImplementation((input) => {
      const url = inputToUrlString(input);
      if (url.endsWith('/json/report')) return Promise.resolve(new Response('{}', { status: 200 }));
      fromradioCalls++;
      return Promise.resolve(
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('<html>500 Error</html>'));
              controller.close();
            },
            cancel: cancelSpy,
          }),
          { status: 500 },
        ),
      );
    });
    const onData = vi.fn();
    const bridge = createMeshtasticHttpBridge({
      fetchImpl: fetchMock,
      onData,
      onOversizedResponse: vi.fn(),
      intervalMs: 1000,
    });
    await bridge.connect('192.168.1.50:80', false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(fromradioCalls).toBe(1);
    expect(onData).not.toHaveBeenCalled();
    expect(cancelSpy).toHaveBeenCalledTimes(1);
    bridge.disconnect();
  });

  it('fences disconnect() during pending httpPreflight so polling never starts', async () => {
    vi.useFakeTimers();
    let resolvePreflight!: (res: Response) => void;
    const fetchMock = vi.fn<typeof fetch>().mockImplementation((input) => {
      const url = inputToUrlString(input);
      if (url.endsWith('/json/report')) {
        return new Promise<Response>((resolve) => {
          resolvePreflight = resolve;
        });
      }
      return Promise.resolve(new Response(new Uint8Array([9]), { status: 200 }));
    });
    const onData = vi.fn();
    const bridge = createMeshtasticHttpBridge({
      fetchImpl: fetchMock,
      onData,
      onOversizedResponse: vi.fn(),
      intervalMs: 500,
    });
    const connecting = bridge.connect('192.168.1.50:80', false);
    bridge.disconnect();
    resolvePreflight(new Response('{}', { status: 200 }));
    await expect(connecting).resolves.toBeNull();
    expect(bridge.isConnected()).toBe(false);
    await vi.advanceTimersByTimeAsync(2000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(onData).not.toHaveBeenCalled();
  });

  it('fences overlapping connect(hostA) and connect(hostB) so hostA cannot clobber hostB', async () => {
    vi.useFakeTimers();
    let resolveHostA!: (res: Response) => void;
    const fetchMock = vi.fn<typeof fetch>().mockImplementation((input) => {
      const url = inputToUrlString(input);
      if (url === 'http://192.168.1.10/json/report') {
        return new Promise<Response>((resolve) => {
          resolveHostA = resolve;
        });
      }
      if (url === 'http://192.168.1.20/json/report') {
        return Promise.resolve(new Response('{}', { status: 200 }));
      }
      return Promise.resolve(new Response(new Uint8Array(0), { status: 200 }));
    });
    const bridge = createMeshtasticHttpBridge({
      fetchImpl: fetchMock,
      onData: vi.fn(),
      onOversizedResponse: vi.fn(),
      intervalMs: 500,
    });
    const connectA = bridge.connect('192.168.1.10', false);
    const connectB = bridge.connect('192.168.1.20', false);
    await expect(connectB).resolves.toBe('192.168.1.20');
    resolveHostA(new Response('{}', { status: 200 }));
    await expect(connectA).resolves.toBeNull();
    await vi.advanceTimersByTimeAsync(500);
    const polledUrls = fetchMock.mock.calls
      .map(([url]) => inputToUrlString(url))
      .filter((u) => u.includes('/fromradio'));
    expect(polledUrls).toEqual(['http://192.168.1.20/api/v1/fromradio?all=false']);
    bridge.disconnect();
  });

  it('rejects http:write with NetworkError on non-2xx PUT /api/v1/toradio and disconnects polling for clean reconnect', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn<typeof fetch>().mockImplementation((input) => {
      const url = inputToUrlString(input);
      if (url.endsWith('/json/report')) return Promise.resolve(new Response('{}', { status: 200 }));
      if (url.endsWith('/api/v1/toradio')) {
        return Promise.resolve(new Response('unavailable', { status: 503 }));
      }
      return Promise.resolve(new Response(new Uint8Array([1]), { status: 200 }));
    });
    const onData = vi.fn();
    const bridge = createMeshtasticHttpBridge({
      fetchImpl: fetchMock,
      onData,
      onOversizedResponse: vi.fn(),
      intervalMs: 500,
    });
    await bridge.connect('192.168.1.50', false);
    await expect(bridge.write(new Uint8Array([1, 2]))).rejects.toThrow(/NetworkError: HTTP 503/);
    // Disconnecting stops /fromradio polling so the watchdog replaces the errored WritableStream.
    expect(bridge.isConnected()).toBe(false);
    await vi.advanceTimersByTimeAsync(1500);
    expect(onData).not.toHaveBeenCalled();
  });

  it('disconnects and invokes onOversizedResponse when fromradio exceeds the response byte cap', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn<typeof fetch>().mockImplementation((input) => {
      const url = inputToUrlString(input);
      if (url.endsWith('/json/report')) return Promise.resolve(new Response('{}', { status: 200 }));
      return Promise.resolve(
        new Response(new Uint8Array(HTTP_FROMRADIO_MAX_RESPONSE_BYTES + 1), { status: 200 }),
      );
    });
    const onOversizedResponse = vi.fn();
    const bridge = createMeshtasticHttpBridge({
      fetchImpl: fetchMock,
      onData: vi.fn(),
      onOversizedResponse,
      intervalMs: 500,
    });
    await bridge.connect('192.168.1.50', false);
    await vi.advanceTimersByTimeAsync(500);
    expect(onOversizedResponse).toHaveBeenCalledTimes(1);
    expect(bridge.isConnected()).toBe(false);
    await vi.advanceTimersByTimeAsync(1500);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
