import { connectionDriver } from '../drivers/ConnectionDriver';
import { errLikeToLogString } from '../errLikeToLogString';

/**
 * Retire a MeshCore open that lost the setup-generation race.
 *
 * MeshCore opens converge on one identity, and BLE/TCP share a single main-process session
 * (`disconnectGatt('meshcore')` / `meshcore.tcp.disconnect()`). When a newer RF slot is live,
 * destroy only this slot's registration: an identity-wide disconnect or a second
 * `destroyDevice` would kill the winner and close the shared socket.
 *
 * @returns true when a newer live RF slot was preserved (the caller keeps the port/hold).
 */
export async function retireSupersededMeshcoreOpen(
  transportId: string,
  driverIdentityId: string,
  type: 'ble' | 'serial' | 'tcp',
): Promise<boolean> {
  if (connectionDriver.hasOtherRfSlot(driverIdentityId, transportId)) {
    await connectionDriver.releaseSlot(transportId).catch((e: unknown) => {
      console.debug('[meshcoreSupersededOpen] slot release ' + errLikeToLogString(e));
    });
    return true;
  }
  await connectionDriver.disconnectTransport(transportId).catch((e: unknown) => {
    console.debug('[meshcoreSupersededOpen] disconnect ' + errLikeToLogString(e));
  });
  if (type === 'tcp') {
    await window.electronAPI.meshcore.tcp.disconnect().catch((e: unknown) => {
      console.debug('[meshcoreSupersededOpen] tcp.disconnect ' + errLikeToLogString(e));
    });
  }
  return false;
}
