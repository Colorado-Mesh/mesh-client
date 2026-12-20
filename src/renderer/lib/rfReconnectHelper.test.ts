// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { reconnectRfFromLastConnection } from './rfReconnectHelper';
import type { MeshProtocol } from './types';

const STORAGE_KEY = (protocol: MeshProtocol) => `mesh-client:lastConnection:${protocol}`;

describe('reconnectRfFromLastConnection', () => {
  const handlers = {
    connectBleAutomatic: vi.fn().mockResolvedValue(undefined),
    connectBleDirect: vi.fn().mockResolvedValue(undefined),
    connectSerialAutomatic: vi.fn().mockResolvedValue(undefined),
    connectHttp: vi.fn().mockResolvedValue(undefined),
    connectTcp: vi.fn().mockResolvedValue(undefined),
    connectUdp: vi.fn().mockResolvedValue(undefined),
    connectNetconsole: vi.fn().mockResolvedValue(undefined),
  };

  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    window.electronAPI.startGattScanning = vi.fn().mockResolvedValue({ ok: true });
    window.electronAPI.stopGattScanning = vi.fn().mockResolvedValue(undefined);
    window.electronAPI.onGattDeviceDiscovered = vi.fn(() => () => {});
  });

  it('reconnects serial using stored port id', async () => {
    localStorage.setItem(
      STORAGE_KEY('meshtastic'),
      JSON.stringify({ type: 'serial', serialPortId: 'port-abc' }),
    );
    await reconnectRfFromLastConnection('meshtastic', 'serial', handlers);
    expect(handlers.connectSerialAutomatic).toHaveBeenCalledWith('port-abc');
  });

  it('reconnects Meshtastic HTTP using stored address', async () => {
    localStorage.setItem(
      STORAGE_KEY('meshtastic'),
      JSON.stringify({ type: 'http', httpAddress: '192.168.1.10' }),
    );
    await reconnectRfFromLastConnection('meshtastic', 'http', handlers);
    expect(handlers.connectHttp).toHaveBeenCalledWith('192.168.1.10');
  });

  it('reconnects MeshCore TCP (http type) using stored address', async () => {
    localStorage.setItem(
      STORAGE_KEY('meshcore'),
      JSON.stringify({ type: 'http', httpAddress: 'meshcore.local:9000' }),
    );
    await reconnectRfFromLastConnection('meshcore', 'http', handlers);
    expect(handlers.connectHttp).toHaveBeenCalledWith('meshcore.local:9000');
  });

  it('reconnects Meshtastic TCP using stored address', async () => {
    localStorage.setItem(
      STORAGE_KEY('meshtastic'),
      JSON.stringify({ type: 'tcp', httpAddress: '192.168.200.4:4403' }),
    );
    await reconnectRfFromLastConnection('meshtastic', 'tcp', handlers);
    expect(handlers.connectTcp).toHaveBeenCalledWith('192.168.200.4:4403');
  });

  it('throws when reconnecting Meshtastic TCP with no stored address', async () => {
    localStorage.setItem(STORAGE_KEY('meshtastic'), JSON.stringify({ type: 'tcp' }));
    await expect(reconnectRfFromLastConnection('meshtastic', 'tcp', handlers)).rejects.toThrow(
      /missing TCP address/,
    );
  });

  it('reconnects MeshCom EXTUDP using stored address', async () => {
    localStorage.setItem(
      STORAGE_KEY('meshcom'),
      JSON.stringify({ type: 'udp', httpAddress: '192.168.1.50' }),
    );
    await reconnectRfFromLastConnection('meshcom', 'udp', handlers);
    expect(handlers.connectUdp).toHaveBeenCalledWith('192.168.1.50');
  });

  it('throws when reconnecting MeshCom UDP with no stored address', async () => {
    localStorage.setItem(STORAGE_KEY('meshcom'), JSON.stringify({ type: 'udp' }));
    await expect(reconnectRfFromLastConnection('meshcom', 'udp', handlers)).rejects.toThrow(
      /missing UDP address/,
    );
  });

  it('reconnects MeshCom NET Console using stored address without routing to UDP', async () => {
    localStorage.setItem(
      STORAGE_KEY('meshcom'),
      JSON.stringify({ type: 'netconsole', httpAddress: '192.168.1.20:2323' }),
    );
    await reconnectRfFromLastConnection('meshcom', 'netconsole', handlers);
    expect(handlers.connectNetconsole).toHaveBeenCalledWith('192.168.1.20:2323');
    expect(handlers.connectUdp).not.toHaveBeenCalled();
  });

  it('throws when reconnecting MeshCom NET Console with no stored address', async () => {
    localStorage.setItem(STORAGE_KEY('meshcom'), JSON.stringify({ type: 'netconsole' }));
    await expect(reconnectRfFromLastConnection('meshcom', 'netconsole', handlers)).rejects.toThrow(
      /missing NET Console address/,
    );
  });

  it('on Linux uses direct native sidecar GATT reconnect', async () => {
    vi.mocked(window.electronAPI.getPlatform).mockReturnValue('linux');
    localStorage.setItem(
      STORAGE_KEY('meshtastic'),
      JSON.stringify({ type: 'ble', bleDeviceId: 'ble-1' }),
    );
    await reconnectRfFromLastConnection('meshtastic', 'ble', handlers);
    expect(handlers.connectBleDirect).toHaveBeenCalledWith('ble-1');
    expect(handlers.connectBleAutomatic).not.toHaveBeenCalled();
  });

  it('reconnects MeshCom BLE using stored peripheral id', async () => {
    vi.mocked(window.electronAPI.getPlatform).mockReturnValue('win32');
    localStorage.setItem(
      STORAGE_KEY('meshcom'),
      JSON.stringify({ type: 'ble', bleDeviceId: '70af09d3a5bd' }),
    );
    await reconnectRfFromLastConnection('meshcom', 'ble', handlers);
    expect(handlers.connectBleAutomatic).toHaveBeenCalled();
    expect(handlers.connectBleDirect).not.toHaveBeenCalled();
  });

  it('throws when MeshCom BLE reconnect has no peripheral id', async () => {
    await expect(reconnectRfFromLastConnection('meshcom', 'ble', handlers)).rejects.toThrow(
      /missing BLE peripheral ID for meshcom/,
    );
  });
});
