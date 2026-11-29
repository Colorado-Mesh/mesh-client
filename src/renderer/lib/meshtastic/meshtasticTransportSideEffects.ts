import type { MeshDevice } from '@meshtastic/core';

import { errLikeToLogString } from '../errLikeToLogString';
import { MS_PER_SECOND } from '../timeConstants';
import type { ConnectionType } from '../types';
import { attachMeshtasticTransportLossWatch } from './meshtasticTransportLossDetection';

/** Liveness heartbeat cadence for persistent links (serial/BLE/TCP). */
const MESHTASTIC_HEARTBEAT_INTERVAL_MS = 60 * MS_PER_SECOND;

/**
 * Healthy heartbeats are never ACKed; they settle when the SDK's 60s queue wait fires.
 * Allow scheduling / TCP-write slack so idle `Packet does not exist` rejects stay quiet.
 */
const HEARTBEAT_SETTLE_SLACK_MS = 20 * MS_PER_SECOND;

export interface MeshtasticHeartbeatFailureDiagnostics {
  consecutive: number;
  elapsedMs: number;
  depthBefore: number | null;
  depthAfter: number | null;
  tornDown: boolean;
}

/**
 * True when a heartbeat reject is worth a debug line (and a later recover line).
 *
 * Idle TCP keep-alives reject at ~60s with a stable 0↔1 queue and `consecutive === 1`.
 * That is the SDK queue timeout, not a transport fault — logging it drowned overnight
 * support logs. Elevate for teardown, a second consecutive miss, settle time far from
 * 60s, or a queue that grew beyond the heartbeat item itself.
 *
 * When the queue holds at most one item after the reject, an idle keep-alive can wait out one
 * extra interval behind the previous un-ACKed heartbeat (~120s), so the upper bound doubles.
 */
export function isElevatedMeshtasticHeartbeatFailure(
  d: MeshtasticHeartbeatFailureDiagnostics,
): boolean {
  if (d.tornDown || d.consecutive >= 2) {
    return true;
  }
  const settleMin = MESHTASTIC_HEARTBEAT_INTERVAL_MS - HEARTBEAT_SETTLE_SLACK_MS;
  const idleQueue = d.depthAfter !== null && d.depthAfter <= 1;
  const settleMax =
    (idleQueue ? 2 : 1) * MESHTASTIC_HEARTBEAT_INTERVAL_MS + HEARTBEAT_SETTLE_SLACK_MS;
  if (d.elapsedMs < settleMin || d.elapsedMs > settleMax) {
    return true;
  }
  // 0→1 is the heartbeat item appearing in an empty queue, not a backlog.
  return (
    d.depthBefore !== null &&
    d.depthAfter !== null &&
    d.depthAfter > d.depthBefore &&
    d.depthAfter > 1
  );
}

/**
 * Current SDK queue depth, or `null` when the device does not expose one.
 *
 * `MeshDevice.queue` is declared non-optional, but partially-mocked devices in tests omit it, and
 * this only feeds a diagnostic log line — losing one datum beats throwing from the heartbeat path.
 */
function readMeshtasticQueueDepth(device: MeshDevice): number | null {
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Partially-mocked MeshDevice in tests omits queue.
  const items = device.queue?.getState?.();
  return Array.isArray(items) ? items.length : null;
}

function formatQueueDepth(depth: number | null): string {
  return depth === null ? '?' : String(depth);
}

/**
 * Transport-level side effects not yet modeled as `DomainEvent`s (Noble disconnect,
 * serialized toDevice for serial/BLE, heartbeat). Pushed onto the hook unsubscribe
 * list by `useMeshtasticRuntime` wire subscriptions.
 */
