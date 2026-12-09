// @vitest-environment node
import { describe, expect, it } from 'vitest';

import {
  formatConnectHostLiteral,
  formatHostForSocket,
  formatHostForUrl,
  isLinkLocalIpv6,
  isLocalConnectHost,
  isLoopbackHost,
  isMdnsConnectHost,
  isPrivateNetworkHost,
  isUniqueLocalIpv6,
  isValidConnectHost,
  normalizeValidatedHttpAuthority,
  parseConnectHostPort,
  stripConnectHostBrackets,
} from './connectHost';

describe('stripConnectHostBrackets', () => {
  it('strips bracketed IPv6', () => {
    expect(stripConnectHostBrackets('[::1]')).toBe('::1');
    expect(stripConnectHostBrackets('[2001:db8::1]')).toBe('2001:db8::1');
  });

  it('leaves bare hosts unchanged', () => {
    expect(stripConnectHostBrackets('192.168.1.1')).toBe('192.168.1.1');
    expect(stripConnectHostBrackets('::1')).toBe('::1');
  });
});

describe('isValidConnectHost', () => {
  it('accepts DNS hostnames and IPv4', () => {
    expect(isValidConnectHost('example.com')).toBe(true);
    expect(isValidConnectHost('my-router.local')).toBe(true);
    expect(isValidConnectHost('192.168.1.1')).toBe(true);
    expect(isValidConnectHost('sub.domain.example.org')).toBe(true);
  });

  it('accepts IPv6 bare and bracketed', () => {
    expect(isValidConnectHost('::1')).toBe(true);
    expect(isValidConnectHost('[::1]')).toBe(true);
    expect(isValidConnectHost('fd00::1')).toBe(true);
    expect(isValidConnectHost('[2001:db8::1]')).toBe(true);
    expect(isValidConnectHost('fe80::1')).toBe(true);
  });

  it('rejects invalid hosts', () => {
    expect(isValidConnectHost('')).toBe(false);
    expect(isValidConnectHost('host with spaces')).toBe(false);
    expect(isValidConnectHost('-leading-hyphen.com')).toBe(false);
    expect(isValidConnectHost('has..double.dot')).toBe(false);
    expect(isValidConnectHost('999.999.999.999')).toBe(false);
    expect(isValidConnectHost('gggg::1')).toBe(false);
  });
});

describe('local network classification', () => {
  it('detects RFC1918 IPv4', () => {
    expect(isPrivateNetworkHost('10.0.0.1')).toBe(true);
    expect(isPrivateNetworkHost('172.16.0.1')).toBe(true);
    expect(isPrivateNetworkHost('192.168.1.10')).toBe(true);
    expect(isPrivateNetworkHost('8.8.8.8')).toBe(false);
  });

  it('detects RFC4193 ULA and link-local IPv6', () => {
    expect(isUniqueLocalIpv6('fd00::1')).toBe(true);
    expect(isUniqueLocalIpv6('fc00::1')).toBe(true);
    expect(isUniqueLocalIpv6('2001:db8::1')).toBe(false);
    expect(isLinkLocalIpv6('fe80::1')).toBe(true);
    expect(isLinkLocalIpv6('febf::1')).toBe(true);
    expect(isLinkLocalIpv6('fd00::1')).toBe(false);
  });

  it('detects loopback', () => {
    expect(isLoopbackHost('127.0.0.1')).toBe(true);
    expect(isLoopbackHost('::1')).toBe(true);
    expect(isLoopbackHost('[::1]')).toBe(true);
    expect(isLoopbackHost('192.168.1.1')).toBe(false);
  });

  it('classifies local connect hosts for SSRF / RNode locality', () => {
    expect(isLocalConnectHost('192.168.1.10')).toBe(true);
    expect(isLocalConnectHost('fd00::1')).toBe(true);
    expect(isLocalConnectHost('fe80::1')).toBe(true);
    expect(isLocalConnectHost('::1')).toBe(true);
    expect(isLocalConnectHost('meshtastic.local')).toBe(true);
    expect(isLocalConnectHost('node.meshtastic.local')).toBe(true);
    expect(isLocalConnectHost('radio.local')).toBe(true);
    expect(isLocalConnectHost('8.8.8.8')).toBe(false);
    expect(isLocalConnectHost('2001:db8::1')).toBe(false);
  });

  it('classifies mDNS connect hosts without treating private IPs as mDNS', () => {
    expect(isMdnsConnectHost('meshtastic.local')).toBe(true);
    expect(isMdnsConnectHost('node.meshtastic.local')).toBe(true);
    expect(isMdnsConnectHost('radio.local')).toBe(true);
    expect(isMdnsConnectHost('192.168.1.10')).toBe(false);
    expect(isMdnsConnectHost('10.0.0.1')).toBe(false);
    expect(isMdnsConnectHost('8.8.8.8')).toBe(false);
    expect(isMdnsConnectHost('fd00::1')).toBe(false);
    expect(isMdnsConnectHost('')).toBe(false);
  });
});

describe('formatHostForUrl / formatHostForSocket', () => {
  it('formats IPv4 and hostname with optional port', () => {
    expect(formatHostForUrl('192.168.1.1')).toBe('192.168.1.1');
    expect(formatHostForUrl('192.168.1.1', 8080)).toBe('192.168.1.1:8080');
    expect(formatHostForUrl('meshtastic.local', 443)).toBe('meshtastic.local:443');
  });

  it('brackets IPv6 for URLs', () => {
    expect(formatHostForUrl('::1')).toBe('[::1]');
    expect(formatHostForUrl('::1', 443)).toBe('[::1]:443');
    expect(formatHostForUrl('[fd00::1]', 8080)).toBe('[fd00::1]:8080');
  });

  it('returns unbracketed host for sockets', () => {
    expect(formatHostForSocket('[::1]')).toBe('::1');
    expect(formatHostForSocket('192.168.1.1')).toBe('192.168.1.1');
  });
});

