/**
 * Warn (once) when a radio connect target is outside this computer's current prefixes.
 * Pure classification lives in `src/shared/localSubnetMatch.ts`; this module owns OS
 * enumeration, throttle, IPC emit, and logging.
 */

import type { BrowserWindow } from 'electron';
import os from 'os';

import { SUBNET_MISMATCH_CHANNEL } from '../shared/connectionPreflight';
import {
  evaluateLocalSubnetMatch,
  ipv4NetmaskToPrefixLength,
  isVirtualOrVpnInterfaceName,
  type LocalAddressFamily,
  type LocalInterfaceAddress,
  parseCidrPrefixLength,
  stripIpv6ZoneId,
  subnetMismatchLatchKey,
  type SubnetMismatchResult,
} from '../shared/localSubnetMatch';
import { logCaughtDebug } from './caughtDebugLog';
import { sanitizeLogMessage } from './sanitize-log-message';

export { SUBNET_MISMATCH_CHANNEL };

export interface SubnetMismatchIpcPayload {
  protocol: string;
  target: string;
  family: LocalAddressFamily;
  localAddresses: string[];
}

/** Latch: one toast per protocol + target + local-address set until connect succeeds or the set changes. */
const warnedLatch = new Map<string, string>();

function isIpv4Family(family: string | number): boolean {
  return family === 'IPv4' || family === 4;
}

function isIpv6Family(family: string | number): boolean {
  return family === 'IPv6' || family === 6;
}

/** Read non-internal IPv4/IPv6 addresses with prefix lengths from the OS. */
export function listLocalInterfaceAddresses(
  networkInterfaces: typeof os.networkInterfaces = os.networkInterfaces,
): LocalInterfaceAddress[] {
  const ifaces = networkInterfaces();
  const out: LocalInterfaceAddress[] = [];
  for (const name of Object.keys(ifaces)) {
    const addrs = ifaces[name];
    if (!addrs) continue;
    for (const addr of addrs) {
      if (addr.internal) continue;
      const address = stripIpv6ZoneId(addr.address);
      if (isIpv4Family(addr.family)) {
        const fromCidr = parseCidrPrefixLength(addr.cidr);
        const fromMask = ipv4NetmaskToPrefixLength(addr.netmask);
        const prefixLength = fromCidr ?? fromMask;
        if (prefixLength === null) continue;
        out.push({ name, address, family: 'ipv4', prefixLength });
        continue;
      }
      if (isIpv6Family(addr.family)) {
        const prefixLength = parseCidrPrefixLength(addr.cidr);
        if (prefixLength === null) continue;
        out.push({ name, address, family: 'ipv6', prefixLength });
      }
    }
  }
  return out;
}

export function evaluateSubnetMismatchForHost(
  host: string,
  localAddresses: readonly LocalInterfaceAddress[] = listLocalInterfaceAddresses(),
): SubnetMismatchResult | null {
  const result = evaluateLocalSubnetMatch(host, localAddresses);
  return result.mismatched ? result : null;
}

/**
 * If the host is on another subnet, log once and emit IPC (throttled).
 * Never blocks the dial — call before `socket.connect`.
 */
export function maybeWarnSubnetMismatch(opts: {
  protocol: string;
  host: string;
  getMainWindow: () => BrowserWindow | null;
  listLocal?: () => LocalInterfaceAddress[];
}): SubnetMismatchResult | null {
  try {
    const local = (opts.listLocal ?? listLocalInterfaceAddresses)();
    const mismatch = evaluateSubnetMismatchForHost(opts.host, local);
    if (!mismatch) return null;

    const latch = subnetMismatchLatchKey(opts.protocol, mismatch);
    const prev = warnedLatch.get(opts.protocol);
    if (prev === latch) return mismatch;
    warnedLatch.set(opts.protocol, latch);

    const localSummary =
      mismatch.localAddresses.length > 0
        ? mismatch.localAddresses.join(',')
        : local
            .filter((a) => a.family === mismatch.family && !isVirtualOrVpnInterfaceName(a.name))
            .map((a) => a.address)
            .join(',') || 'none';

    console.warn(
      'mcL1637 [IPC]',
      SUBNET_MISMATCH_CHANNEL,
      'protocol=' + opts.protocol,
      'target=' + sanitizeLogMessage(mismatch.target),
      'local=' + sanitizeLogMessage(localSummary),
    );

    const win = opts.getMainWindow();
    if (win && !win.isDestroyed?.() && !win.webContents.isDestroyed?.()) {
      const payload: SubnetMismatchIpcPayload = {
        protocol: opts.protocol,
        target: mismatch.target,
        family: mismatch.family,
        localAddresses: mismatch.localAddresses,
      };
      win.webContents.send(SUBNET_MISMATCH_CHANNEL, payload);
    }

    return mismatch;
  } catch (err: unknown) {
    logCaughtDebug('[main/localSubnetWarn] maybeWarnSubnetMismatch', err);
    return null;
  }
}

/** Clear the throttle after a successful connect so a later roam warns again. */
export function clearSubnetMismatchLatch(protocol: string): void {
  warnedLatch.delete(protocol);
}

/** Test helper — reset throttle between cases. */
export function resetSubnetMismatchLatchForTests(): void {
  warnedLatch.clear();
}
