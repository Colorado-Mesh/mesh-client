/**
 * In-memory per-protocol ack for Device-rail / tray ZapOff attention.
 *
 * Visiting Device acknowledges the **active** protocol’s attention episode so
 * the rail marker clears while Connection panel still shows underlying loss.
 * Ack clears when that protocol’s raw attention returns to false (re-arm).
 */

import type { MeshProtocol } from './types';
import { REGISTERED_MESH_PROTOCOLS } from './types';

const acknowledgedByProtocol: Record<MeshProtocol, boolean> = {
  meshtastic: false,
  meshcore: false,
  reticulum: false,
  meshcom: false,
};

/** Whether ZapOff should show for one protocol given live attention. */
export function deviceAttentionVisible(
  protocol: MeshProtocol,
  rawNeedsAttention: boolean,
): boolean {
  if (!rawNeedsAttention) {
    acknowledgedByProtocol[protocol] = false;
    return false;
  }
  return !acknowledgedByProtocol[protocol];
}

/** Map of visible (unacked) attention per protocol from raw attention map. */
export function visibleDeviceAttentionByProtocol(
  rawByProtocol: Readonly<Record<MeshProtocol, boolean>>,
): Record<MeshProtocol, boolean> {
  const out = emptyAttentionRecord();
  for (const protocol of REGISTERED_MESH_PROTOCOLS) {
    out[protocol] = deviceAttentionVisible(protocol, rawByProtocol[protocol]);
  }
  return out;
}

/** True when any protocol still shows unacked ZapOff (tray aggregate). */
export function anyDeviceAttentionVisible(
  visibleByProtocol: Readonly<Record<MeshProtocol, boolean>>,
): boolean {
  return REGISTERED_MESH_PROTOCOLS.some((p) => visibleByProtocol[p]);
}

/** Call when the user arrives on Device for the given protocol. */
export function acknowledgeDeviceAttention(protocol: MeshProtocol): void {
  acknowledgedByProtocol[protocol] = true;
}

export function emptyAttentionRecord(): Record<MeshProtocol, boolean> {
  return {
    meshtastic: false,
    meshcore: false,
    reticulum: false,
    meshcom: false,
  };
}

/** Test helper — reset module state between cases. */
export function resetDeviceAttentionAckForTests(): void {
  for (const protocol of REGISTERED_MESH_PROTOCOLS) {
    acknowledgedByProtocol[protocol] = false;
  }
}

/** Test helper — current ack latch for one protocol. */
export function isDeviceAttentionAcknowledgedForTests(protocol: MeshProtocol): boolean {
  return acknowledgedByProtocol[protocol];
}
