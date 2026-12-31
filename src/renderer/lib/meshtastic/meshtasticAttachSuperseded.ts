import type { MeshDevice } from '@meshtastic/core';

import { getSerialPortFromMeshTransport } from '../connection';
import { connectionDriver } from '../drivers/ConnectionDriver';
import { errLikeToLogString } from '../errLikeToLogString';
import { releasePublishedSerialOpenHoldIfMatch } from '../serialPortClaim';
import type { ConnectionType } from '../types';

/** Thrown by `attachRfSession` when a newer connect bumped reconnect generation mid-configure. */
export const MESHTASTIC_ATTACH_SUPERSEDED_MESSAGE = 'Attach superseded during configure';

/**
 * True when a Meshtastic connect/attach was abandoned because a newer session already owns the
 * link. Must not run full `handleRfConnectFailure` teardown — that would kill the live session.
 */
export function isMeshtasticAttachSupersededError(err: unknown): boolean {
  return errLikeToLogString(err).includes(MESHTASTIC_ATTACH_SUPERSEDED_MESSAGE);
}

interface RetireInboundTransport {
  retireInbound: () => void;
}

function hasRetireInbound(transport: unknown): transport is RetireInboundTransport {
  return (
    typeof transport === 'object' &&
    transport != null &&
    typeof (transport as RetireInboundTransport).retireInbound === 'function'
  );
}

/** Map a configure rejection to superseded vs propagate for the current attach generation. */
export function attachConfigureFailureAction(
  currentGeneration: number,
  attemptGeneration: number,
): 'superseded' | 'propagate' {
  return currentGeneration !== attemptGeneration ? 'superseded' : 'propagate';
}

/**
 * Retire local SDK / inbound listeners without session-level disconnect
 * (GATT / TCP / HTTP IPC, or a SerialPort still owned by the live device).
 */
async function softRetireMeshtasticDeviceWithoutSessionDisconnect(
  device: MeshDevice,
): Promise<void> {
  try {
    device.complete();
  } catch (e) {
    console.debug('[meshtasticAttachSuperseded] soft-retire complete ' + errLikeToLogString(e));
  }

  const transport = device.transport;
  if (hasRetireInbound(transport)) {
    try {
      transport.retireInbound();
    } catch (e) {
      console.debug(
        '[meshtasticAttachSuperseded] soft-retire retireInbound ' + errLikeToLogString(e),
      );
    }
    return;
  }

  // Shared serial (or unknown): cancel inbound decode only — never close the live port.
  const fromDevice = transport.fromDevice as ReadableStream | undefined;
  if (fromDevice && typeof fromDevice.cancel === 'function') {
    try {
      await fromDevice.cancel();
    } catch (e) {
      console.debug(
        '[meshtasticAttachSuperseded] soft-retire fromDevice.cancel ' + errLikeToLogString(e),
      );
    }
  }
}

/**
 * Release the link an abandoned connect or auto-reconnect opened, and nothing else.
 *
 * All radios of a mesh profile share one driver identity, so disconnecting the identity would also
 * close the connect that replaced this one. `wanted` is what the app is connecting to now. Main
 * keeps one BLE, one TCP and one HTTP session for Meshtastic: with the same kind of link, it has
 * already swapped this session for the newer one, so a live newer slot means there is nothing left
 * to close. With another kind, or none, this link is still open and has to be closed.
 */
export async function releaseMeshtasticOpen(
  transportId: string,
  wanted: ConnectionType | null,
): Promise<void> {
  const slot = connectionDriver.getSlot(transportId);
  if (!slot) return;
  if (slot.type !== 'serial' && slot.type !== wanted) {
    await connectionDriver.disconnectTransport(transportId);
    return;
  }
  const device = slot.handle as MeshDevice;
  const { liveSibling, samePortSibling } = await connectionDriver.retireOpenTransport(transportId, {
    sharedSession: slot.type !== 'serial',
    serialPortOf: (handle) => getSerialPortFromMeshTransport((handle as MeshDevice).transport),
  });
  if (liveSibling) await softRetireMeshtasticDeviceWithoutSessionDisconnect(device);
  const port = slot.type === 'serial' ? getSerialPortFromMeshTransport(device.transport) : null;
  if (port && !samePortSibling) await releasePublishedSerialOpenHoldIfMatch('meshtastic', port);
}
