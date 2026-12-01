// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createElectronAPIMock } from '@/renderer/vitest.electronApiMock';

vi.mock('../protocols/meshcore/MeshCoreTransport', () => ({
  retireMeshcoreConnectionInbound: vi.fn(),
}));

import { connectionDriver } from '../drivers/ConnectionDriver';
import { retireMeshcoreConnectionInbound } from '../protocols/meshcore/MeshCoreTransport';
import {
  getSerialOpenHold,
  publishSerialOpenHold,
  releasePublishedSerialOpenHold,
} from '../serialPortClaim';
import { retireSupersededMeshcoreOpen } from './meshcoreSupersededOpen';

const retireInboundMock = vi.mocked(retireMeshcoreConnectionInbound);

describe('retireSupersededMeshcoreOpen', () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    retireInboundMock.mockClear();
    window.electronAPI = createElectronAPIMock();
    await releasePublishedSerialOpenHold('meshcore');
  });

  it('releases only the stale slot when a live sibling owns the session', async () => {
    const retire = vi
      .spyOn(connectionDriver, 'retireOpenTransport')
      .mockResolvedValue({ liveSibling: true, samePortSibling: false });
    const tcpDisconnect = vi.fn().mockResolvedValue(undefined);
    window.electronAPI.meshcore.tcp.disconnect = tcpDisconnect;

    const staleConn = { kind: 'meshcore-conn' };
    await expect(retireSupersededMeshcoreOpen('t-stale', 'tcp', null, staleConn)).resolves.toBe(
      true,
    );

    expect(retire).toHaveBeenCalledWith('t-stale', { sharedSession: true });
    expect(retireInboundMock).toHaveBeenCalledWith(staleConn);
    expect(tcpDisconnect).not.toHaveBeenCalled();
  });

  it('closes the shared tcp socket only when no sibling survived', async () => {
    vi.spyOn(connectionDriver, 'retireOpenTransport').mockResolvedValue({
      liveSibling: false,
      samePortSibling: false,
    });
    const tcpDisconnect = vi.fn().mockResolvedValue(undefined);
    window.electronAPI.meshcore.tcp.disconnect = tcpDisconnect;

    const staleConn = { kind: 'meshcore-conn' };
    await expect(retireSupersededMeshcoreOpen('t-stale', 'tcp', null, staleConn)).resolves.toBe(
      false,
    );

    expect(retireInboundMock).not.toHaveBeenCalled();
    expect(tcpDisconnect).toHaveBeenCalledTimes(1);
  });

  it('treats serial as exclusive and keeps a same-port hold', async () => {
    const stalePort = { close: vi.fn() } as unknown as SerialPort;
    publishSerialOpenHold('meshcore', stalePort);
    const retire = vi.spyOn(connectionDriver, 'retireOpenTransport').mockResolvedValue({
      liveSibling: true,
      samePortSibling: true,
    });
    const tcpDisconnect = vi.fn().mockResolvedValue(undefined);
    window.electronAPI.meshcore.tcp.disconnect = tcpDisconnect;

    await expect(
      retireSupersededMeshcoreOpen('t-stale', 'serial', stalePort, { kind: 'serial-conn' }),
    ).resolves.toBe(true);

    expect(retire).toHaveBeenCalledWith('t-stale', { sharedSession: false });
    expect(getSerialOpenHold('meshcore')).toBe(stalePort);
    expect(tcpDisconnect).not.toHaveBeenCalled();
  });

  it('releases the serial hold when no same-port owner remains', async () => {
    const stalePort = { close: vi.fn() } as unknown as SerialPort;
    publishSerialOpenHold('meshcore', stalePort);
    vi.spyOn(connectionDriver, 'retireOpenTransport').mockResolvedValue({
      liveSibling: false,
      samePortSibling: false,
    });
    const tcpDisconnect = vi.fn().mockResolvedValue(undefined);
    window.electronAPI.meshcore.tcp.disconnect = tcpDisconnect;

    await expect(
      retireSupersededMeshcoreOpen('t-stale', 'serial', stalePort, { kind: 'serial-conn' }),
    ).resolves.toBe(false);

    expect(getSerialOpenHold('meshcore')).toBeNull();
    expect(tcpDisconnect).not.toHaveBeenCalled();
  });
});
