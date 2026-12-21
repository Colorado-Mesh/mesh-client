import { useEffect, useRef, useState } from 'react';

import { reconnectBleWithScan } from '@/renderer/lib/bleReconnectHelper';
import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import {
  clearLastConnection,
  clearStoredBleSelection,
  isMeshcomMeshtasticOnlyTcpLastConnection,
  loadLastBleDeviceId,
  loadLastConnection,
  notifyBleSelectionCleared,
  resolveMeshcomKissReconnectAddress,
  saveLastConnection,
} from '@/renderer/lib/lastConnectionStorage';
import {
  awaitNobleBlePrimaryAutoConnectSettled,
  awaitNobleBleProtocolSettle,
  dualNobleBleBothRadiosConfigured,
  getNobleBleDualRadioPrimaryProtocol,
  isNobleBleDualRadioSecondary,
  isRendererGattBlePlatform,
  meshcoreTargetsSharedMeshtasticBlePeripheral,
  notifyNobleBlePrimaryAutoConnectSettled,
} from '@/renderer/lib/meshcoreDualNobleBleInit';
import {
  abortProtocolRfAutoConnectSession,
  armProtocolSerialAutoConnectOpenGuard,
  beginProtocolSerialRfAutoConnectAttempt,
  clearProtocolSerialAutoConnectOpenGuard,
  endProtocolSerialRfAutoConnectAttempt,
  isProtocolRfAutoConnectCancelled,
  markProtocolSerialAutoConnectOpenGuardRejected,
  PROTOCOL_RF_AUTO_CONNECT_TIMEOUT_MS,
  resetProtocolRfAutoConnectCancel,
} from '@/renderer/lib/protocolRfAutoConnectGate';
import { awaitReticulumBleCoexistenceClear } from '@/renderer/lib/reticulum/reticulumStartupAutostartGate';
import type { RfConnectAutomaticFn } from '@/renderer/lib/rfConnectionTypes';
import { tryGetMeshcomSession } from '@/renderer/lib/sessions/meshcomSession';
import { tryGetMeshcoreSession } from '@/renderer/lib/sessions/meshcoreSession';
import { tryGetMeshtasticSession } from '@/renderer/lib/sessions/meshtasticSession';
import { POWER_RESUME_MESHCORE_MESHTASTIC_SETTLE_MS } from '@/renderer/lib/timeConstants';
import type { DeviceState, MeshProtocol } from '@/renderer/lib/types';

import { shouldClearMeshcoreBleSelectionForError } from '../lib/bleConnectErrors';

export interface UseProtocolRfAutoConnectOptions {
  protocol: MeshProtocol;
  state: DeviceState;
  connectAutomatic: RfConnectAutomaticFn;
  enabled?: boolean;
}

const SESSION_READY_POLL_MS = 50;
const SESSION_READY_MAX_WAIT_MS = 8_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** Protocol session is registered in a parent useEffect — wait before RF connect. */
async function waitForProtocolSession(
  protocol: 'meshtastic' | 'meshcore' | 'meshcom',
): Promise<boolean> {
  const deadline = Date.now() + SESSION_READY_MAX_WAIT_MS;
  while (Date.now() < deadline) {
    if (protocol === 'meshtastic' && tryGetMeshtasticSession()) {
      return true;
    }
    if (protocol === 'meshcore' && tryGetMeshcoreSession()) {
      return true;
    }
    if (protocol === 'meshcom' && tryGetMeshcomSession()) {
      return true;
    }
    await sleep(SESSION_READY_POLL_MS);
  }
  return false;
}

function notifyPrimaryAutoConnectSettledIfNeeded(protocol: MeshProtocol): void {
  if (dualNobleBleBothRadiosConfigured() && getNobleBleDualRadioPrimaryProtocol() === protocol) {
    notifyNobleBlePrimaryAutoConnectSettled();
  }
}

/** True before the first effect when a remembered connection will auto-connect on this launch. */
function hasPendingStartupAutoConnect(
  protocol: MeshProtocol,
  state: DeviceState,
  enabled: boolean,
): boolean {
  if (protocol === 'reticulum' || !enabled || state.status !== 'disconnected') return false;
  return loadLastConnection(protocol) != null;
}

/** Attach primary-settle side effects without nesting promise handlers inside the BLE callback. */
function watchPrimaryAutoConnectAttempt(protocol: MeshProtocol, attempt: Promise<unknown>): void {
  attempt
    .finally(() => {
      notifyPrimaryAutoConnectSettledIfNeeded(protocol);
    })
    .catch((e: unknown) => {
      console.debug('[renderer/hooks/useProtocolRfAutoConnect] catch:', e);
    });
}

