/**
 * In-memory ack for Device-rail ZapOff attention.
 *
 * Visiting Device/Connection acknowledges the current attention episode so the
 * rail marker clears while Connection panel still shows underlying loss.
 * Ack clears when raw attention returns to false (re-arm for the next episode).
 */

let acknowledged = false;

/** Whether ZapOff should show given live attention. */
export function deviceAttentionVisible(rawNeedsAttention: boolean): boolean {
  if (!rawNeedsAttention) {
    acknowledged = false;
    return false;
  }
  return !acknowledged;
}

/** Call when the user arrives on Device / Connection. */
export function acknowledgeDeviceAttention(): void {
  acknowledged = true;
}

/** Test helper — reset module state between cases. */
export function resetDeviceAttentionAckForTests(): void {
  acknowledged = false;
}

/** Test helper — current ack latch. */
export function isDeviceAttentionAcknowledgedForTests(): boolean {
  return acknowledged;
}