describe('parseConnectHostPort', () => {
  it('returns default port for bare hostname', () => {
    expect(parseConnectHostPort('localhost', 5000)).toEqual({ host: 'localhost', port: 5000 });
  });

  it('parses host:port for IPv4 and hostname', () => {
    expect(parseConnectHostPort('localhost:5001', 5000)).toEqual({ host: 'localhost', port: 5001 });
    expect(parseConnectHostPort('192.168.1.100:4403', 5000)).toEqual({
      host: '192.168.1.100',
      port: 4403,
    });
  });

  it('returns default port when port part is invalid', () => {
    expect(parseConnectHostPort('localhost:abc', 5000)).toEqual({
      host: 'localhost:abc',
      port: 5000,
    });
    expect(parseConnectHostPort('localhost:0', 5000)).toEqual({ host: 'localhost:0', port: 5000 });
  });

  it('treats bare IPv6 as host with default port', () => {
    expect(parseConnectHostPort('::1', 5000)).toEqual({ host: '::1', port: 5000 });
    expect(parseConnectHostPort('2001:db8::1', 5000)).toEqual({
      host: '2001:db8::1',
      port: 5000,
    });
  });

  it('parses bracketed IPv6 with port and returns unbracketed host', () => {
    expect(parseConnectHostPort('[::1]:5000', 5000)).toEqual({ host: '::1', port: 5000 });
    expect(parseConnectHostPort('[::1]:4403', 5000)).toEqual({ host: '::1', port: 4403 });
  });

  it('parses ambiguous IPv6 with trailing port', () => {
    expect(parseConnectHostPort('2001:db8::1:9000', 5000)).toEqual({
      host: '2001:db8::1',
      port: 9000,
    });
  });

  it('strips http scheme and trailing slashes', () => {
    expect(parseConnectHostPort('http://192.168.1.1:8080/', 80)).toEqual({
      host: '192.168.1.1',
      port: 8080,
    });
    expect(parseConnectHostPort('https://[fd00::1]:443', 80)).toEqual({
      host: 'fd00::1',
      port: 443,
    });
  });

  it('rejects non-digit port tails and trailing junk after bracketed hosts', () => {
    expect(parseConnectHostPort('127.0.0.1:80/admin#', 0)).toEqual({
      host: '127.0.0.1:80/admin#',
      port: 0,
    });
    expect(parseConnectHostPort('127.0.0.1:80@evil.example/pwn#', 0)).toEqual({
      host: '127.0.0.1:80@evil.example/pwn#',
      port: 0,
    });
    expect(parseConnectHostPort('[a]@127.0.0.1:8080/secret#', 0)).toEqual({
      host: '[a]@127.0.0.1:8080/secret#',
      port: 0,
    });
    expect(parseConnectHostPort('[::1]/admin#', 0)).toEqual({
      host: '[::1]/admin#',
      port: 0,
    });
  });
});

describe('normalizeValidatedHttpAuthority', () => {
  it('canonicalizes valid IPv4, hostname, and IPv6 authorities', () => {
    expect(normalizeValidatedHttpAuthority('192.168.1.1')).toBe('192.168.1.1');
    expect(normalizeValidatedHttpAuthority('192.168.1.1:8080')).toBe('192.168.1.1:8080');
    expect(normalizeValidatedHttpAuthority('meshtastic.local')).toBe('meshtastic.local');
    expect(normalizeValidatedHttpAuthority('meshtastic.local:443')).toBe('meshtastic.local:443');
    expect(normalizeValidatedHttpAuthority('[fc00::1]')).toBe('[fc00::1]');
    expect(normalizeValidatedHttpAuthority('[fc00::1]:8080')).toBe('[fc00::1]:8080');
    expect(normalizeValidatedHttpAuthority('fc00::1')).toBe('[fc00::1]');
    expect(normalizeValidatedHttpAuthority('::1')).toBe('[::1]');
  });

  it('rejects URL authority, userinfo, path, scheme, and trailing junk injections', () => {
    for (const bad of [
      '',
      ' ',
      ' 127.0.0.1',
      '127.0.0.1 ',
      '[a]@127.0.0.1:8080/secret#',
      '[example.com]@169.254.169.254/latest/meta-data/#',
      '[a]',
      '[::1]@127.0.0.1',
      '[::1]/admin#',
      '[::1]:80/admin',
      '[::1]:0',
      '[::1]:65536',
      '[::1]:abc',
      '[::1]:',
      '127.0.0.1:80/secret#',
      '127.0.0.1:80@evil.example/pwn#',
      '127.0.0.1:80abc',
      'http://127.0.0.1',
      'https://127.0.0.1:443',
      '127.0.0.1/',
      '127.0.0.1?q=1',
      '127.0.0.1#frag',
      'user@127.0.0.1',
      '127.0.0.1\\evil',
    ]) {
      expect(normalizeValidatedHttpAuthority(bad), bad).toBeNull();
    }
  });
});

describe('formatConnectHostLiteral', () => {
  it('brackets IPv6 literals only', () => {
    expect(formatConnectHostLiteral('192.168.1.42')).toBe('192.168.1.42');
    expect(formatConnectHostLiteral('2001:db8::1')).toBe('[2001:db8::1]');
    expect(formatConnectHostLiteral('[fd00::1]')).toBe('[fd00::1]');
  });
});
