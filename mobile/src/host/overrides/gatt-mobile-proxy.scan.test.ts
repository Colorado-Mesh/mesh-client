/**
 * Scan cancel on mobile matches the desktop proxy (#1609): stopScan ends the in-flight
 * startScan at once instead of letting it wait out its timeout, a second scan from the same
 * session is refused while one runs, and stopScan with no scan running asks the OS for nothing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const nativeCalls: string[] = [];

vi.mock('../hostChannel', () => ({
  callNative: (_plugin: string, method: string) => {
    nativeCalls.push(method);
    return Promise.resolve({});
  },
  onNativeEvent: () => () => {},
  requestUi: () => Promise.resolve(undefined),
}));

const { GattSidecarProxy } = await import('./gatt-mobile-proxy');

describe('mobile GATT scan cancel', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    nativeCalls.length = 0;
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('stopScan ends a running scan without waiting out its timeout', async () => {
    const proxy = new GattSidecarProxy();
    let settled = false;
    const scan = proxy.startScan('meshcore', { timeoutSecs: 30 }).then((r) => {
      settled = true;
      return r;
    });
    await vi.waitFor(() => {
      expect(nativeCalls).toContain('requestLEScan');
    });
    await proxy.stopScan('meshcore');
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe(true);
    await expect(scan).resolves.toEqual({ ok: true });
    expect(nativeCalls.filter((m) => m === 'stopLEScan').length).toBeGreaterThan(0);
  });

  it('refuses a second scan from the same session while one runs', async () => {
    const proxy = new GattSidecarProxy();
    const first = proxy.startScan('meshtastic', { timeoutSecs: 5 });
    await vi.waitFor(() => {
      expect(nativeCalls).toContain('requestLEScan');
    });
    await expect(proxy.startScan('meshtastic', { timeoutSecs: 5 })).resolves.toEqual({
      ok: false,
      code: 'scan_busy',
      owner: 'meshtastic',
    });
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(first).resolves.toEqual({ ok: true });
  });

  it('stopScan with no scan running makes no native call', async () => {
    const proxy = new GattSidecarProxy();
    await proxy.stopScan('meshcom');
    expect(nativeCalls).toEqual([]);
  });
});
