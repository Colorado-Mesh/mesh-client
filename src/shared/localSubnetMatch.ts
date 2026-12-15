/**
 * Compare a literal connect host to this computer's interface prefixes.
 * Used to warn when a radio IP is on another subnet (e.g. Wi-Fi roam).
 */

import {
  isLinkLocalIpv6,
  isLoopbackHost,
  isPrivateNetworkHost,
  isUniqueLocalIpv6,
  isValidIpv4Literal,
  stripConnectHostBrackets,
} from './connectHost';

export type LocalAddressFamily = 'ipv4' | 'ipv6';

export interface LocalInterfaceAddress {
  /** Interface name (`en0`, `eth0`, `utun3`, …). */
  name: string;
  /** Unbracketed address without zone id. */
  address: string;
  family: LocalAddressFamily;
  /** Prefix length in bits (0–32 for IPv4, 0–128 for IPv6). */
  prefixLength: number;
}

export interface SubnetMismatchResult {
  mismatched: true;
  /** Normalized target address shown in copy. */
  target: string;
  family: LocalAddressFamily;
  /**
   * Physical (non-virtual) local addresses of the same family for the toast.
   * May be empty when only VPN/virtual interfaces are up.
   */
  localAddresses: string[];
}

export type SubnetMatchResult = { mismatched: false } | SubnetMismatchResult;

/** Virtual / VPN interface names — same set as TAK LAN identity (`src/main/tak/lan-ip.ts`). */
const VIRTUAL_INTERFACE_PREFIXES = [
  'br-',
  'veth',
  'virbr',
  'vboxnet',
  'vmnet',
  'utun',
  'tun',
  'tap',
  'wg',
  'tailscale',
  'zt',
] as const;

export function isVirtualOrVpnInterfaceName(name: string): boolean {
  const normalized = name.toLowerCase();
  if (normalized === 'docker0') return true;
  return VIRTUAL_INTERFACE_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

/** Strip `%zone` (link-local scope id) from an IPv6 literal. */
export function stripIpv6ZoneId(host: string): string {
  const bare = stripConnectHostBrackets(host.trim());
  const pct = bare.indexOf('%');
  return pct >= 0 ? bare.slice(0, pct) : bare;
}

type Ipv4Octets = [number, number, number, number];
type Ipv6Hextets = [number, number, number, number, number, number, number, number];

function asIpv4Octets(octets: readonly number[]): Ipv4Octets | null {
  if (octets.length !== 4) return null;
  return octets as unknown as Ipv4Octets;
}

function asIpv6Hextets(hextets: readonly number[]): Ipv6Hextets | null {
  if (hextets.length !== 8) return null;
  return hextets as unknown as Ipv6Hextets;
}

function parseIpv4Octets(host: string): Ipv4Octets | null {
  const parts = host.split('.');
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    octets.push(n);
  }
  return asIpv4Octets(octets);
}

/** Expand an IPv6 literal into eight 16-bit hextets, or null when invalid. */
function parseIpv6Hextets(host: string): Ipv6Hextets | null {
  const normalized = stripIpv6ZoneId(host).toLowerCase();
  if (!normalized.includes(':')) return null;

  // IPv4-mapped (::ffff:a.b.c.d) — expand to hextets with the IPv4 in the last 32 bits.
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(normalized);
  if (mapped?.[1]) {
    const octets = parseIpv4Octets(mapped[1]);
    if (!octets) return null;
    return [0, 0, 0, 0, 0, 0xffff, (octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]];
  }

  let head: string[];
  let tail: string[];
  if (normalized.includes('::')) {
    const parts = normalized.split('::');
    if (parts.length !== 2) return null;
    head = parts[0] ? parts[0].split(':') : [];
    tail = parts[1] ? parts[1].split(':') : [];
    // Embedded IPv4 in the last segment (e.g. ::ffff:192.168.1.1 already handled; rare forms).
    if (tail.at(-1)?.includes('.')) return null;
    const missing = 8 - head.length - tail.length;
    if (missing < 0) return null;
    const zeroFill = Array.from({ length: missing }, (): string => '0');
    return hextetsFromParts([...head, ...zeroFill, ...tail]);
  }

  const split = normalized.split(':');
  if (split.length !== 8) return null;
  return hextetsFromParts(split);
}

