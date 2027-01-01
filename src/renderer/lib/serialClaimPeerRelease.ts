/**
 * Which LoRa protocols a cross-protocol serial claim is releasing right now.
 *
 * A claim runs inside another protocol's ConnectionDriver.connect (createDevice holds the
 * driver lifecycle lock) and asks the protocol that holds the USB port to let go. That
 * protocol's teardown ends in ConnectionDriver.disconnect, which takes the same lock, so it
 * would wait forever for the connect that is waiting on it. While a release runs, the driver
 * tears that protocol's slots down without waiting for the lock (see ConnectionDriver).
 *
 * Kept free of imports from serialPortClaim and ConnectionDriver so both can use it without an
 * import cycle (ConnectionDriver -> protocols -> transports -> serialPortClaim).
 */
const activeReleases = new Map<string, number>();

/** Run `release` (a holder's releaseHold) while marking `protocol` as being released. */
export async function runSerialClaimPeerRelease<T>(
  protocol: string,
  release: () => Promise<T>,
): Promise<T> {
  activeReleases.set(protocol, (activeReleases.get(protocol) ?? 0) + 1);
  try {
    return await release();
  } finally {
    const remaining = (activeReleases.get(protocol) ?? 1) - 1;
    if (remaining > 0) activeReleases.set(protocol, remaining);
    else activeReleases.delete(protocol);
  }
}

let closeReplacedLinks: (port: SerialPort) => Promise<void> = () => Promise.resolve();

/** The driver's way to close replaced links at once. See {@link closeReplacedLinksOn}. */
export function registerReplacedLinkCloser(closer: (port: SerialPort) => Promise<void>): void {
  closeReplacedLinks = closer;
}

/**
 * Close the replaced links that are still on `port`, so that a serial claim can open it.
 *
 * Their close waits in the driver for the lifecycle lock, which the claiming connect holds.
 */
export function closeReplacedLinksOn(port: SerialPort): Promise<void> {
  return closeReplacedLinks(port);
}

/** True while a serial claim is releasing `protocol`'s hold. */
export function isSerialClaimPeerReleaseActive(protocol: string): boolean {
  return activeReleases.has(protocol);
}
