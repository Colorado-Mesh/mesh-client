import type { Connection } from '@liamcottle/meshcore.js';

import { connectionDriver } from '../lib/drivers/ConnectionDriver';
import { meshcoreTransportParams } from '../lib/meshIdentityBridge';
import type { IdentityId } from '../lib/types';

export interface OpenMeshCoreTransportResult {
  conn: Connection;
  driverIdentityId: IdentityId;
  transportId: string;
}

/**
 * Opens a MeshCore transport via `ConnectionDriver.connect` (protocol subscribe → PacketRouter).
 * Post-connect handshake (`initConn`) and hook-only listeners remain in `useMeshcoreRuntime`.
 */
export async function openMeshCoreTransport(
  type: 'ble' | 'serial' | 'tcp',
  opts: {
    blePeripheralId?: string;
    host?: string;
    portSignature?: string | null;
    /** See `TransportParams`. */
    reopen?: boolean;
    /** See `TransportParams`. */
    retry?: boolean;
    /** OpenHop user-TX reopen: skip ConnectionDriver discoverSelf so user RPC is first. */
    skipDiscoverSelf?: boolean;
  },
): Promise<OpenMeshCoreTransportResult> {
  const params = meshcoreTransportParams(type, {
    peripheralId: opts.blePeripheralId,
    host: opts.host,
    portSignature: opts.portSignature ?? undefined,
    reopen: opts.reopen,
    retry: opts.retry,
  });
  const { identityId, transportId } = await connectionDriver.connect('meshcore', params, {
    skipDiscoverSelf: opts.skipDiscoverSelf === true,
  });
  // Read this open's slot, not the identity's first slot: a superseded attempt can still be
  // present until its cleanup releases it.
  const conn = connectionDriver.getSlot(transportId)?.handle ?? null;
  if (!conn) {
    await connectionDriver.disconnectTransport(transportId).catch((e: unknown) => {
      console.debug('[openMeshCoreTransport] rollback disconnect ' + String(e));
    });
    throw new Error('[openMeshCoreTransport] ConnectionDriver.connect returned no handle');
  }
  return { conn: conn as Connection, driverIdentityId: identityId, transportId };
}
