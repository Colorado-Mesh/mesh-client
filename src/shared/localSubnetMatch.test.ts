// @vitest-environment node
import { describe, expect, it } from 'vitest';

import {
  evaluateLocalSubnetMatch,
  ipv4NetmaskToPrefixLength,
  isGlobalUnicastIpv6,
  isSubnetLiteralCheckable,
  isVirtualOrVpnInterfaceName,
  type LocalInterfaceAddress,
  parseCidrPrefixLength,
  stripIpv6ZoneId,
} from './localSubnetMatch';

function iface(
  partial: Omit<LocalInterfaceAddress, 'prefixLength'> & { prefixLength?: number },
): LocalInterfaceAddress {
  return {
    prefixLength: partial.prefixLength ?? (partial.family === 'ipv4' ? 24 : 64),
    ...partial,
  };
}

describe('isSubnetLiteralCheckable', () => {
  it('accepts private IPv4 literals and rejects hostnames', () => {
    expect(isSubnetLiteralCheckable('192.168.1.172')).toBe(true);
    expect(isSubnetLiteralCheckable('meshcore.local')).toBe(false);
    expect(isSubnetLiteralCheckable('8.8.8.8')).toBe(false);
  });
});

describe('stripIpv6ZoneId', () => {
  it('strips brackets and zone id', () => {
    expect(stripIpv6ZoneId('[fe80::1%en0]')).toBe('fe80::1');
    expect(stripIpv6ZoneId('fe80::1%22')).toBe('fe80::1');
    expect(stripIpv6ZoneId('192.168.1.1')).toBe('192.168.1.1');
  });
});

describe('ipv4NetmaskToPrefixLength / parseCidrPrefixLength', () => {
  it('counts contiguous netmask bits', () => {
    expect(ipv4NetmaskToPrefixLength('255.255.255.0')).toBe(24);
    expect(ipv4NetmaskToPrefixLength('255.255.252.0')).toBe(22);
    expect(ipv4NetmaskToPrefixLength('255.0.0.0')).toBe(8);
    expect(ipv4NetmaskToPrefixLength('255.255.0.255')).toBeNull();
  });

  it('parses cidr suffix', () => {
    expect(parseCidrPrefixLength('192.168.7.92/22')).toBe(22);
    expect(parseCidrPrefixLength('fd94:3d47:91b3:1::1/64')).toBe(64);
    expect(parseCidrPrefixLength(null)).toBeNull();
  });
});

describe('isVirtualOrVpnInterfaceName', () => {
  it('matches docker and tunnel-style names', () => {
    expect(isVirtualOrVpnInterfaceName('docker0')).toBe(true);
    expect(isVirtualOrVpnInterfaceName('utun3')).toBe(true);
    expect(isVirtualOrVpnInterfaceName('tailscale0')).toBe(true);
    expect(isVirtualOrVpnInterfaceName('en0')).toBe(false);
  });
});

describe('isGlobalUnicastIpv6', () => {
  it('accepts 2000::/3 and rejects ULA / link-local', () => {
    expect(isGlobalUnicastIpv6('2001:db8::1')).toBe(true);
    expect(isGlobalUnicastIpv6('fd00::1')).toBe(false);
    expect(isGlobalUnicastIpv6('fe80::1')).toBe(false);
    expect(isGlobalUnicastIpv6('::1')).toBe(false);
  });
});