function hextetsFromParts(parts: string[]): Ipv6Hextets | null {
  const hextets: number[] = [];
  for (const part of parts) {
    if (part === '' || !/^[0-9a-f]{1,4}$/i.test(part)) return null;
    hextets.push(Number.parseInt(part, 16));
  }
  return asIpv6Hextets(hextets);
}

/** IPv4-mapped IPv6 → the embedded IPv4 string, or null. */
function ipv4MappedToIpv4(host: string): string | null {
  const bare = stripIpv6ZoneId(host).toLowerCase();
  const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(bare);
  if (m?.[1] && isValidIpv4Literal(m[1])) return m[1];
  const hextets = parseIpv6Hextets(bare);
  if (!hextets) return null;
  // ::ffff:0:0/96 with hextet form ::ffff:c0a8:1ac
  if (
    hextets[0] === 0 &&
    hextets[1] === 0 &&
    hextets[2] === 0 &&
    hextets[3] === 0 &&
    hextets[4] === 0 &&
    hextets[5] === 0xffff
  ) {
    const hi = hextets[6];
    const lo = hextets[7];
    return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
  }
  return null;
}

function ipv4ToUint32(octets: Ipv4Octets): number {
  return (
    (((octets[0] << 24) >>> 0) |
      ((octets[1] << 16) >>> 0) |
      ((octets[2] << 8) >>> 0) |
      (octets[3] >>> 0)) >>>
    0
  );
}

/** Bit count of an IPv4 dotted netmask, or null when invalid. */
export function ipv4NetmaskToPrefixLength(netmask: string): number | null {
  const octets = parseIpv4Octets(netmask);
  if (!octets) return null;
  let bits = 0;
  let seenZero = false;
  for (const octet of octets) {
    for (let i = 7; i >= 0; i--) {
      const on = ((octet >> i) & 1) === 1;
      if (on) {
        if (seenZero) return null;
        bits++;
      } else {
        seenZero = true;
      }
    }
  }
  return bits;
}

/** Parse `address/prefix` from Node `cidr`, or null. */
export function parseCidrPrefixLength(cidr: string | null | undefined): number | null {
  if (!cidr) return null;
  const slash = cidr.lastIndexOf('/');
  if (slash < 0) return null;
  const n = Number.parseInt(cidr.slice(slash + 1), 10);
  if (!Number.isInteger(n) || n < 0) return null;
  return n;
}

function prefixContainsIpv4(local: LocalInterfaceAddress, targetOctets: Ipv4Octets): boolean {
  if (local.family !== 'ipv4') return false;
  const localOctets = parseIpv4Octets(local.address);
  if (!localOctets) return false;
  const prefix = Math.min(32, Math.max(0, local.prefixLength));
  if (prefix === 0) return true;
  const mask = prefix === 32 ? 0xffffffff : (~0 >>> 0) << (32 - prefix);
  return (ipv4ToUint32(localOctets) & mask) === (ipv4ToUint32(targetOctets) & mask);
}

function prefixContainsIpv6(local: LocalInterfaceAddress, targetHextets: Ipv6Hextets): boolean {
  if (local.family !== 'ipv6') return false;
  const localHextets = parseIpv6Hextets(local.address);
  if (!localHextets) return false;
  const prefix = Math.min(128, Math.max(0, local.prefixLength));
  let remaining = prefix;
  for (let i = 0; i < 8; i++) {
    if (remaining <= 0) return true;
    const bits = Math.min(16, remaining);
    const shift = 16 - bits;
    const mask = bits === 16 ? 0xffff : (0xffff << shift) & 0xffff;
    // Indexed tuple access is `number` for ESLint and `number | undefined` under strict tsc.
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion -- noUncheckedIndexedAccess
    if ((localHextets[i]! & mask) !== (targetHextets[i]! & mask)) return false;
    remaining -= bits;
  }
  return true;
}