/**
 * Starts a remembered serial, Noble BLE, or TCP/HTTP RF connection once per mounted protocol.
 *
 * Failure point: a remembered serial device may be unavailable, BLE may never finish
 * connecting, or a TCP/HTTP host may be unreachable. Fallback: serial retries its remembered
 * Noble BLE peripheral; TCP/HTTP has no transport fallback. The 30-second timeout cancels
 * the attempt and tears down mid-flight RF so status cannot stay Connecting. Failures are
 * logged because no panel-local UI is mounted.
 */
export function useProtocolRfAutoConnect({
  protocol,
  state,
  connectAutomatic,
  enabled = true,
}: UseProtocolRfAutoConnectOptions): boolean {
  const firedRef = useRef(false);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelStartupAttemptRef = useRef<(() => void) | null>(null);
  const connectAutomaticRef = useRef(connectAutomatic);
  /**
   * True from the first render until the startup auto-connect attempt settles (or the
   * connection status leaves `disconnected`, where the status itself defers UI).
   */
  const [autoConnectPending, setAutoConnectPending] = useState(() =>
    hasPendingStartupAutoConnect(protocol, state, enabled),
  );

  useEffect(() => {
    connectAutomaticRef.current = connectAutomatic;
  }, [connectAutomatic]);

  useEffect(() => {
    if (protocol === 'reticulum' || firedRef.current) return;
    if (!enabled) {
      // A disabled primary must not leave the dual-radio secondary waiting on its settle.
      notifyPrimaryAutoConnectSettledIfNeeded(protocol);
      return;
    }
    if (state.status !== 'disconnected') {
      firedRef.current = true;
      notifyPrimaryAutoConnectSettledIfNeeded(protocol);
      return;
    }

    const lastConnection = loadLastConnection(protocol);
    if (!lastConnection) {
      firedRef.current = true;
      notifyPrimaryAutoConnectSettledIfNeeded(protocol);
      return;
    }
    firedRef.current = true;
    // Fresh startup attempt — manual Connect may cancel later via cancelProtocolRfAutoConnect.
    resetProtocolRfAutoConnectCancel(protocol);

    const lastBleId = lastConnection.bleDeviceId ?? loadLastBleDeviceId(protocol);
    let cancelled = false;
    /** True once this effect instance is cleaned up; late settlement must not clear a newer latch. */
    let effectDisposed = false;
    /** True while the remembered-serial open has not settled. */
    let serialOpenPending = false;
    /** 30s abort of a still-hung serial open; the rejection may still fall back to BLE. */
    let serialHungAborted = false;
    /** Settles when that hung-open teardown finishes, so BLE does not start over it. */
    let serialAbortSettled: Promise<void> = Promise.resolve();
    /** Armed for this serial open. Rejection stays on this id until the open settles. */
    let serialOpenGuard: number | undefined;
    let serialAutoConnectEpoch: number | null = null;

    const clearSerialOpenGuard = () => {
      if (serialOpenGuard === undefined) return;
      clearProtocolSerialAutoConnectOpenGuard(serialOpenGuard);
      serialOpenGuard = undefined;
    };

    const isCancelled = () => cancelled || isProtocolRfAutoConnectCancelled(protocol);

    const clearAutoConnectTimeout = () => {
      if (timeoutRef.current) {
        clearTimeout(timeoutRef.current);
        timeoutRef.current = null;
      }
    };
    const cancelStartupAttempt = () => {
      if (cancelled) return;
      cancelled = true;
      clearSerialOpenGuard();
      if (serialAutoConnectEpoch != null) {
        endProtocolSerialRfAutoConnectAttempt(protocol, serialAutoConnectEpoch);
        serialAutoConnectEpoch = null;
      }
      serialOpenPending = false;
      clearAutoConnectTimeout();
      setAutoConnectPending(false);
      if (cancelStartupAttemptRef.current === cancelStartupAttempt) {
        cancelStartupAttemptRef.current = null;
      }
      notifyPrimaryAutoConnectSettledIfNeeded(protocol);
    };
    cancelStartupAttemptRef.current = cancelStartupAttempt;
    const settleStartupAttempt = () => {
      if (cancelStartupAttemptRef.current === cancelStartupAttempt) {
        cancelStartupAttemptRef.current = null;
      }
      // Scope the cancel latch to this startup attempt so a later automatic serial reconnect
      // still gets its single open retry. A disposed effect instance must not clear a newer
      // attempt's manual-cancel latch.
      if (!effectDisposed) resetProtocolRfAutoConnectCancel(protocol);
      notifyPrimaryAutoConnectSettledIfNeeded(protocol);
    };
    const startAutoConnectTimeout = () => {
      clearAutoConnectTimeout();
      timeoutRef.current = setTimeout(() => {
        console.warn(
          `mcL0762 [useProtocolRfAutoConnect] ${protocol} auto-connect timed out after 30s`,
        );
        // Manual Cancel/Connect only flips the gate — do not tear down that newer session.
        if (isProtocolRfAutoConnectCancelled(protocol)) {
          // Keep this attempt dead for any still-pending serial/BLE continuation even after
          // settle clears the global latch below.
          cancelled = true;
          setAutoConnectPending(false);
          clearAutoConnectTimeout();
          settleStartupAttempt();
          return;
        }
        if (serialOpenPending) {
          serialOpenPending = false;
          serialHungAborted = true;
          if (serialOpenGuard !== undefined) {
            markProtocolSerialAutoConnectOpenGuardRejected(serialOpenGuard);
          }
          serialAbortSettled = abortProtocolRfAutoConnectSession(protocol, {
            cancelGate: false,
          }).finally(() => {
            clearAutoConnectTimeout();
            if (!lastBleId) {
              // No BLE fallback will run; settle pending even if the serial open never rejects.
              setAutoConnectPending(false);
              settleStartupAttempt();
            }
          });
          return;
        }
        cancelled = true;
        setAutoConnectPending(false);
        void abortProtocolRfAutoConnectSession(protocol).finally(() => {
          clearAutoConnectTimeout();
          settleStartupAttempt();
        });
      }, PROTOCOL_RF_AUTO_CONNECT_TIMEOUT_MS);
    };
    const onAutoConnectCancelled = () => {
      cancelled = true;
      setAutoConnectPending(false);
      clearAutoConnectTimeout();
      settleStartupAttempt();
    };
    const onAutoConnectFailed = (
      error: unknown,
      transport: 'serial' | 'ble' | 'tcp' | 'http' = 'ble',
    ) => {
      if (
        protocol === 'meshcore' &&
        transport === 'ble' &&
        shouldClearMeshcoreBleSelectionForError(error)
      ) {
        clearStoredBleSelection('meshcore');
        notifyBleSelectionCleared('meshcore', {
          bleDeviceId: lastBleId ?? undefined,
        });
      }
      setAutoConnectPending(false);
      clearAutoConnectTimeout();
      console.warn(
        `mcL0763 [useProtocolRfAutoConnect] ${protocol} ${transport} auto-connect failed: ${errLikeToLogString(error)}`,
      );
      settleStartupAttempt();
    };
    const isAutoConnectAbortError = (error: unknown): boolean =>
      error instanceof DOMException && error.name === 'AbortError';

    const runBleAutoConnect = async (bleId: string): Promise<boolean> => {
      if (protocol === 'meshcore' && meshcoreTargetsSharedMeshtasticBlePeripheral(bleId)) {
        console.debug(
          `[useProtocolRfAutoConnect] meshcore BLE auto-connect skipped — same peripheral as Meshtastic (${bleId})`,
        );
        onAutoConnectCancelled();
        return false;
      }

      if (isRendererGattBlePlatform()) {
        await awaitReticulumBleCoexistenceClear();
      }
      if (isCancelled()) {
        console.debug(
          `[useProtocolRfAutoConnect] ${protocol} BLE auto-connect cancelled after coexistence wait`,
        );
        onAutoConnectCancelled();
        return false;
      }

      if (isNobleBleDualRadioSecondary(protocol)) {
        await awaitNobleBlePrimaryAutoConnectSettled(POWER_RESUME_MESHCORE_MESHTASTIC_SETTLE_MS);
        if (isCancelled()) {
          console.debug(
            `[useProtocolRfAutoConnect] ${protocol} BLE auto-connect cancelled after primary settle`,
          );
          onAutoConnectCancelled();
          return false;
        }
        const primary = getNobleBleDualRadioPrimaryProtocol();
        if (primary === 'meshtastic' || primary === 'meshcore') {
          // RfLinkReady unblocks too early — secondary GATT during primary configure drops both.
          await awaitNobleBleProtocolSettle(primary, POWER_RESUME_MESHCORE_MESHTASTIC_SETTLE_MS);
        }
        if (isCancelled()) {
          console.debug(
            `[useProtocolRfAutoConnect] ${protocol} BLE auto-connect cancelled after protocol settle`,
          );
          onAutoConnectCancelled();
          return false;
        }
      }

      if (isCancelled()) {
        console.debug(
          `[useProtocolRfAutoConnect] ${protocol} BLE auto-connect cancelled before connect`,
        );
        onAutoConnectCancelled();
        return false;
      }

      const matchIds = [bleId, lastConnection.bleMac].filter(
        (id): id is string => typeof id === 'string' && id.trim().length > 0,
      );
      await reconnectBleWithScan(
        protocol,
        bleId,
        (resolvedId) => {
          if (isCancelled()) {
            return Promise.reject(new DOMException('RF auto-connect cancelled', 'AbortError'));
          }
          const attempt = connectAutomaticRef.current(
            'ble',
            undefined,
            undefined,
            resolvedId ?? bleId,
          );
          if (
            dualNobleBleBothRadiosConfigured() &&
            getNobleBleDualRadioPrimaryProtocol() === protocol
          ) {
            watchPrimaryAutoConnectAttempt(protocol, attempt);
          }
          return attempt;
        },
        { matchIds },
      );
      if (isCancelled()) {
        console.debug(
          `[useProtocolRfAutoConnect] ${protocol} BLE auto-connect cancelled after connect`,
        );
        onAutoConnectCancelled();
        return false;
      }
      clearAutoConnectTimeout();
      return true;
    };

    const onSerialAutoConnectFailed = (error: unknown) => {
      clearSerialOpenGuard();
      serialOpenPending = false;
      // Drop the 30s timer and the serial epoch before BLE so a still-armed
      // timer cannot abort the fallback scan.
      clearAutoConnectTimeout();
      if (serialAutoConnectEpoch != null) {
        endProtocolSerialRfAutoConnectAttempt(protocol, serialAutoConnectEpoch);
        serialAutoConnectEpoch = null;
      }
      const hungAbort = serialHungAborted;
      serialHungAborted = false;
      if (!hungAbort && (isCancelled() || isAutoConnectAbortError(error))) {
        onAutoConnectCancelled();
        return;
      }
      if (lastBleId) {
        const startBleFallback = () => {
          console.warn(
            `mcL0764 [useProtocolRfAutoConnect] serial auto-connect failed for ${protocol}; falling back to BLE GATT scan: ${errLikeToLogString(error)}`,
          );
          runBleAutoConnect(lastBleId)
            .then((finished) => {
              // Promote to BLE only after reconnectBleWithScan finishes. Cancel and
              // shared-peripheral skips resolve without connecting and must keep serial.
              if (!finished) return;
              saveLastConnection(protocol, {
                type: 'ble',
                bleDeviceId: lastBleId,
                bleDeviceName: lastConnection.bleDeviceName,
              });
              setAutoConnectPending(false);
              clearAutoConnectTimeout();
              settleStartupAttempt();
            })
            .catch((bleError: unknown) => {
              if (isCancelled() || isAutoConnectAbortError(bleError)) {
                onAutoConnectCancelled();
                return;
              }
              onAutoConnectFailed(bleError);
            });
        };
        if (hungAbort) {
          void serialAbortSettled.then(startBleFallback);
          return;
        }
        startBleFallback();
        return;
      }
      onAutoConnectFailed(error, 'serial');
    };

    const onTcpAutoConnectFailed = (error: unknown) => {
      if (isCancelled() || isAutoConnectAbortError(error)) {
        onAutoConnectCancelled();
        return;
      }
      const transport = lastConnection.type === 'http' ? 'http' : 'tcp';
      onAutoConnectFailed(error, transport);
    };

    const runStartupAutoConnect = async (): Promise<void> => {
      if (protocol !== 'meshtastic' && protocol !== 'meshcore' && protocol !== 'meshcom') {
        onAutoConnectCancelled();
        return;
      }
      // Also covers a protocol enabled after mount, when the initializer started false.
      setAutoConnectPending(true);
      const ready = await waitForProtocolSession(protocol);
      if (isCancelled()) {
        onAutoConnectCancelled();
        return;
      }
      if (!ready) {
        console.warn(
          `mcL0765 [useProtocolRfAutoConnect] ${protocol} auto-connect skipped — runtime session never registered`,
        );
        onAutoConnectCancelled();
        return;
      }

      if (isCancelled()) {
        onAutoConnectCancelled();
        return;
      }

      if (lastConnection.type === 'serial') {
        serialAutoConnectEpoch = beginProtocolSerialRfAutoConnectAttempt(protocol);
        serialOpenGuard = armProtocolSerialAutoConnectOpenGuard(protocol);
        serialOpenPending = true;
        startAutoConnectTimeout();
        connectAutomaticRef
          .current('serial', undefined, lastConnection.serialPortId)
          .then(() => {
            clearSerialOpenGuard();
            serialOpenPending = false;
            if (serialAutoConnectEpoch != null) {
              endProtocolSerialRfAutoConnectAttempt(protocol, serialAutoConnectEpoch);
              serialAutoConnectEpoch = null;
            }
            if (isCancelled()) {
              // Timeout already aborted when it owned the attempt; a gate cancel means a newer
              // manual session owns RF — do not finalizeDriverDisconnect that session.
              onAutoConnectCancelled();
              return;
            }
            // The open finished after the 30s abort. Treat it as a serial failure so
            // the remembered BLE radio can still be tried once teardown has settled.
            if (serialHungAborted) {
              onSerialAutoConnectFailed(new Error('Serial auto-connect aborted after open'));
              return;
            }
            setAutoConnectPending(false);
            clearAutoConnectTimeout();
            settleStartupAttempt();
          })
          .catch(onSerialAutoConnectFailed);
        return;
      }

      if (lastConnection.type === 'ble' && lastBleId) {
        runBleAutoConnect(lastBleId)
          .then((finished) => {
            if (!finished) return;
            setAutoConnectPending(false);
            clearAutoConnectTimeout();
            settleStartupAttempt();
          })
          .catch((error: unknown) => {
            if (isCancelled() || isAutoConnectAbortError(error)) {
              onAutoConnectCancelled();
              return;
            }
            onAutoConnectFailed(error);
          });
        return;
      }

      if (
        lastConnection.type === 'http' ||
        lastConnection.type === 'tcp' ||
        lastConnection.type === 'udp'
      ) {
        // MeshCom KISS is stored as `http`. Drop Meshtastic-only tcp bleed; mistyped
        // tcp records with a usable KISS address reconnect as http.
        if (protocol === 'meshcom' && lastConnection.type === 'tcp') {
          if (isMeshcomMeshtasticOnlyTcpLastConnection(lastConnection)) {
            console.warn(
              'mcL0766 [useProtocolRfAutoConnect] meshcom auto-connect skipped — ignoring Meshtastic-only tcp lastConnection',
            );
            clearLastConnection('meshcom');
            onAutoConnectCancelled();
            return;
          }
          const kissAddr = resolveMeshcomKissReconnectAddress(lastConnection);
          if (kissAddr) {
            startAutoConnectTimeout();
            connectAutomaticRef
              .current('http', kissAddr)
              .then(() => {
                if (isCancelled()) {
                  onAutoConnectCancelled();
                  return;
                }
                setAutoConnectPending(false);
                clearAutoConnectTimeout();
                settleStartupAttempt();
              })
              .catch(onTcpAutoConnectFailed);
            return;
          }
          onAutoConnectCancelled();
          return;
        }
        const addr = lastConnection.httpAddress?.trim();
        if (addr) {
          startAutoConnectTimeout();
          connectAutomaticRef
            .current(lastConnection.type, addr)
            .then(() => {
              if (isCancelled()) {
                onAutoConnectCancelled();
                return;
              }
              setAutoConnectPending(false);
              clearAutoConnectTimeout();
              settleStartupAttempt();
            })
            .catch(onTcpAutoConnectFailed);
          return;
        }
      }

      onAutoConnectCancelled();
    };

    runStartupAutoConnect().catch((error: unknown) => {
      if (isCancelled() || isAutoConnectAbortError(error)) {
        onAutoConnectCancelled();
        return;
      }
      onAutoConnectFailed(error);
    });

    return () => {
      cancelled = true;
      effectDisposed = true;
      if (cancelStartupAttemptRef.current === cancelStartupAttempt) {
        cancelStartupAttemptRef.current = null;
      }
    };
    // Intentionally omit state.status: connectAutomatic → prepareRfConnect flips status to
    // connecting and must not re-run cleanup (that would set cancelled and skip serial→BLE
    // fallback). Cancel only on unmount / enabled|protocol change, or via
    // cancelProtocolRfAutoConnect.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- see comment above
  }, [enabled, protocol]);

  useEffect(
    () => () => {
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
    },
    [],
  );

  useEffect(() => {
    if (state.status !== 'configured') return;
    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
    if (isProtocolRfAutoConnectCancelled(protocol)) {
      // Manual Connect/Cancel owns the live session; settle any stale startup attempt (and its
      // pending state) without tearing that session down.
      cancelStartupAttemptRef.current?.();
    } else {
      // The configured connection defers the prompt; clear startup pending once this effect
      // returns so a configured session never leaves it set after a later disconnect.
      queueMicrotask(() => {
        setAutoConnectPending(false);
      });
    }
    resetProtocolRfAutoConnectCancel(protocol);
  }, [state.status, protocol]);

  return enabled && state.status === 'disconnected' && autoConnectPending;
}
