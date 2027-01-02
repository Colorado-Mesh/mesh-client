import type { Connection } from '@liamcottle/meshcore.js';

import { errLikeToLogString } from '../errLikeToLogString';
import {
  createSerializedWritableStream,
  isMeshtasticTransportLostError,
} from '../meshtastic/meshtasticTransportLossDetection';
import { noteSerialTransportLoss } from '../serialDeliveryHealth';

/** Neutral alias — same heuristics apply to Web Serial write/read failures. */
export const isWebSerialTransportLostError = isMeshtasticTransportLostError;

/** Resolve underlying Web Serial port from a MeshCore WebSerialConnection handle. */
export function getSerialPortFromMeshcoreConnection(conn: unknown): SerialPort | null {
  return (conn as { serialPort?: SerialPort } | null | undefined)?.serialPort ?? null;
}

export type MeshcoreWritableConn = Connection & { writable: WritableStream<Uint8Array> };

/**
 * Detect serial unplug and write failures on MeshCore Web Serial connections.
 * Complements SDK `disconnected` when streams stall without emitting an event.
 */
export function attachMeshcoreSerialTransportLossWatch(
  conn: MeshcoreWritableConn,
  onConnectionLost: () => void,
): () => void {
  const cleanups: (() => void)[] = [];
  let notified = false;
  /** Detach invalidates the watcher so late write/disconnect errors cannot trigger recovery. */
  let active = true;

  const notify = (source: string, err?: unknown) => {
    if (!active || notified) return;
    notified = true;
    console.warn(
      `mcL0905 [meshcoreSerialTransportLoss] serial link lost (${source})` +
        (err ? `: ${errLikeToLogString(err)}` : ''),
    );
    noteSerialTransportLoss({ connectionType: 'serial', protocol: 'meshcore' });
    onConnectionLost();
  };

  const port = getSerialPortFromMeshcoreConnection(conn);
  const portWithDisconnect = port;
  if (portWithDisconnect && typeof portWithDisconnect.addEventListener === 'function') {
    const onDisconnect = () => {
      notify('serial-disconnect');
    };
    portWithDisconnect.addEventListener('disconnect', onDisconnect);
    cleanups.push(() => {
      portWithDisconnect.removeEventListener('disconnect', onDisconnect);
    });
  }

  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Runtime guard protects external or callback-mutated state.
  if (conn.writable) {
    const wrapped = createSerializedWritableStream(conn.writable, (err) => {
      notify('write-failure', err);
    });
    Object.defineProperty(conn, 'writable', {
      configurable: true,
      writable: true,
      value: wrapped,
    });
    // It stays after the cleanup: only this stream can abort a write that hangs when the link closes.
  }

  return () => {
    active = false;
    for (const cleanup of cleanups) cleanup();
  };
}