/** Global unicast IPv6 (2000::/3), excluding ULA / link-local / loopback / multicast. */
export function isGlobalUnicastIpv6(host: string): boolean {
  if (isUniqueLocalIpv6(host) || isLinkLocalIpv6(host) || isLoopbackHost(host)) return false;
  const hextets = parseIpv6Hextets(host);
  if (!hextets) return false;
  const first = hextets[0];
  // Multicast ff00::/8
  if ((first & 0xff00) === 0xff00) return false;
  // Global unicast 2000::/3
  return (first & 0xe000) === 0x2000;
}

type TargetKind =
  | { family: 'ipv4'; address: string; octets: Ipv4Octets }
  | { family: 'ipv6'; address: string; hextets: Ipv6Hextets };

function classifyTarget(host: string): TargetKind | null {
  const bare = stripIpv6ZoneId(host);
  if (!bare) return null;

  const mapped = ipv4MappedToIpv4(bare);
  if (mapped) {
    const octets = parseIpv4Octets(mapped);
    if (!octets) return null;
    return { family: 'ipv4', address: mapped, octets };
  }

  if (isValidIpv4Literal(bare)) {
    const octets = parseIpv4Octets(bare);
    if (!octets) return null;
    return { family: 'ipv4', address: bare, octets };
  }

  const hextets = parseIpv6Hextets(bare);
  if (!hextets) return null;
  return { family: 'ipv6', address: bare.toLowerCase(), hextets };
}

function isInScopeTarget(kind: TargetKind): boolean {
  if (kind.family === 'ipv4') {
    return isPrivateNetworkHost(kind.address);
  }
  if (isLinkLocalIpv6(kind.address) || isLoopbackHost(kind.address)) return false;
  return isUniqueLocalIpv6(kind.address) || isGlobalUnicastIpv6(kind.address);
}

/** True when `host` is a private/ULA/global literal we can compare to local prefixes (not a hostname). */
export function isSubnetLiteralCheckable(host: string): boolean {
  const kind = classifyTarget(host);
  return kind !== null && isInScopeTarget(kind);
}

/**
 * Returns a mismatch when `host` is an in-scope literal IP that falls outside every
 * same-family local interface prefix. Hostnames and out-of-scope addresses never warn.
 */
export function evaluateLocalSubnetMatch(
  host: string,
  localAddresses: readonly LocalInterfaceAddress[],
): SubnetMatchResult {
  const kind = classifyTarget(host);
  if (!kind || !isInScopeTarget(kind)) return { mismatched: false };

  // Point-to-point / single-host prefixes only contain the interface itself; comparing
  // against them would warn on every reconnect. Ignore them unless a wider prefix exists.
  // Keep the mismatch when no same-family interface exists at all.
  const familyInterfaces = localAddresses.filter((a) => a.family === kind.family);
  const sameFamily = familyInterfaces.filter((a) =>
    kind.family === 'ipv4' ? a.prefixLength < 31 : a.prefixLength < 127,
  );
  if (familyInterfaces.length > 0 && sameFamily.length === 0) return { mismatched: false };
  for (const local of sameFamily) {
    if (kind.family === 'ipv4') {
      if (prefixContainsIpv4(local, kind.octets)) return { mismatched: false };
    } else if (prefixContainsIpv6(local, kind.hextets)) {
      return { mismatched: false };
    }
  }

  // No same-family prefix matched.
  const physical = sameFamily
    .filter((a) => !isVirtualOrVpnInterfaceName(a.name) && !isLinkLocalIpv6(a.address))
    .map((a) => a.address);

  return {
    mismatched: true,
    target: kind.address,
    family: kind.family,
    localAddresses: [...new Set(physical)],
  };
}

/** Stable latch key: protocol + target + sorted local addresses of that family. */
export function subnetMismatchLatchKey(protocol: string, result: SubnetMismatchResult): string {
  return `${protocol}|${result.family}|${result.target}|${result.localAddresses.slice().sort().join(',')}`;
}
