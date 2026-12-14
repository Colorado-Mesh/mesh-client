// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { LocalInterfaceAddress } from '../shared/localSubnetMatch';
import {
  clearSubnetMismatchLatch,
  evaluateSubnetMismatchForHost,
  listLocalInterfaceAddresses,
  maybeWarnSubnetMismatch,
  resetSubnetMismatchLatchForTests,
  SUBNET_MISMATCH_CHANNEL,
} from './localSubnetWarn';

afterEach(() => {
  resetSubnetMismatchLatchForTests();
  vi.restoreAllMocks();
});

describe('listLocalInterfaceAddresses', () => {
  it('maps Node networkInterfaces entries to typed addresses', () => {
    const listed = listLocalInterfaceAddresses(() => ({
      en0: [
        {
          address: '192.168.7.92',
          netmask: '255.255.252.0',
          family: 'IPv4',
          mac: '00:00:00:00:00:00',
          internal: false,
          cidr: '192.168.7.92/22',
        },
        {
          address: 'fd94:3d47:91b3:1::1',
          netmask: 'ffff:ffff:ffff:ffff::',
          family: 'IPv6',
          mac: '00:00:00:00:00:00',
          internal: false,
          cidr: 'fd94:3d47:91b3:1::1/64',
          scopeid: 0,
        },
        {
          address: '127.0.0.1',
          netmask: '255.0.0.0',
          family: 'IPv4',
          mac: '00:00:00:00:00:00',
          internal: true,
          cidr: '127.0.0.1/8',
        },
      ],
    }));
    expect(listed).toEqual([
      { name: 'en0', address: '192.168.7.92', family: 'ipv4', prefixLength: 22 },
      { name: 'en0', address: 'fd94:3d47:91b3:1::1', family: 'ipv6', prefixLength: 64 },
    ]);
  });
});

describe('maybeWarnSubnetMismatch', () => {
  const neighbor: LocalInterfaceAddress[] = [
    { name: 'en0', address: '192.168.7.92', family: 'ipv4', prefixLength: 22 },
  ];

  it('emits once per latch and logs mcL1637', () => {
    const send = vi.fn();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const getMainWindow = () =>
      ({
        isDestroyed: () => false,
        webContents: { isDestroyed: () => false, send },
      }) as unknown as Electron.BrowserWindow;

    const first = maybeWarnSubnetMismatch({
      protocol: 'meshcore',
      host: '192.168.1.172',
      getMainWindow,
      listLocal: () => neighbor,
    });
    expect(first?.mismatched).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(
      SUBNET_MISMATCH_CHANNEL,
      expect.objectContaining({
        protocol: 'meshcore',
        target: '192.168.1.172',
        localAddresses: ['192.168.7.92'],
      }),
    );
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('mcL1637'),
      SUBNET_MISMATCH_CHANNEL,
      expect.any(String),
      expect.any(String),
      expect.any(String),
    );

    maybeWarnSubnetMismatch({
      protocol: 'meshcore',
      host: '192.168.1.172',
      getMainWindow,
      listLocal: () => neighbor,
    });
    expect(send).toHaveBeenCalledTimes(1);

    clearSubnetMismatchLatch('meshcore');
    maybeWarnSubnetMismatch({
      protocol: 'meshcore',
      host: '192.168.1.172',
      getMainWindow,
      listLocal: () => neighbor,
    });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('does not throw when local interface enumeration fails', () => {
    const send = vi.fn();
    const getMainWindow = () =>
      ({
        isDestroyed: () => false,
        webContents: { isDestroyed: () => false, send },
      }) as unknown as Electron.BrowserWindow;
    expect(
      maybeWarnSubnetMismatch({
        protocol: 'meshcore',
        host: '192.168.1.172',
        getMainWindow,
        listLocal: () => {
          throw new Error('networkInterfaces unavailable');
        },
      }),
    ).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  it('does not emit when the target is on a local prefix', () => {
    const send = vi.fn();
    const getMainWindow = () =>
      ({
        isDestroyed: () => false,
        webContents: { isDestroyed: () => false, send },
      }) as unknown as Electron.BrowserWindow;
    expect(
      maybeWarnSubnetMismatch({
        protocol: 'meshcore',
        host: '192.168.7.50',
        getMainWindow,
        listLocal: () => neighbor,
      }),
    ).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });
});

describe('evaluateSubnetMismatchForHost', () => {
  it('returns null for hostnames', () => {
    expect(evaluateSubnetMismatchForHost('meshcore.local', [])).toBeNull();
  });
});
