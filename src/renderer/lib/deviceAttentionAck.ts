/**
 * In-memory per-protocol ack for Device-rail / tray ZapOff attention.
 *
 * Visiting Device acknowledges the **active** protocol’s attention episode so
 * the rail marker clears while Connection panel still shows underlying loss.
 * Ack clears when that protocol’s raw attention transitions to false (re-arm),
 * via {@link syncDeviceAttentionRawTransitions} — not during visibility reads.
 */

import type { MeshProtocol } from './types';
import { REGISTERED_MESH_PROTOCOLS } from './types';

const acknowledgedByProtocol: Record<MeshProtocol, boolean> = {
  meshtastic: false,
  meshcore: false,
  reticulum: false,
  meshcom: false,
};

/** Last observed raw attention (for false-transition ack clear). */
const lastRawByProtocol: Record<MeshProtocol, boolean> = {
  meshtastic: false,
  meshcore: false,
  reticulum: false,
  meshcom: false,
};

let ackVersion = 0;
const ackListeners = new Set<() => void>();

function bumpAckVersion(): void {
  ackVersion += 1;
  for (const listener of ackListeners) listener();
}

/** Subscribe for React `useSyncExternalStore` when ack latches change. */
export function subscribeDeviceAttentionAck(onStoreChange: () => void): () => void {
  ackListeners.add(onStoreChange);
  return () => {
    ackListeners.delete(onStoreChange);
  };
}

export function getDeviceAttentionAckVersion(): number {
  return ackVersion;
}

/**
 * Clear per-protocol ack when raw attention transitions to false so a later
 * true episode re-arms even if no render observed the false value.
 */
export function syncDeviceAttentionRawTransitions(
  rawByProtocol: Readonly<Record<MeshProtocol, boolean>>,
): void {
  let cleared = false;
  for (const protocol of REGISTERED_MESH_PROTOCOLS) {
    const raw = rawByProtocol[protocol];
    // Healthy / no episode must not retain an ack that would hide the next loss.
    if (!raw && acknowledgedByProtocol[protocol]) {
      acknowledgedByProtocol[protocol] = false;
      cleared = true;
    }
    lastRawByProtocol[protocol] = raw;
  }
  if (cleared) bumpAckVersion();
}

/** Whether ZapOff should show for one protocol given live attention. */
export function deviceAttentionVisible(
  protocol: MeshProtocol,
  rawNeedsAttention: boolean,
): boolean {
  if (!rawNeedsAttention) return false;
  return !acknowledgedByProtocol[protocol];
}

/** Map of visible (unacked) attention per protocol from raw attention map. */
export function visibleDeviceAttentionByProtocol(
  rawByProtocol: Readonly<Record<MeshProtocol, boolean>>,
): Record<MeshProtocol, boolean> {
  syncDeviceAttentionRawTransitions(rawByProtocol);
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
  // No live attention episode — do not create an ack that hides the next loss.
  if (!lastRawByProtocol[protocol]) return;
  if (acknowledgedByProtocol[protocol]) return;
  acknowledgedByProtocol[protocol] = true;
  bumpAckVersion();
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
    lastRawByProtocol[protocol] = false;
  }
  ackVersion = 0;
  ackListeners.clear();
}

/** Test helper — current ack latch for one protocol. */
export function isDeviceAttentionAcknowledgedForTests(protocol: MeshProtocol): boolean {
  return acknowledgedByProtocol[protocol];
}
