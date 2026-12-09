// @vitest-environment node
import { X509Certificate } from 'node:crypto';

import fs from 'fs';
import * as forge from 'node-forge';
import os from 'os';
import path from 'path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-client-tak-certs-'));

vi.mock('electron', () => ({
  app: {
    getPath: () => tmpRoot,
  },
}));

import {
  generatePositiveSerialHex,
  getCertsDir,
  loadOrGenerateCerts,
  regenerateCerts,
  serverCertMatchesIdentity,
} from './certificate-manager';

function sanFromPem(pem: string): { dns: string[]; ips: string[] } {
  const cert = forge.pki.certificateFromPem(pem);
  const san = cert.getExtension('subjectAltName') as {
    altNames?: { type: number; value?: string; ip?: string }[];
  } | null;
  const altNames = san?.altNames ?? [];
  return {
    dns: altNames.filter((a) => a.type === 2 && a.value).map((a) => a.value!),
    ips: altNames.filter((a) => a.type === 7 && a.ip).map((a) => a.ip!),
  };
}

describe('certificate-manager', () => {
  beforeEach(() => {
    const dir = getCertsDir();
    if (fs.existsSync(dir)) {
      for (const file of fs.readdirSync(dir)) {
        fs.rmSync(path.join(dir, file), { force: true });
      }
    }
  });

  it('generates and persists a full cert bundle on first load', async () => {
    const bundle = await loadOrGenerateCerts({
      serverName: 'test-server.local',
      ipAddresses: ['192.168.1.50'],
    });
    expect(bundle.caCert).toContain('BEGIN CERTIFICATE');
    expect(bundle.serverCert).toContain('BEGIN CERTIFICATE');
    expect(bundle.clientCert).toContain('BEGIN CERTIFICATE');
    expect(bundle.caKey).toContain('BEGIN RSA PRIVATE KEY');
    expect(fs.existsSync(path.join(getCertsDir(), 'ca-cert.pem'))).toBe(true);
  }, 30_000);

  it('embeds DNS and IP subjectAltName on the server certificate', async () => {
    const identity = { serverName: 'test-server.local', ipAddresses: ['10.0.0.42'] };
    const bundle = await loadOrGenerateCerts(identity);
    const san = sanFromPem(bundle.serverCert);
    expect(san.dns).toContain('test-server.local');
    expect(san.ips).toContain('10.0.0.42');
    expect(serverCertMatchesIdentity(bundle.serverCert, identity)).toBe(true);
  }, 30_000);

  it('loads existing certs without regenerating when identity matches', async () => {
    const identity = { serverName: 'test-server.local', ipAddresses: ['192.168.1.10'] };
    const first = await loadOrGenerateCerts(identity);
    const mtime = fs.statSync(path.join(getCertsDir(), 'ca-cert.pem')).mtimeMs;
    const second = await loadOrGenerateCerts(identity);
    expect(second.caCert).toBe(first.caCert);
    expect(fs.statSync(path.join(getCertsDir(), 'ca-cert.pem')).mtimeMs).toBe(mtime);
  }, 30_000);

  it("'host ' does not trigger regeneration", async () => {
    const identity = { serverName: 'host ', ipAddresses: ['192.168.1.10'] };
    const first = await loadOrGenerateCerts(identity);
    const certPath = path.join(getCertsDir(), 'ca-cert.pem');
    const mtime = fs.statSync(certPath).mtimeMs;
    const second = await loadOrGenerateCerts(identity);
    expect(second.caCert).toBe(first.caCert);
    expect(second.serverCert).toBe(first.serverCert);
    expect(fs.statSync(certPath).mtimeMs).toBe(mtime);
    expect(sanFromPem(second.serverCert).dns).toContain('host');
    expect(serverCertMatchesIdentity(second.serverCert, identity)).toBe(true);
  }, 30_000);

  it('regenerates sticky certs when LAN IP is missing from SAN', async () => {
    const first = await loadOrGenerateCerts({
      serverName: 'mesh-client',
      ipAddresses: ['192.168.1.10'],
    });
    const next = await loadOrGenerateCerts({
      serverName: 'mesh-client',
      ipAddresses: ['192.168.1.99'],
    });
    expect(next.caCert).not.toBe(first.caCert);
    const san = sanFromPem(next.serverCert);
    expect(san.ips).toContain('192.168.1.99');
    expect(san.ips).not.toContain('192.168.1.10');
  }, 30_000);

  it('regenerateCerts replaces the on-disk bundle', async () => {
    const first = await loadOrGenerateCerts({
      serverName: 'test-server.local',
      ipAddresses: ['192.168.1.10'],
    });
    const next = await regenerateCerts({
      serverName: 'other-server.local',
      ipAddresses: ['10.1.2.3'],
    });
    expect(next.caCert).not.toBe(first.caCert);
    expect(next.serverCert).toContain('BEGIN CERTIFICATE');
    const san = sanFromPem(next.serverCert);
    expect(san.dns).toContain('other-server.local');
    expect(san.ips).toContain('10.1.2.3');
  }, 30_000);

  // OS-specific: POSIX file modes; Windows protects the per-user profile with ACLs instead.
  it.skipIf(process.platform === 'win32')(
    'writes tak-certs owner-only and tightens existing private keys',
    async () => {
      const identity = { serverName: 'test-server.local', ipAddresses: ['192.168.1.50'] };
      await loadOrGenerateCerts(identity);

      const dir = getCertsDir();
      const keyNames = ['ca-key.pem', 'server-key.pem', 'client-key.pem'] as const;
      expect(fs.statSync(dir).mode & 0o777).toBe(0o700);
      for (const name of keyNames) {
        expect(fs.statSync(path.join(dir, name)).mode & 0o777).toBe(0o600);
      }

      fs.chmodSync(dir, 0o755);
      for (const name of keyNames) {
        fs.chmodSync(path.join(dir, name), 0o644);
      }

      await loadOrGenerateCerts(identity);

      expect(fs.statSync(dir).mode & 0o777).toBe(0o700);
      for (const name of keyNames) {
        expect(fs.statSync(path.join(dir, name)).mode & 0o777).toBe(0o600);
      }
    },
    30_000,
  );

  it('serverCertMatchesIdentity is false without SAN IP', async () => {
    const bundle = await loadOrGenerateCerts({
      serverName: 'mesh-client',
      ipAddresses: ['192.168.1.10'],
    });
    expect(
      serverCertMatchesIdentity(bundle.serverCert, {
        serverName: 'mesh-client',
        ipAddresses: ['10.0.0.1'],
      }),
    ).toBe(false);
  }, 30_000);

  it('generates positive non-zero RFC 5280 ASN.1 serial numbers across all bundle certs (MAP-15)', async () => {
    for (let i = 0; i < 64; i++) {
      const hex = generatePositiveSerialHex();
      expect(hex).toMatch(/^[0-7][0-9a-f]{15}$/);
      expect(parseInt(hex.slice(0, 2), 16)).toBeGreaterThanOrEqual(1);
      expect(parseInt(hex.slice(0, 2), 16)).toBeLessThanOrEqual(0x7f);
    }

    const bundle = await loadOrGenerateCerts({
      serverName: 'serial-test.local',
      ipAddresses: ['192.168.1.20'],
    });
    for (const pem of [bundle.caCert, bundle.serverCert, bundle.clientCert]) {
      const x509 = new X509Certificate(pem);
      expect(x509.serialNumber.startsWith('-')).toBe(false);
      expect(/^0+$/.test(x509.serialNumber)).toBe(false);
      expect(Date.parse(x509.validFrom)).toBeLessThan(Date.now());
      expect(Date.parse(x509.validTo)).toBeGreaterThan(Date.now());
    }
  }, 30_000);

  it('regenerates on-disk certs when a stored certificate is expired (MAP-15)', async () => {
    const identity = { serverName: 'expired-test.local', ipAddresses: ['192.168.1.21'] };
    const first = await loadOrGenerateCerts(identity);
    const dir = getCertsDir();

    // Replace server-cert.pem with an already-expired cert signed by the existing CA.
    const caCert = forge.pki.certificateFromPem(first.caCert);
    const caKey = forge.pki.privateKeyFromPem(first.caKey);
    const oldServer = forge.pki.certificateFromPem(first.serverCert);
    const expired = forge.pki.createCertificate();
    expired.publicKey = oldServer.publicKey;
    expired.serialNumber = '0102030405060708';
    expired.validity.notBefore = new Date(Date.now() - 2 * 86_400_000);
    expired.validity.notAfter = new Date(Date.now() - 86_400_000);
    expired.setSubject(oldServer.subject.attributes);
    expired.setIssuer(caCert.subject.attributes);
    expired.setExtensions(oldServer.extensions);
    expired.sign(caKey, forge.md.sha256.create());
    fs.writeFileSync(path.join(dir, 'server-cert.pem'), forge.pki.certificateToPem(expired));

    const refreshed = await loadOrGenerateCerts(identity);
    expect(refreshed.serverCert).not.toBe(forge.pki.certificateToPem(expired));
    expect(Date.parse(new X509Certificate(refreshed.serverCert).validTo)).toBeGreaterThan(
      Date.now(),
    );
  }, 30_000);
});
