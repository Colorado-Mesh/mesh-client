// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createElectronAPIMock } from '@/renderer/vitest.electronApiMock';

vi.mock('../protocols/meshcore/MeshCoreTransport', async (importOriginal) => ({
  ...(await importOriginal<typeof MeshCoreTransportModule>()),
  retireMeshcoreConnectionInbound: vi.fn(),
}));

import { connectionDriver } from '../drivers/ConnectionDriver';
import type * as MeshCoreTransportModule from '../protocols/meshcore/MeshCoreTransport';
import { retireMeshcoreConnectionInbound } from '../protocols/meshcore/MeshCoreTransport';
import {
  getSerialOpenHold,
  publishSerialOpenHold,
  releasePublishedSerialOpenHold,
} from '../serialPortClaim';
import {
  releaseMeshcoreReconnectOpen,
  retireSupersededMeshcoreOpen,
} from './meshcoreSupersededOpen';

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

describe('releaseMeshcoreReconnectOpen', () => {
  const opened = { transportId: 't-reconnect', conn: { kind: 'meshcore-conn' } };
  const tcp = { rfType: 'tcp', httpAddress: '10.0.0.7' } as const;
  const ws = { rfType: 'tcp', httpAddress: 'ws://10.0.0.8:8765' } as const;
  const ble = { rfType: 'ble' } as const;
  const serial = { rfType: 'serial' } as const;

  function spyOnDriver(liveSibling: boolean) {
    return {
      retire: vi
        .spyOn(connectionDriver, 'retireOpenTransport')
        .mockResolvedValue({ liveSibling, samePortSibling: false }),
      disconnectTransport: vi
        .spyOn(connectionDriver, 'disconnectTransport')
        .mockResolvedValue(undefined),
      disconnect: vi.spyOn(connectionDriver, 'disconnect').mockResolvedValue(undefined),
    };
  }

  beforeEach(() => {
    vi.restoreAllMocks();
    retireInboundMock.mockClear();
    window.electronAPI = createElectronAPIMock();
  });

  it.each([
    ['tcp', tcp, { rfType: 'tcp', httpAddress: '10.0.0.8' } as const],
    ['WebSocket', ws, { rfType: 'tcp', httpAddress: 'http://10.0.0.9:8765' } as const],
    ['BLE', ble, ble],
  ])('leaves a shared %s session to the newer connect', async (_name, own, wanted) => {
    const driver = spyOnDriver(true);

    await releaseMeshcoreReconnectOpen(opened, own, wanted);

    expect(driver.retire).toHaveBeenCalledWith('t-reconnect', { sharedSession: true });
    expect(retireInboundMock).toHaveBeenCalledWith(opened.conn);
    expect(driver.disconnectTransport).not.toHaveBeenCalled();
    expect(driver.disconnect).not.toHaveBeenCalled();
    expect(window.electronAPI.meshcore.tcp.disconnect).not.toHaveBeenCalled();
    expect(window.electronAPI.meshcore.ws.disconnect).not.toHaveBeenCalled();
  });

  it.each([
    ['BLE before TCP', ble, tcp],
    ['TCP before BLE', tcp, ble],
    ['TCP before WebSocket', tcp, ws],
    ['WebSocket before TCP', ws, tcp],
    ['TCP before serial', tcp, serial],
    ['TCP before a connect that has not named its radio yet', tcp, null],
  ])('closes its own session when the newer one is separate: %s', async (_name, own, wanted) => {
    const driver = spyOnDriver(true);

    await releaseMeshcoreReconnectOpen(opened, own, wanted);

    expect(driver.disconnectTransport).toHaveBeenCalledWith('t-reconnect');
    expect(driver.retire).not.toHaveBeenCalled();
    expect(driver.disconnect).not.toHaveBeenCalled();
  });

  it('releases its own serial port, whatever the newer connect uses', async () => {
    const port = { close: vi.fn() } as unknown as SerialPort;
    publishSerialOpenHold('meshcore', port);
    const driver = spyOnDriver(false);

    await releaseMeshcoreReconnectOpen({ transportId: 't-reconnect', conn: { port } }, serial, tcp);

    expect(driver.retire).toHaveBeenCalledWith('t-reconnect', { sharedSession: false });
    expect(getSerialOpenHold('meshcore')).toBeNull();
    expect(window.electronAPI.meshcore.tcp.disconnect).not.toHaveBeenCalled();
  });
});
