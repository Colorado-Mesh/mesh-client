import { connectionDriver } from '../drivers/ConnectionDriver';
import { errLikeToLogString } from '../errLikeToLogString';
import { retireMeshcoreConnectionInbound } from '../protocols/meshcore/MeshCoreTransport';
import { releasePublishedSerialOpenHoldIfMatch } from '../serialPortClaim';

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