describe('evaluateLocalSubnetMatch IPv4', () => {
  const neighborWifi: LocalInterfaceAddress[] = [
    iface({ name: 'en0', address: '192.168.7.92', family: 'ipv4', prefixLength: 22 }),
  ];

  it('warns when the radio is outside a /22 roam network', () => {
    const result = evaluateLocalSubnetMatch('192.168.1.172', neighborWifi);
    expect(result).toEqual({
      mismatched: true,
      target: '192.168.1.172',
      family: 'ipv4',
      localAddresses: ['192.168.7.92'],
    });
  });

  it('does not warn for addresses inside the /22', () => {
    expect(evaluateLocalSubnetMatch('192.168.4.28', neighborWifi)).toEqual({ mismatched: false });
    expect(evaluateLocalSubnetMatch('192.168.7.90', neighborWifi)).toEqual({ mismatched: false });
  });

  it('does not warn on a matching /24', () => {
    const home = [
      iface({ name: 'en0', address: '192.168.1.20', family: 'ipv4', prefixLength: 24 }),
    ];
    expect(evaluateLocalSubnetMatch('192.168.1.172', home)).toEqual({ mismatched: false });
  });

  it('skips public IPv4 and hostnames', () => {
    expect(evaluateLocalSubnetMatch('8.8.8.8', neighborWifi)).toEqual({ mismatched: false });
    expect(evaluateLocalSubnetMatch('meshtastic.local', neighborWifi)).toEqual({
      mismatched: false,
    });
    expect(evaluateLocalSubnetMatch('radio.example.com', neighborWifi)).toEqual({
      mismatched: false,
    });
  });

  it('treats IPv4-mapped IPv6 as IPv4', () => {
    const result = evaluateLocalSubnetMatch('::ffff:192.168.1.172', neighborWifi);
    expect(result).toMatchObject({
      mismatched: true,
      target: '192.168.1.172',
      family: 'ipv4',
    });
  });

  it('does not let an IPv6 prefix suppress an IPv4 mismatch', () => {
    const mixed: LocalInterfaceAddress[] = [
      iface({ name: 'en0', address: '192.168.7.92', family: 'ipv4', prefixLength: 22 }),
      iface({
        name: 'en0',
        address: 'fd94:3d47:91b3:1::1',
        family: 'ipv6',
        prefixLength: 64,
      }),
    ];
    expect(evaluateLocalSubnetMatch('192.168.1.172', mixed)).toMatchObject({ mismatched: true });
  });

  it('omits virtual interfaces from the localAddresses list but still warns', () => {
    const onlyVpn: LocalInterfaceAddress[] = [
      iface({ name: 'utun3', address: '10.8.0.2', family: 'ipv4', prefixLength: 24 }),
    ];
    const result = evaluateLocalSubnetMatch('192.168.1.172', onlyVpn);
    expect(result).toEqual({
      mismatched: true,
      target: '192.168.1.172',
      family: 'ipv4',
      localAddresses: [],
    });
  });

  it('accepts a VPN address that is on the radio subnet', () => {
    const vpnOnRadio: LocalInterfaceAddress[] = [
      iface({ name: 'utun3', address: '192.168.1.50', family: 'ipv4', prefixLength: 24 }),
    ];
    expect(evaluateLocalSubnetMatch('192.168.1.172', vpnOnRadio)).toEqual({ mismatched: false });
  });

  it('ignores point-to-point /31 and /32 prefixes when deciding a mismatch', () => {
    for (const prefixLength of [31, 32]) {
      const peerOnly = [iface({ name: 'wg0', address: '10.8.0.2', family: 'ipv4', prefixLength })];
      expect(evaluateLocalSubnetMatch('10.8.0.99', peerOnly)).toEqual({ mismatched: false });
    }
  });

  it('still warns when a wider prefix is present alongside a /32 peer', () => {
    const mixed = [
      iface({ name: 'wg0', address: '10.8.0.2', family: 'ipv4', prefixLength: 32 }),
      iface({ name: 'en0', address: '192.168.1.20', family: 'ipv4', prefixLength: 24 }),
    ];
    expect(evaluateLocalSubnetMatch('10.8.0.99', mixed)).toMatchObject({ mismatched: true });
  });

  it('still warns when no interface of the target family exists', () => {
    expect(evaluateLocalSubnetMatch('192.168.1.172', [])).toEqual({
      mismatched: true,
      target: '192.168.1.172',
      family: 'ipv4',
      localAddresses: [],
    });
    const ipv6Only = [
      iface({ name: 'en0', address: 'fd94:3d47:91b3:1::1', family: 'ipv6', prefixLength: 64 }),
    ];
    expect(evaluateLocalSubnetMatch('192.168.1.172', ipv6Only)).toEqual({
      mismatched: true,
      target: '192.168.1.172',
      family: 'ipv4',
      localAddresses: [],
    });
  });
});

