import { connectionDriver } from '../drivers/ConnectionDriver';
import { errLikeToLogString } from '../errLikeToLogString';
import type { MeshComDeviceHandle } from '../protocols/MeshComProtocol';
import { releasePublishedSerialOpenHoldIfMatch } from '../serialPortClaim';
import type { TransportType } from '../types';

export function openedMeshcomSerialPort(handle: unknown): SerialPort | null {
  return (handle as MeshComDeviceHandle | null)?.connection.getSerialPort?.() ?? null;
}

/** Main's one MeshCom TCP socket carries both KISS (`http`, `tcp`) and NET Console. */
function mainSessionOf(type: TransportType): string {
  return type === 'http' || type === 'netconsole' ? 'tcp' : type;
}

/**
 * Release the link of an abandoned or replaced connect or auto-reconnect, and nothing else.
 *
 * Main keeps one TCP, one UDP and one BLE session for MeshCom. When a newer link of the same kind
 * is open, main has already swapped this session for that one, so there is nothing left to close.
 * Otherwise this link is still open and has to be closed.
 *
 * A serial port that no newer link uses is also given up for other protocols. Otherwise their next
 * connect on it would ask MeshCom to let go, and end the newer link.
 */
export async function releaseMeshcomOpen(transportId: string): Promise<void> {
  const port = openedMeshcomSerialPort(connectionDriver.getSlot(transportId)?.handle);
  try {
    const { samePortSibling } = await connectionDriver.retireOpenTransport(transportId, {
      sessionOf: mainSessionOf,
      serialPortOf: openedMeshcomSerialPort,
    });
    if (!samePortSibling) await releasePublishedSerialOpenHoldIfMatch('meshcom', port);
  } catch (e: unknown) {
    console.debug('[meshcomSupersededOpen] release ' + errLikeToLogString(e));
  }
}
