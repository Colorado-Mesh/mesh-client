// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createElectronAPIMock } from '@/renderer/vitest.electronApiMock';

import { connectionDriver } from '../drivers/ConnectionDriver';
import { retireSupersededMeshcoreOpen } from './meshcoreSupersededOpen';

describe('retireSupersededMeshcoreOpen', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    window.electronAPI = createElectronAPIMock();
  });

  it('releases only the stale slot when a newer RF slot is live', async () => {
    vi.spyOn(connectionDriver, 'hasOtherRfSlot').mockReturnValue(true);
    const releaseSlot = vi.spyOn(connectionDriver, 'releaseSlot').mockResolvedValue(undefined);
    const disconnectTransport = vi
      .spyOn(connectionDriver, 'disconnectTransport')
      .mockResolvedValue(undefined);
    const tcpDisconnect = vi.fn().mockResolvedValue(undefined);
    window.electronAPI.meshcore.tcp.disconnect = tcpDisconnect;

    await expect(retireSupersededMeshcoreOpen('t-stale', 'id-1', 'tcp')).resolves.toBe(true);

    expect(releaseSlot).toHaveBeenCalledWith('t-stale');
    expect(disconnectTransport).not.toHaveBeenCalled();
    expect(tcpDisconnect).not.toHaveBeenCalled();
  });

  it('tears down an alone stale tcp open and its shared socket', async () => {
    vi.spyOn(connectionDriver, 'hasOtherRfSlot').mockReturnValue(false);
    const releaseSlot = vi.spyOn(connectionDriver, 'releaseSlot').mockResolvedValue(undefined);
    const disconnectTransport = vi
      .spyOn(connectionDriver, 'disconnectTransport')
      .mockResolvedValue(undefined);
    const tcpDisconnect = vi.fn().mockResolvedValue(undefined);
    window.electronAPI.meshcore.tcp.disconnect = tcpDisconnect;

    await expect(retireSupersededMeshcoreOpen('t-stale', 'id-1', 'tcp')).resolves.toBe(false);

    expect(releaseSlot).not.toHaveBeenCalled();
    expect(disconnectTransport).toHaveBeenCalledWith('t-stale');
    expect(tcpDisconnect).toHaveBeenCalledTimes(1);
  });

  it('leaves the shared socket alone for an alone stale serial open', async () => {
    vi.spyOn(connectionDriver, 'hasOtherRfSlot').mockReturnValue(false);
    vi.spyOn(connectionDriver, 'releaseSlot').mockResolvedValue(undefined);
    vi.spyOn(connectionDriver, 'disconnectTransport').mockResolvedValue(undefined);
    const tcpDisconnect = vi.fn().mockResolvedValue(undefined);
    window.electronAPI.meshcore.tcp.disconnect = tcpDisconnect;

    await expect(retireSupersededMeshcoreOpen('t-stale', 'id-1', 'serial')).resolves.toBe(false);

    expect(tcpDisconnect).not.toHaveBeenCalled();
  });
});
