/** Test helpers: another protocol's connect that takes a USB port, as in the app. */
import { connectionDriver } from './drivers/ConnectionDriver';
import type { Protocol } from './protocols/Protocol';
import { publishSerialOpenHold, releaseConflictingSerialSessionsUnlocked } from './serialPortClaim';
import type { MeshProtocol } from './types';

/** A USB port. Like a real one, it does not open twice, and does not close while a link reads it. */
export function fakeUsbPort(): SerialPort {
  const port = Object.assign(new EventTarget(), {
    readable: null as ReadableStream<Uint8Array> | null,
    writable: null as WritableStream<Uint8Array> | null,
    getInfo: () => ({}),
    open: () => {
      if (port.readable) {
        return Promise.reject(new DOMException('The port is already open.', 'InvalidStateError'));
      }
      port.readable = new ReadableStream();
      port.writable = new WritableStream();
      return Promise.resolve();
    },
    close: () => {
      if (port.readable?.locked) return Promise.reject(new TypeError('The stream is locked.'));
      port.readable = null;
      port.writable = null;
      return Promise.resolve();
    },
  });
  return port as unknown as SerialPort;
}

/** Closing `port` takes a moment, as it does with a real one. */
export function closeSlowly(port: SerialPort, ms: number): void {
  const close = port.close.bind(port);
  port.close = async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
    await close();
  };
}

export interface FakeUsbLink {
  readonly port: SerialPort;
  disconnect: () => Promise<void>;
}

/** The link of a USB radio. It reads its open port until it is closed. */
export function fakeUsbLink(port: SerialPort): FakeUsbLink {
  const reader = port.readable!.getReader();
  return {
    port,
    disconnect: async () => {
      await reader.cancel();
      reader.releaseLock();
      await port.close();
    },
  };
}

/** `holder` opened a port and never gave it up, although no link uses it anymore. */
export async function leaveUsbPortOpen(holder: MeshProtocol): Promise<SerialPort> {
  const port = fakeUsbPort();
  await port.open({ baudRate: 115200 });
  publishSerialOpenHold(holder, port);
  return port;
}

/**
 * Another protocol's connect has its turn in the driver, which runs one at a time. It takes `port`
 * once the test calls `claim`. That returns whether the port could be opened then.
 */
export function otherProtocolConnects(
  claimant: MeshProtocol,
  port: SerialPort,
): { claim: () => Promise<boolean> } {
  let start!: () => void;
  const started = new Promise<void>((resolve) => {
    start = resolve;
  });
  let report!: (free: boolean) => void;
  const claimed = new Promise<boolean>((resolve) => {
    report = resolve;
  });
  const handle = {};
  const protocol = {
    type: claimant,
    identitySignature: () => null,
    destroyDevice: async () => {
      await started;
      await releaseConflictingSerialSessionsUnlocked(claimant, port);
      report(port.readable === null);
    },
  } as unknown as Protocol;
  connectionDriver.registerExternalTransport(
    `${claimant}-claimant`,
    protocol,
    handle,
    'http',
    { type: 'http', host: '10.0.0.99' },
    () => {},
  );
  void connectionDriver.disconnectTransport(connectionDriver.findTransportIdForHandle(handle)!);
  return {
    claim: () => {
      start();
      return claimed;
    },
  };
}
