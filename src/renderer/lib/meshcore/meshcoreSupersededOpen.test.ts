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

  it('releases only the stale slot when a live sibling owns the session', async () => {
    const retire = vi
      .spyOn(connectionDriver, 'retireOpenTransport')
      .mockResolvedValue({ liveSibling: true });
    const tcpDisconnect = vi.fn().mockResolvedValue(undefined);
    window.electronAPI.meshcore.tcp.disconnect = tcpDisconnect;

    await expect(retireSupersededMeshcoreOpen('t-stale', 'tcp')).resolves.toBe(true);

    expect(retire).toHaveBeenCalledWith('t-stale', { sharedSession: true });
    expect(tcpDisconnect).not.toHaveBeenCalled();
  });

  it('closes the shared tcp socket only when no sibling survived', async () => {
    vi.spyOn(connectionDriver, 'retireOpenTransport').mockResolvedValue({ liveSibling: false });
    const tcpDisconnect = vi.fn().mockResolvedValue(undefined);
    window.electronAPI.meshcore.tcp.disconnect = tcpDisconnect;

    await expect(retireSupersededMeshcoreOpen('t-stale', 'tcp')).resolves.toBe(false);

    expect(tcpDisconnect).toHaveBeenCalledTimes(1);
  });

  it('treats serial as exclusive and never closes the shared tcp socket', async () => {
    const retire = vi
      .spyOn(connectionDriver, 'retireOpenTransport')
      .mockResolvedValue({ liveSibling: false });
    const tcpDisconnect = vi.fn().mockResolvedValue(undefined);
    window.electronAPI.meshcore.tcp.disconnect = tcpDisconnect;

    await expect(retireSupersededMeshcoreOpen('t-stale', 'serial')).resolves.toBe(false);

    expect(retire).toHaveBeenCalledWith('t-stale', { sharedSession: false });
    expect(tcpDisconnect).not.toHaveBeenCalled();
  });
});
