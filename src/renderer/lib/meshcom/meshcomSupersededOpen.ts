import { connectionDriver } from '../drivers/ConnectionDriver';
import { errLikeToLogString } from '../errLikeToLogString';
import type { MeshComDeviceHandle } from '../protocols/MeshComProtocol';
import type { MeshcomRfTransportType } from '../sessions/meshcomSession';

export function openedMeshcomSerialPort(handle: unknown): SerialPort | null {
  return (handle as MeshComDeviceHandle | null)?.connection.getSerialPort?.() ?? null;
}

/** Main's one MeshCom TCP socket carries both KISS (`http`, `tcp`) and NET Console. */
function mainSessionOf(type: MeshcomRfTransportType | null): string | null {
  return type === 'http' || type === 'netconsole' ? 'tcp' : type;
}

/**
 * Release the link an abandoned connect or auto-reconnect opened, and nothing else.
 *
 * `wanted` is what the app is connecting to now. Main keeps one TCP, one UDP and one BLE session
 * for MeshCom: with the same kind of link, it has already swapped this session for the newer one,
 * so a live newer slot means there is nothing left to close. With another kind, or none, this link
 * is still open and has to be closed.
 */
export async function releaseMeshcomOpen(
  transportId: string,
  own: MeshcomRfTransportType,
  wanted: MeshcomRfTransportType | null,
): Promise<void> {
  try {
    if (own !== 'serial' && mainSessionOf(own) !== mainSessionOf(wanted)) {
      await connectionDriver.disconnectTransport(transportId);
      return;
    }
    await connectionDriver.retireOpenTransport(transportId, {
      sharedSession: own !== 'serial',
      serialPortOf: openedMeshcomSerialPort,
    });
  } catch (e: unknown) {
    console.debug('[meshcomSupersededOpen] release ' + errLikeToLogString(e));
  }
}
