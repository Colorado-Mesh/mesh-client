/**
 * A bound UDP socket holds one 'udp' count in the link tracker (the Android foreground service),
 * whatever order the native side answers bind and close in.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

interface Pending {
  method: string;
  resolve: (v: unknown) => void;
  reject: (e: unknown) => void;
}

const calls: Pending[] = [];

vi.mock('../../hostChannel', () => ({
  callNative: (_plugin: string, method: string) =>
    new Promise((resolve, reject) => {
      calls.push({ method, resolve, reject });
    }),
  onNativeEvent: () => () => {},
  requestUi: () => Promise.resolve(undefined),
}));

const { activeLinkCount } = await import('../../linkTracker');
const dgram = await import('./dgram');

/** Answers the oldest pending native call for `method`. */
async function answer(method: string, value: unknown = {}): Promise<void> {
  await vi.waitFor(() => {
    expect(calls.some((c) => c.method === method)).toBe(true);
  });
  const i = calls.findIndex((c) => c.method === method);
  const [c] = calls.splice(i, 1);
  c.resolve(value);
  await new Promise((resolve) => setTimeout(resolve, 0));
}

async function fail(method: string, message: string): Promise<void> {
  await vi.waitFor(() => {
    expect(calls.some((c) => c.method === method)).toBe(true);
  });
  const i = calls.findIndex((c) => c.method === method);
  const [c] = calls.splice(i, 1);
  c.reject(new Error(message));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

afterEach(() => {
  calls.length = 0;
});

describe('dgram link count', () => {
  it('counts a socket once its bind succeeds and releases it on close', async () => {
    const before = activeLinkCount();
    const s = dgram.createSocket('udp4');
    s.bind(1799);
    await answer('udpCreate');
    expect(activeLinkCount()).toBe(before);
    await answer('udpBind', { address: '0.0.0.0', port: 1799 });
    expect(activeLinkCount()).toBe(before + 1);
    s.close();
    expect(activeLinkCount()).toBe(before);
    s.close();
    expect(activeLinkCount()).toBe(before);
  });

  it('does not count a bind that answers after close()', async () => {
    const before = activeLinkCount();
    const s = dgram.createSocket('udp4');
    const listening = vi.fn();
    s.on('listening', listening);
    s.bind(1799);
    await answer('udpCreate');
    s.close();
    await answer('udpBind', { address: '0.0.0.0', port: 1799 });
    expect(activeLinkCount()).toBe(before);
    expect(listening).not.toHaveBeenCalled();
  });

  it('does not count a failed bind, and reports the failure', async () => {
    const before = activeLinkCount();
    const s = dgram.createSocket('udp4');
    const errors: Error[] = [];
    s.on('error', (e: Error) => errors.push(e));
    s.bind(1799);
    await answer('udpCreate');
    await fail('udpBind', 'EADDRINUSE bind EADDRINUSE 0.0.0.0:1799');
    expect(activeLinkCount()).toBe(before);
    expect(errors.map((e) => e.message)).toEqual(['EADDRINUSE bind EADDRINUSE 0.0.0.0:1799']);
    s.close();
    expect(activeLinkCount()).toBe(before);
  });

  it('reports no error for a bind that fails after close()', async () => {
    const s = dgram.createSocket('udp4');
    const errors: unknown[] = [];
    s.on('error', (e: unknown) => errors.push(e));
    s.bind(1799);
    await answer('udpCreate');
    s.close();
    await fail('udpBind', 'EBADF socket closed');
    expect(errors).toEqual([]);
  });
});
