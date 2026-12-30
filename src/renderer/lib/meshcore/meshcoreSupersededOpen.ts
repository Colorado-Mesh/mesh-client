import { connectionDriver } from '../drivers/ConnectionDriver';
import { errLikeToLogString } from '../errLikeToLogString';
import {
  isMeshcoreWebSocketAddress,
  retireMeshcoreConnectionInbound,
} from '../protocols/meshcore/MeshCoreTransport';
import { releasePublishedSerialOpenHoldIfMatch } from '../serialPortClaim';
import { getSerialPortFromMeshcoreConnection } from './meshcoreSerialTransportLoss';

/**
 * Retire a MeshCore open that lost the setup-generation race.
 *
 * MeshCore opens converge on one identity, and BLE/TCP share a single main-process session
 * (`disconnectGatt('meshcore')` / `meshcore.tcp.disconnect()`). The live-slot check and the
 * stale-slot teardown run in one ConnectionDriver lifecycle section; when a sibling owns the
 * session the stale slot is only unregistered (no `destroyDevice`, no shared socket close).
 *
 * Serial is exclusive: a stale serial open is only kept open while a sibling uses the same
 * port, and its published hold is released only when no same-port owner remains.
 *
 * When a sibling keeps the session open, the stale connection's preload listeners are
 * released without calling `close()`, so it stops decoding frames without dropping the winner.
 *
 * @returns true when a live sibling was preserved.
 */
export async function retireSupersededMeshcoreOpen(
  transportId: string,
  type: 'ble' | 'serial' | 'tcp',
  stalePort: SerialPort | null = null,
  staleConn: unknown = null,
): Promise<boolean> {
  const { liveSibling, samePortSibling } = await connectionDriver.retireOpenTransport(transportId, {
    sharedSession: type !== 'serial',
    serialPortOf: getSerialPortFromMeshcoreConnection,
  });
  if (liveSibling) {
    retireMeshcoreConnectionInbound(staleConn);
  }
  if (type === 'serial' && stalePort && !samePortSibling) {
    await releasePublishedSerialOpenHoldIfMatch('meshcore', stalePort).catch((e: unknown) => {
      console.debug('[meshcoreSupersededOpen] serial hold release ' + errLikeToLogString(e));
    });
  }
  if (!liveSibling && type === 'tcp') {
    await window.electronAPI.meshcore.tcp.disconnect().catch((e: unknown) => {
      console.debug('[meshcoreSupersededOpen] tcp.disconnect ' + errLikeToLogString(e));
    });
    await window.electronAPI.meshcore.ws.disconnect().catch((e: unknown) => {
      console.debug('[meshcoreSupersededOpen] ws.disconnect ' + errLikeToLogString(e));
    });
  }
  return liveSibling;
}

export interface MeshcoreLinkTarget {
  rfType: 'ble' | 'serial' | 'tcp';
  httpAddress?: string;
}

/** Main keeps one GATT session, one TCP socket and one WebSocket for MeshCore. */
function meshcoreSessionKind(target: MeshcoreLinkTarget): string {
  if (target.rfType !== 'tcp') return target.rfType;
  return isMeshcoreWebSocketAddress(target.httpAddress ?? '') ? 'ws' : 'tcp';
}

/**
 * Release the link an auto-reconnect attempt opened, and nothing else.
 *
 * All MeshCore radios of a profile share one driver identity, so disconnecting the identity would
 * also close the connect that replaced the attempt. `wanted` is what the app is connecting to now:
 * with the same kind of session, main has already swapped the attempt's session for the newer one,
 * so a live newer slot means there is nothing left to close. With another kind the attempt's
 * session is still open and has to be closed.
 */
export async function releaseMeshcoreReconnectOpen(
  opened: { transportId: string; conn: unknown },
  own: MeshcoreLinkTarget,
  wanted: MeshcoreLinkTarget | null,
): Promise<void> {
  const { transportId, conn } = opened;
  if (own.rfType === 'serial') {
    const port = getSerialPortFromMeshcoreConnection(conn);
    await retireSupersededMeshcoreOpen(transportId, 'serial', port, conn);
    return;
  }
  if (!wanted || meshcoreSessionKind(own) !== meshcoreSessionKind(wanted)) {
    await connectionDriver.disconnectTransport(transportId);
    return;
  }
  const { liveSibling } = await connectionDriver.retireOpenTransport(transportId, {
    sharedSession: true,
  });
  if (liveSibling) retireMeshcoreConnectionInbound(conn);
}