export function pushMeshtasticTransportSideEffectUnsubs(
  device: MeshDevice,
  type: ConnectionType,
  push: (unsub: () => void) => void,
  onTransportLost: () => void,
): void {
  // Noble BLE disconnect is handled at runtime mount (useMeshtasticRuntime) with storage rehydrate.

  // Set once the heartbeat below starts; the loss watch stops it on link loss.
  let stopHeartbeat: (() => void) | null = null;
  // The runtime ignores loss from a device it no longer owns (e.g. a serial auto-connect that
  // timed out while its teardown is still pending) and may never unsubscribe it. A lost link
  // cannot carry heartbeats, so stop this device's timer here before handing the loss on;
  // otherwise it writes to the closed stream every interval for as long as the app runs.
  const onLinkLost = () => {
    stopHeartbeat?.();
    onTransportLost();
  };

  if (type === 'serial' || type === 'ble' || type === 'http' || type === 'tcp') {
    push(attachMeshtasticTransportLossWatch(device, type, onLinkLost));
  }

  if (type === 'serial' || type === 'ble' || type === 'tcp') {
    // Drive the liveness heartbeat ourselves instead of device.setHeartbeatInterval(): the SDK
    // fires `this.heartbeat()` from a bare setInterval and discards the promise, so a rejected
    // heartbeat send (e.g. a queue "Packet does not exist" teardown race) surfaces as an
    // unhandled rejection every interval. Awaiting + catching here keeps it out of the global
    // rejection path while preserving the keep-alive.
    //
    // A rejection here is deliberately *not* escalated to `onTransportLost()`, because
    // "Packet does not exist" does not by itself mean the link is gone. `sendRaw` awaits
    // `processQueue` and only then calls `queue.wait(id)`, so it rejects whenever the queued item
    // left the queue during that await. Two very different conditions do that: a write that
    // outlives the SDK's 60s queue timeout *and then completes or errors*, and `queue.clear()`
    // running during a normal `disconnect()`. A write that stalls permanently produces no
    // rejection at all — it never settles. `elapsed` separates them: at or above 60s means the
    // slow-write path, well under means teardown. `queueDepth` shows whether a backlog
    // (processQueue sleeps 200ms per unsent item) accounts for the delay on its own.
    //
    // Note also that heartbeats are never acknowledged by the device, so even a healthy heartbeat
    // only settles when that same 60s timeout fires. `elapsed` near 60s is normal, not a warning —
    // only elevated rejects (`isElevatedMeshtasticHeartbeatFailure`) are logged.
    let consecutiveFailures = 0;
    let loggedElevatedFailure = false;
    let tornDown = false;
    let heartbeatSeq = 0;
    let lastElevatedSeq = 0;
    const heartbeatTimer = setInterval(() => {
      const startedAt = Date.now();
      const depthBefore = readMeshtasticQueueDepth(device);
      const seq = ++heartbeatSeq;
      void device.heartbeat().then(
        () => {
          // A newer elevated reject wins over this settlement; teardown must not
          // emit a recover line from a handler that outlived unsubscribe.
          if (tornDown || seq < lastElevatedSeq) {
            return;
          }
          if (loggedElevatedFailure) {
            console.debug(
              `[meshtasticTransportSideEffects] ${type}: heartbeat recovered after ` +
                `${String(consecutiveFailures)} consecutive failures`,
            );
          }
          consecutiveFailures = 0;
          loggedElevatedFailure = false;
        },
        (e: unknown) => {
          consecutiveFailures += 1;
          const elapsedMs = Date.now() - startedAt;
          const depthAfter = readMeshtasticQueueDepth(device);
          if (
            !isElevatedMeshtasticHeartbeatFailure({
              consecutive: consecutiveFailures,
              elapsedMs,
              depthBefore,
              depthAfter,
              tornDown,
            })
          ) {
            return;
          }
          lastElevatedSeq = seq;
          loggedElevatedFailure = true;
          console.debug(
            `[meshtasticTransportSideEffects] ${type}: heartbeat send failed ` +
              errLikeToLogString(e) +
              ` (elapsed=${String(elapsedMs)}ms` +
              ` queueDepth=${formatQueueDepth(depthBefore)}->${formatQueueDepth(depthAfter)}` +
              ` consecutive=${String(consecutiveFailures)}` +
              `${tornDown ? ' teardown' : ''})`,
          );
        },
      );
    }, MESHTASTIC_HEARTBEAT_INTERVAL_MS);
    stopHeartbeat = () => {
      clearInterval(heartbeatTimer);
    };
    push(() => {
      tornDown = true;
      clearInterval(heartbeatTimer);
    });
  }
}
