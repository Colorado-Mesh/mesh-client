import { reconnectBleWithScan } from './bleReconnectHelper';
import { errLikeToLogString } from './errLikeToLogString';
import {
  resolveLastBlePeripheralId,
  resolveLastHttpAddress,
  resolveLastSerialPortId,
} from './lastConnectionStorage';
import type { ConnectionType, MeshProtocol } from './types';

const isLinuxPlatform = (): boolean =>
  typeof window !== 'undefined' && window.electronAPI.getPlatform() === 'linux';

export interface RfReconnectHandlers {
  /** Native sidecar GATT scan and automatic reconnect. */
  connectBleAutomatic: (bleDeviceId: string) => Promise<void>;
  /** Direct native sidecar GATT reconnect on Linux. */
  connectBleDirect: (bleDeviceId: string) => Promise<void>;
  connectSerialAutomatic: (serialPortId: string | null | undefined) => Promise<void>;
  connectHttp: (httpAddress: string) => Promise<void>;
  connectTcp: (httpAddress: string) => Promise<void>;
  /** MeshCom EXTUDP (and other UDP RF links) — same address storage as HTTP/TCP. */
  connectUdp: (httpAddress: string) => Promise<void>;
  /** MeshCom NET Console TCP (:2323) — same address storage as HTTP/TCP. */
  connectNetconsole: (httpAddress: string) => Promise<void>;
}

/**
 * Manual reconnect from ConnectionBanner — restores the last RF transport type.
 * Auto-reconnect on disconnect/wake is handled separately in protocol runtimes.
 */
export async function reconnectRfFromLastConnection(
  protocol: MeshProtocol,
  connectionType: ConnectionType,
  handlers: RfReconnectHandlers,
): Promise<void> {
  const rfType = connectionType;
  if (rfType === 'ble') {
    const bleDeviceId = resolveLastBlePeripheralId(protocol);
    if (!bleDeviceId) {
      throw new Error(`[rfReconnectHelper] missing BLE peripheral ID for ${protocol}`);
    }
    if (isLinuxPlatform()) {
      await handlers.connectBleDirect(bleDeviceId);
      return;
    }
    await reconnectBleWithScan(protocol, bleDeviceId, (resolvedId) =>
      handlers.connectBleAutomatic(resolvedId ?? bleDeviceId),
    );
    return;
  }

  if (rfType === 'serial') {
    await handlers.connectSerialAutomatic(resolveLastSerialPortId(protocol));
    return;
  }

  if (rfType === 'http') {
    const httpAddress = resolveLastHttpAddress(protocol);
    if (!httpAddress) {
      throw new Error(`[rfReconnectHelper] missing HTTP/TCP address for ${protocol}`);
    }
    await handlers.connectHttp(httpAddress);
    return;
  }

  if (rfType === 'tcp') {
    const tcpAddress = resolveLastHttpAddress(protocol);
    if (!tcpAddress) {
      throw new Error(`[rfReconnectHelper] missing TCP address for ${protocol}`);
    }
    await handlers.connectTcp(tcpAddress);
    return;
  }

  if (rfType === 'netconsole') {
    const netconsoleAddress = resolveLastHttpAddress(protocol);
    if (!netconsoleAddress) {
      throw new Error(`[rfReconnectHelper] missing NET Console address for ${protocol}`);
    }
    await handlers.connectNetconsole(netconsoleAddress);
    return;
  }

  // Remaining ConnectionType after ble/serial/http/tcp/netconsole is MeshCom EXTUDP.
  const udpAddress = resolveLastHttpAddress(protocol);
  if (!udpAddress) {
    throw new Error(`[rfReconnectHelper] missing UDP address for ${protocol}`);
  }
  await handlers.connectUdp(udpAddress);
}

export function logRfReconnectFailure(context: string, err: unknown): void {
  console.warn(`mcL1100 ${context} ` + errLikeToLogString(err));
}
