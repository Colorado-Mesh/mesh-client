import { connectionDriver } from '../drivers/ConnectionDriver';
import { errLikeToLogString } from '../errLikeToLogString';
import {
  isMeshcoreWebSocketConnection,
  retireMeshcoreConnectionInbound,
} from '../protocols/meshcore/MeshCoreTransport';
import { releasePublishedSerialOpenHoldIfMatch } from '../serialPortClaim';
import type { TransportType } from '../types';
import { getSerialPortFromMeshcoreConnection } from './meshcoreSerialTransportLoss';

/** TCP and WebSocket links have the same type, but main keeps a session for each. */
function mainSessionOf(type: TransportType, conn: unknown): string {
  return isMeshcoreWebSocketConnection(conn) ? 'ws' : type;
}

/**
 * Release the link a replaced connect or auto-reconnect opened, and nothing else.
 *
 * All MeshCore radios of a profile share one driver identity, so disconnecting the identity would
 * also close the connect that replaced this one. Main keeps one GATT session, one TCP socket and
 * one WebSocket for MeshCore. When a newer link of the same kind is open, main has already swapped
 * this session for that one, so there is nothing left to close: the old connection only stops
 * listening. Otherwise this link is still open and has to be closed.
 *
 * The driver opens and closes one link at a time and closes this one in that queue. Closing the
 * socket from here as well could hit the newer link, which may open right after.
 */
export async function releaseMeshcoreOpen(opened: {
  transportId: string;
  conn: unknown;
}): Promise<void> {
  const { transportId, conn } = opened;
  const { liveSibling, samePortSibling } = await connectionDriver.retireOpenTransport(transportId, {
    sessionOf: mainSessionOf,
    serialPortOf: getSerialPortFromMeshcoreConnection,
  });
  if (liveSibling) retireMeshcoreConnectionInbound(conn);
  const port = getSerialPortFromMeshcoreConnection(conn);
  if (port && !samePortSibling) {
    await releasePublishedSerialOpenHoldIfMatch('meshcore', port).catch((e: unknown) => {
      console.debug('[meshcoreSupersededOpen] serial hold release ' + errLikeToLogString(e));
    });
  }
}
