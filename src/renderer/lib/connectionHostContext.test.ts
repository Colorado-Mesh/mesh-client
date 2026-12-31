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
    log: {
      getRecentLines: vi.fn().mockResolvedValue([]),
      getBackupLogSummary: vi.fn().mockResolvedValue({ errors: 0, warnings: 0, mcLSamples: [] }),
    },
    reticulum: {
      detectSystemInstance: vi.fn().mockResolvedValue({ running: true, serialPorts: ['/dev/x'] }),
      getStatus: vi.fn().mockResolvedValue({ running: false, port: 0, pid: null }),
      ...((overrides.reticulum as Record<string, unknown> | undefined) ?? {}),
    },
    ...Object.fromEntries(Object.entries(overrides).filter(([key]) => key !== 'reticulum')),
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
    expect(win.windowsPairStatePeripheralId).toBe('abc');
    expect(win.protocol).toBe('meshcore');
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
    expect(ctx.logCategoryIds).toEqual([]);
    expect(ctx.mcLSamples).toEqual([]);
  });

  it('reports live Reticulum sidecar state and only warns when it is actually stopped', async () => {
    installApi({
      reticulum: {
        detectSystemInstance: vi.fn().mockResolvedValue({ running: false, serialPorts: [] }),
        getStatus: vi.fn().mockResolvedValue({
          running: true,
          port: 19437,
          pid: 42,
          healthy: true,
        }),
      },
    });
    const running = await collectConnectionHostContext({
      protocol: 'reticulum',
      transport: null,
      platform: 'darwin',
    });
    expect(running.reticulumSidecar).toEqual({
      running: true,
      healthy: true,
      hasError: false,
    });
    expect(running.snapshotWarningCodes).not.toContain('sidecarNotRunning');
  });

  it('surfaces stopped Reticulum sidecar with its error flag when status is sampled', async () => {
    installApi({
      reticulum: {
        detectSystemInstance: vi.fn().mockResolvedValue({ running: false, serialPorts: [] }),
        getStatus: vi.fn().mockResolvedValue({
          running: false,
          port: 0,
          pid: null,
          healthy: false,
          lastError: 'health poll timeout',
        }),
      },
    });
    const ctx = await collectConnectionHostContext({
      protocol: 'reticulum',
      transport: null,
      platform: 'darwin',
    });
    expect(ctx.reticulumSidecar).toEqual({
      running: false,
      healthy: false,
      hasError: true,
    });
  });

  it('degrades Reticulum sidecar status to unknown when getStatus fails', async () => {
    installApi({
      reticulum: {
        detectSystemInstance: vi.fn().mockResolvedValue({ running: false, serialPorts: [] }),
        getStatus: vi.fn().mockRejectedValue(new Error('ipc failed')),
      },
    });
    const ctx = await collectConnectionHostContext({
      protocol: 'reticulum',
      transport: null,
      platform: 'darwin',
    });
    expect(ctx.reticulumSidecar).toBeNull();
    expect(ctx.snapshotWarningCodes).not.toContain('sidecarNotRunning');
  });

  it('reads the backup log aggregate summary without raw message text', async () => {
    const getBackupLogSummary = vi.fn().mockResolvedValue({
      errors: 2,
      warnings: 1,
      mcLSamples: ['mcL1378', 'mcL1086'],
    });
    installApi({ log: { getRecentLines: vi.fn().mockResolvedValue([]), getBackupLogSummary } });
    const ctx = await collectConnectionHostContext({
      protocol: 'reticulum',
      transport: null,
      platform: 'darwin',
    });
    expect(getBackupLogSummary).toHaveBeenCalledWith('reticulum');
    expect(ctx.previousLogErrors).toBe(2);
    expect(ctx.previousLogWarnings).toBe(1);
    expect(ctx.previousMcLSamples).toEqual(['mcL1378', 'mcL1086']);
  });

  it('filters current-log mcL samples to shared and owned entries', async () => {
    installApi({
      log: {
        getRecentLines: vi.fn().mockResolvedValue([
          {
            ts: 1,
            level: 'error',
            source: 'renderer',
            protocol: 'meshtastic',
            message: 'mcL9999 [meshtasticTransportLoss] other stack',
          },
          {
            ts: 2,
            level: 'warn',
            source: 'renderer',
            message: 'mcL1086 [useReticulumSidecarApi] autostart failed',
          },
          {
            ts: 3,
            level: 'warn',
            source: 'main',
            message: 'mcL0002 shared connection warning',
          },
        ]),
      },
    });
    const ctx = await collectConnectionHostContext({
      protocol: 'reticulum',
      transport: null,
      platform: 'darwin',
    });
    expect(ctx.mcLSamples).toContain('mcL1086');
    expect(ctx.mcLSamples).toContain('mcL0002');
    expect(ctx.mcLSamples).not.toContain('mcL9999');
  });

  it('surfaces Analyze category ids and mcL samples from recent warn/error lines', async () => {
    installApi({
      log: {
        getRecentLines: vi.fn().mockResolvedValue([
          {
            ts: 1,
            level: 'error',
            source: 'main',
            message: 'mcL0962 [meshtasticTransportLoss] serial link lost',
          },
          {
            ts: 2,
            level: 'warn',
            source: 'main',
            message: 'mcL1131 [serialDeliveryHealth] transport-loss protocol=meshtastic',
          },
          {
            ts: 3,
            level: 'info',
            source: 'main',
            message: 'mcL0001 should not appear from info',
          },
        ]),
      },
    });
    const { collectMcLSamplesFromEntries } = await import('./connectionHostContext');
    expect(
      collectMcLSamplesFromEntries([
        { level: 'error', message: 'mcL0962 x' },
        { level: 'info', message: 'mcL0001 y' },
      ]),
    ).toEqual(['mcL0962']);

    const ctx = await collectConnectionHostContext({
      protocol: 'meshtastic',
      transport: 'serial',
      platform: 'darwin',
    });
    expect(ctx.logErrors).toBeGreaterThanOrEqual(1);
    expect(ctx.mcLSamples).toEqual(expect.arrayContaining(['mcL0962', 'mcL1131']));
    expect(ctx.mcLSamples).not.toContain('mcL0001');
    expect(ctx.logCategoryIds.length).toBeGreaterThan(0);
  });
});