describe('evaluateLocalSubnetMatch IPv6', () => {
  it('ULA /64 contains addresses in the same subnet only', () => {
    const local = [
      iface({
        name: 'en0',
        address: 'fd94:3d47:91b3:1::1',
        family: 'ipv6',
        prefixLength: 64,
      }),
    ];
    expect(evaluateLocalSubnetMatch('fd94:3d47:91b3:1::abcd', local)).toEqual({
      mismatched: false,
    });
    expect(evaluateLocalSubnetMatch('fd94:3d47:91b3:2::1', local)).toMatchObject({
      mismatched: true,
      target: 'fd94:3d47:91b3:2::1',
      family: 'ipv6',
    });
  });

  it('ULA /48 contains a longer subnet under that prefix', () => {
    const local = [
      iface({
        name: 'en0',
        address: 'fd94:3d47:91b3::1',
        family: 'ipv6',
        prefixLength: 48,
      }),
    ];
    expect(evaluateLocalSubnetMatch('fd94:3d47:91b3:2::1', local)).toEqual({ mismatched: false });
    expect(evaluateLocalSubnetMatch('fd94:3d47:91b4::1', local)).toMatchObject({
      mismatched: true,
    });
  });

  it('global /64 mismatch and match', () => {
    const local = [
      iface({ name: 'en0', address: '2001:db8:1::1', family: 'ipv6', prefixLength: 64 }),
    ];
    expect(evaluateLocalSubnetMatch('2001:db8:2::1', local)).toMatchObject({
      mismatched: true,
      target: '2001:db8:2::1',
    });
    expect(evaluateLocalSubnetMatch('2001:db8:1::abcd', local)).toEqual({ mismatched: false });
  });

  it('does not warn for link-local targets', () => {
    const local = [
      iface({ name: 'en0', address: '192.168.1.20', family: 'ipv4', prefixLength: 24 }),
      iface({ name: 'en0', address: 'fe80::abcd', family: 'ipv6', prefixLength: 64 }),
    ];
    expect(evaluateLocalSubnetMatch('fe80::1', local)).toEqual({ mismatched: false });
    expect(evaluateLocalSubnetMatch('[fe80::1%en0]', local)).toEqual({ mismatched: false });
  });

  it('parses bracketed ULA hosts', () => {
    const local = [
      iface({
        name: 'en0',
        address: 'fd94:3d47:91b3:1::1',
        family: 'ipv6',
        prefixLength: 64,
      }),
    ];
    expect(evaluateLocalSubnetMatch('[fd94:3d47:91b3:2::1]', local)).toMatchObject({
      mismatched: true,
    });
  });

  it('ignores point-to-point /127 and /128 prefixes when deciding a mismatch', () => {
    for (const prefixLength of [127, 128]) {
      const peerOnly = [iface({ name: 'wg0', address: 'fd00::2', family: 'ipv6', prefixLength })];
      expect(evaluateLocalSubnetMatch('fd00::99', peerOnly)).toEqual({ mismatched: false });
    }
  });

  it('still warns when a wider IPv6 prefix is present alongside a /128 peer', () => {
    const mixed = [
      iface({ name: 'wg0', address: 'fd00::2', family: 'ipv6', prefixLength: 128 }),
      iface({ name: 'en0', address: 'fd94:3d47:91b3:1::1', family: 'ipv6', prefixLength: 64 }),
    ];
    expect(evaluateLocalSubnetMatch('fd00::99', mixed)).toMatchObject({ mismatched: true });
  });

  it('still warns when no IPv6 interface exists', () => {
    expect(evaluateLocalSubnetMatch('fd94:3d47:91b3:2::1', [])).toEqual({
      mismatched: true,
      target: 'fd94:3d47:91b3:2::1',
      family: 'ipv6',
      localAddresses: [],
    });
  });
});
