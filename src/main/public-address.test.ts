// @vitest-environment node
import dns from 'node:dns/promises';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { pinnedLookup, resolvePublicAddress } from './public-address';

vi.mock('node:dns/promises', () => ({
  default: { lookup: vi.fn() },
  lookup: vi.fn(),
}));

const MESSAGES = { timeout: 'lookup timed out', notPublic: 'needs a public address' };

afterEach(() => {
  vi.useRealTimers();
  vi.mocked(dns.lookup).mockReset();
});

describe('resolvePublicAddress', () => {
  it('resolves a global address', async () => {
    vi.mocked(dns.lookup).mockResolvedValue({ address: '93.184.216.34', family: 4 });
    await expect(resolvePublicAddress('example.org', MESSAGES)).resolves.toEqual({
      address: '93.184.216.34',
      family: 4,
    });
    expect(dns.lookup).toHaveBeenCalledWith('example.org', { order: 'verbatim' });
  });

  it('rejects a private address with the notPublic message', async () => {
    vi.mocked(dns.lookup).mockResolvedValue({ address: '10.0.0.5', family: 4 });
    await expect(resolvePublicAddress('intranet.example.org', MESSAGES)).rejects.toThrow(
      'needs a public address',
    );
  });

  it('rejects after timeoutMs with the timeout message', async () => {
    vi.useFakeTimers();
    let fail: (e: Error) => void = () => {};
    vi.mocked(dns.lookup).mockReturnValue(
      new Promise((_, reject) => {
        fail = reject;
      }) as never,
    );
    const pending = resolvePublicAddress('slow.example.org', MESSAGES, 50);
    const assertion = expect(pending).rejects.toThrow('lookup timed out');
    await vi.advanceTimersByTimeAsync(60);
    await assertion;
    // The OS lookup ends later with its own error; nothing else reports it.
    fail(new Error('ENOTFOUND'));
    await vi.advanceTimersByTimeAsync(0);
  });

  it('starts no more than two lookups while earlier ones are still running', async () => {
    vi.useFakeTimers();
    const settle: (() => void)[] = [];
    vi.mocked(dns.lookup).mockImplementation(
      () =>
        new Promise((resolve) => {
          settle.push(() => {
            resolve({ address: '93.184.216.34', family: 4 });
          });
        }) as never,
    );
    const first = expect(resolvePublicAddress('slow.example.org', MESSAGES, 50)).rejects.toThrow(
      'lookup timed out',
    );
    const second = expect(resolvePublicAddress('slow.example.org', MESSAGES, 50)).rejects.toThrow(
      'lookup timed out',
    );
    await vi.advanceTimersByTimeAsync(60);
    await first;
    await second;

    // Both OS lookups still hold resolver threads, so a third request starts none.
    await expect(resolvePublicAddress('slow.example.org', MESSAGES, 50)).rejects.toThrow(
      'lookup timed out',
    );
    expect(dns.lookup).toHaveBeenCalledTimes(2);

    // Once one of them ends, a new request resolves again.
    settle[0]();
    await vi.advanceTimersByTimeAsync(0);
    vi.mocked(dns.lookup).mockResolvedValueOnce({ address: '93.184.216.34', family: 4 });
    await expect(resolvePublicAddress('example.org', MESSAGES, 50)).resolves.toEqual({
      address: '93.184.216.34',
      family: 4,
    });
    expect(dns.lookup).toHaveBeenCalledTimes(3);
    settle[1]();
    await vi.advanceTimersByTimeAsync(0);
  });
});

describe('resolvePublicAddress across bundles', () => {
  it('shares the two-lookup limit between separate copies of the module', async () => {
    // The Beacon and reach check main bundles each inline their own copy of this module.
    vi.useFakeTimers();
    const settle: (() => void)[] = [];
    vi.mocked(dns.lookup).mockImplementation(
      () =>
        new Promise((resolve) => {
          settle.push(() => {
            resolve({ address: '93.184.216.34', family: 4 });
          });
        }) as never,
    );
    vi.resetModules();
    const beacon = await import('./public-address');
    vi.resetModules();
    const reach = await import('./public-address');
    expect(reach.resolvePublicAddress).not.toBe(beacon.resolvePublicAddress);

    const first = expect(
      beacon.resolvePublicAddress('slow.example.org', MESSAGES, 50),
    ).rejects.toThrow('lookup timed out');
    const second = expect(
      beacon.resolvePublicAddress('slow.example.org', MESSAGES, 50),
    ).rejects.toThrow('lookup timed out');
    await vi.advanceTimersByTimeAsync(60);
    await first;
    await second;

    // The other copy sees the two lookups still running and starts none.
    await expect(reach.resolvePublicAddress('slow.example.org', MESSAGES, 50)).rejects.toThrow(
      'lookup timed out',
    );
    expect(dns.lookup).toHaveBeenCalledTimes(2);

    settle[0]();
    settle[1]();
    await vi.advanceTimersByTimeAsync(0);
  });
});

describe('pinnedLookup', () => {
  it('answers both all and single lookups with the pinned address', () => {
    const lookup = pinnedLookup({ address: '2606:2800:220:1::1', family: 6 });
    const all = vi.fn();
    lookup('example.org', { all: true }, all);
    expect(all).toHaveBeenCalledWith(null, [{ address: '2606:2800:220:1::1', family: 6 }]);
    const single = vi.fn();
    lookup('example.org', {}, single);
    expect(single).toHaveBeenCalledWith(null, '2606:2800:220:1::1', 6);
  });
});
