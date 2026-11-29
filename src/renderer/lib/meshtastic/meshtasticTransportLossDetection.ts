import type { MeshDevice } from '@meshtastic/core';

import { getSerialPortFromMeshTransport } from '../connection';
import { errLikeToLogString } from '../errLikeToLogString';
import { noteSerialTransportLoss } from '../serialDeliveryHealth';
import type { ConnectionType } from '../types';

const TRANSPORT_LOST_MESSAGE =
  /device has been lost|device was lost|port is not open|stream is closed|closed writable stream|broken pipe|connection.*lost|not connected|gatt server is disconnected/i;

/** True when a serial/BLE transport write or read failed because the link is gone. */
export function isMeshtasticTransportLostError(err: unknown): boolean {
  if (err instanceof DOMException) {
    if (err.name === 'NetworkError' && TRANSPORT_LOST_MESSAGE.test(err.message)) {
      return true;
    }
    if (err.name === 'InvalidStateError' && TRANSPORT_LOST_MESSAGE.test(err.message)) {
      return true;
    }
  }
  if (err instanceof Error) {
    if (TRANSPORT_LOST_MESSAGE.test(err.message)) return true;
  }
  return false;
}

/**
 * Serialize all writes (SDK getWriter, queue traffic, writeToRadioWithoutQueue) onto one inner
 * writer chain so concurrent getWriter() calls do not throw WritableStream is locked.
 */
export function createSerializedWritableStream(
  inner: WritableStream<Uint8Array> | undefined | null,
  onWriteError?: (err: unknown) => void,
): WritableStream<Uint8Array> {
  if (inner == null || typeof inner.getWriter !== 'function') {
    return new WritableStream<Uint8Array>({
      write: () =>
        Promise.reject(new DOMException('Transport stream unavailable', 'InvalidStateError')),
      close: () => Promise.resolve(),
      abort: () => Promise.resolve(),
    });
  }

  let chain: Promise<void> = Promise.resolve();
  // A pending write holds the inner lock, so abort must go through that writer.
  let activeWriter: WritableStreamDefaultWriter<Uint8Array> | null = null;
  let aborted = false;

  const runExclusive = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = chain.then(fn, fn);
    chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };

  const writeInner = async (chunk: Uint8Array): Promise<void> => {
    await runExclusive(async () => {
      if (aborted) {
        throw new DOMException('Transport stream aborted', 'AbortError');
      }
      let writer: WritableStreamDefaultWriter<Uint8Array>;
      try {
        writer = inner.getWriter();
      } catch (err) {
        if (onWriteError && isMeshtasticTransportLostError(err)) {
          onWriteError(err);
        }
        throw err;
      }
      activeWriter = writer;
      try {
        await writer.write(chunk);
      } catch (err) {
        if (onWriteError && isMeshtasticTransportLostError(err)) {
          onWriteError(err);
        }
        throw err;
      } finally {
        activeWriter = null;
        try {
          writer.releaseLock();
        } catch (e: unknown) {
          console.debug('[renderer/lib/meshtastic/meshtasticTransportLossDetection] catch:', e);
        }
      }
    });
  };

  const closeInner = async (): Promise<void> => {
    await runExclusive(async () => {
      try {
        const writer = inner.getWriter();
        try {
          await writer.close();
        } finally {
          try {
            writer.releaseLock();
          } catch (e: unknown) {
            console.debug('[renderer/lib/meshtastic/meshtasticTransportLossDetection] catch:', e);
          }
        }
      } catch (e: unknown) {
        console.debug('[renderer/lib/meshtastic/meshtasticTransportLossDetection] catch:', e);
      }
    });
  };

  const abortInner = (reason?: unknown): Promise<void> => {
    aborted = true;
    try {
      return Promise.resolve(activeWriter ? activeWriter.abort(reason) : inner.abort(reason));
    } catch (err) {
      console.debug('[renderer/lib/meshtastic/meshtasticTransportLossDetection] catch:', err);

      return Promise.reject(err instanceof Error ? err : new Error(String(err)));
    }
  };

  const body = new WritableStream<Uint8Array>({
    write: writeInner,
    close: closeInner,
    abort: abortInner,
  });

  return new Proxy(body, {
    get(target, prop) {
      if (prop === 'getWriter') {
        return () => ({
          get closed(): Promise<void> {
            return Promise.resolve();
          },
          get desiredSize(): null {
            return null;
          },
          releaseLock(): void {
            // Virtual writer: no outer-stream lock; each write is already serialized on inner.
          },
          write(chunk: Uint8Array): Promise<void> {
            return writeInner(chunk);
          },
          close(): Promise<void> {
            return closeInner();
          },
          abort(reason?: unknown): Promise<void> {
            return abortInner(reason);
          },
        });
      }
      // WritableStream methods and getters reject a Proxy receiver ("Illegal invocation"), so the
      // SDK's disconnect-time toDevice.close() must not reach the native method through the proxy.
      if (prop === 'close') return () => closeInner();
      if (prop === 'abort') return (reason?: unknown) => abortInner(reason);
      const value: unknown = Reflect.get(target, prop, target);
      if (typeof value === 'function') {
        return (value as (...args: unknown[]) => unknown).bind(target);
      }
      return value;
    },
  });
}

