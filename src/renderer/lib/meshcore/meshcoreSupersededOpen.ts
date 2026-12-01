import { connectionDriver } from '../drivers/ConnectionDriver';
import { errLikeToLogString } from '../errLikeToLogString';

/**
 * Retire a MeshCore open that lost the setup-generation race.
 *
 * MeshCore opens converge on one identity, and BLE/TCP share a single main-process session
 * (`disconnectGatt('meshcore')` / `meshcore.tcp.disconnect()`). The live-slot check and the
 * stale-slot teardown run in one ConnectionDriver lifecycle section; when a sibling owns the
 * session the stale slot is only unregistered (no `destroyDevice`, no shared socket close).
 *
 * @returns true when a live sibling was preserved (the caller keeps the port/hold).
 */
export async function retireSupersededMeshcoreOpen(
  transportId: string,
  type: 'ble' | 'serial' | 'tcp',
): Promise<boolean> {
  const { liveSibling } = await connectionDriver.retireOpenTransport(transportId, {
    sharedSession: type !== 'serial',
  });
  if (!liveSibling && type === 'tcp') {
    await window.electronAPI.meshcore.tcp.disconnect().catch((e: unknown) => {
      console.debug('[meshcoreSupersededOpen] tcp.disconnect ' + errLikeToLogString(e));
    });
  }
  return liveSibling;
}
