// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import { collectConnectionHostContext, hasDualSerialPorts } from './connectionHostContext';

vi.mock('./serialPortClaim', () => ({
  listAnyInAppSerialHolders: vi.fn(() => ['meshcore']),
}));
vi.mock('./windowsBlePairing', () => ({
  getWindowsBlePairState: vi.fn().mockResolvedValue('unpaired'),
}));

function installApi(overrides: Record<string, unknown> = {}): void {
  window.electronAPI = {
    bleCoexistence: { getState: vi.fn().mockResolvedValue({ scanOwner: 'reticulum' }) },
    reticulum: {
      detectSystemInstance: vi.fn().mockResolvedValue({ running: true, serialPorts: ['/dev/x'] }),
    },
    log: { getRecentLines: vi.fn().mockResolvedValue([]) },
    ...overrides,
  } as unknown as typeof window.electronAPI;
}

describe('hasDualSerialPorts', () => {
  it('is true only when two ports share a vendor and product id', () => {
    expect(
      hasDualSerialPorts([
        { usbVendorId: 1, usbProductId: 2 },
        { usbVendorId: 1, usbProductId: 2 },
      ]),
    ).toBe(true);
    expect(
      hasDualSerialPorts([
        { usbVendorId: 1, usbProductId: 2 },
        { usbVendorId: 1, usbProductId: 3 },
      ]),
    ).toBe(false);
    expect(hasDualSerialPorts([{}, {}])).toBe(false);
  });
});

describe('collectConnectionHostContext', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reads in-app serial holders for a serial target', async () => {
    installApi();
    const ctx = await collectConnectionHostContext({
      protocol: 'meshtastic',
      transport: 'serial',
      platform: 'darwin',
    });
    expect(ctx.serialHolders).toEqual(['meshcore']);
    expect(ctx.bleScanOwner).toBeNull();
    expect(ctx.externalRnsd).toBeNull();
  });

  it('reads the BLE scan owner everywhere and the pair state on Windows only', async () => {
    installApi();
    const win = await collectConnectionHostContext({
      protocol: 'meshcore',
      transport: 'ble',
      platform: 'win32',
      peripheralId: 'abc',
    });
    expect(win.bleScanOwner).toBe('reticulum');
    expect(win.windowsPairState).toBe('unpaired');
    const linux = await collectConnectionHostContext({
      protocol: 'meshcore',
      transport: 'ble',
      platform: 'linux',
      peripheralId: 'abc',
    });
    expect(linux.windowsPairState).toBeNull();
  });

  it('detects an external rnsd for Reticulum only', async () => {
    installApi();
    const ret = await collectConnectionHostContext({
      protocol: 'reticulum',
      transport: null,
      platform: 'linux',
    });
    expect(ret.externalRnsd).toEqual({ running: true, serialPorts: ['/dev/x'] });
  });

  it('degrades to unknown values when a probe fails', async () => {
    installApi({
      bleCoexistence: { getState: vi.fn().mockRejectedValue(new Error('ipc down')) },
      log: { getRecentLines: vi.fn().mockRejectedValue(new Error('no log')) },
    });
    const ctx = await collectConnectionHostContext({
      protocol: 'meshcom',
      transport: 'ble',
      platform: 'linux',
    });
    expect(ctx.bleScanOwner).toBeNull();
    expect(ctx.logErrors).toBe(0);
  });
});