function createLossAwareWritableStream(
  inner: WritableStream<Uint8Array>,
  onWriteError: (err: unknown) => void,
): WritableStream<Uint8Array> {
  return createSerializedWritableStream(inner, onWriteError);
}

/**
 * Detect serial unplug (`disconnect` event), immediate write failures, and read-pipe
 * failures such as `NetworkError: The device has been lost` after a firmware reboot /
 * wedged CDC. Also serializes concurrent SDK `getWriter()` calls (queue, NODEINFO/
 * GetMetadata retries, heartbeat) on serial, BLE, HTTP, and TCP transports so
 * overlapping writes do not throw `WritableStream is locked` and get silently dropped.
 */
export function attachMeshtasticTransportLossWatch(
  device: MeshDevice,
  type: ConnectionType,
  onConnectionLost: () => void,
): () => void {
  if (type !== 'serial' && type !== 'ble' && type !== 'http' && type !== 'tcp') {
    return () => {};
  }

  const cleanups: (() => void)[] = [];
  let notified = false;
  /** Detach invalidates the watcher so late write/pipe errors cannot trigger recovery. */
  let active = true;

  const notify = (source: string, err?: unknown) => {
    if (!active || notified) return;
    notified = true;
    console.warn(
      `mcL0962 [meshtasticTransportLoss] ${type} link lost (${source})` +
        (err ? `: ${errLikeToLogString(err)}` : ''),
    );
    if (type === 'serial') {
      noteSerialTransportLoss({ connectionType: 'serial', protocol: 'meshtastic' });
    }
    onConnectionLost();
  };

  // Patched @meshtastic/core MeshDevice invokes this from _fromDevicePipe.catch (#895 follow-up)
  // for every non-abort failure. Any such failure leaves the session unable to receive, so
  // reconnect now instead of waiting for the dead-link watchdog (#1142).
  type DeviceWithPipeHook = MeshDevice & {
    onFromDevicePipeError?: (err: unknown) => void;
  };
  const deviceWithHook = device as DeviceWithPipeHook;
  const previousPipeHook = deviceWithHook.onFromDevicePipeError;
  deviceWithHook.onFromDevicePipeError = (err: unknown) => {
    previousPipeHook?.(err);
    notify('read-pipe-failure', err);
  };
  cleanups.push(() => {
    if (previousPipeHook) {
      deviceWithHook.onFromDevicePipeError = previousPipeHook;
    } else {
      delete deviceWithHook.onFromDevicePipeError;
    }
  });

  if (type === 'serial') {
    const port = getSerialPortFromMeshTransport(device.transport);
    if (port && typeof port.addEventListener === 'function') {
      const onDisconnect = () => {
        notify('serial-disconnect');
      };
      port.addEventListener('disconnect', onDisconnect);
      cleanups.push(() => {
        port.removeEventListener('disconnect', onDisconnect);
      });
    }
  }

  if (type === 'tcp') {
    // Main process reports the socket's own 'close'/'error' event within milliseconds of the
    // real network failure (clean FIN or RST alike). Without this, TCP relied solely on the
    // passive stale/dead watchdog noticing silence — up to 3 minutes after a connection that
    // was already gone. Preload rejects writes with "no active socket", but that message does
    // not match TRANSPORT_LOST_MESSAGE below, so onDisconnected is still the fast path for TCP.
    const unsubTcpDisconnected = window.electronAPI.meshtastic.tcp.onDisconnected(() => {
      notify('tcp-socket-closed');
    });
    cleanups.push(unsubTcpDisconnected);
  }

  const transport = device.transport as { toDevice?: WritableStream<Uint8Array> } | undefined;
  if (transport?.toDevice) {
    const transportObj = device.transport as object;
    const originalDesc = Object.getOwnPropertyDescriptor(transportObj, 'toDevice');
    const originalToDevice = transport.toDevice;
    const wrapped = createLossAwareWritableStream(originalToDevice, (err) => {
      notify('write-failure', err);
    });
    Object.defineProperty(transportObj, 'toDevice', {
      configurable: true,
      enumerable: true,
      get() {
        return wrapped;
      },
    });
    cleanups.push(() => {
      // Never delete toDevice — in-flight SDK processQueue/getWriter needs a defined stream.
      try {
        if (originalDesc) {
          Object.defineProperty(transportObj, 'toDevice', originalDesc);
        } else {
          Object.defineProperty(transportObj, 'toDevice', {
            configurable: true,
            enumerable: true,
            writable: true,
            value: originalToDevice,
          });
        }
      } catch (e: unknown) {
        console.debug('[renderer/lib/meshtastic/meshtasticTransportLossDetection] catch:', e);

        Object.defineProperty(transportObj, 'toDevice', {
          configurable: true,
          enumerable: true,
          get() {
            return createSerializedWritableStream(null);
          },
        });
      }
    });
  }

  return () => {
    active = false;
    for (const cleanup of cleanups) cleanup();
  };
}
