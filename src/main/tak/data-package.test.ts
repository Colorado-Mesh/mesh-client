/* eslint-disable no-secrets/no-secrets */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp/test-tak') },
  shell: { showItemInFolder: vi.fn() },
}));

vi.mock('fs', () => ({
  default: {
    writeFileSync: vi.fn(),
    renameSync: vi.fn(),
    rmSync: vi.fn(),
    chmodSync: vi.fn(),
    statSync: vi.fn(() => ({ mode: 0o100600 })),
  },
  writeFileSync: vi.fn(),
  renameSync: vi.fn(),
  rmSync: vi.fn(),
  chmodSync: vi.fn(),
  statSync: vi.fn(() => ({ mode: 0o100600 })),
}));

vi.mock('os', () => ({
  default: {
    networkInterfaces: vi.fn(() => ({
      eth0: [{ family: 'IPv4', internal: false, address: '192.168.1.10' }],
    })),
  },
}));

vi.mock('node-forge', () => {
  const stubAsn1 = { getBytes: () => 'fakeder' };
  return {
    default: {},
    pki: {
      certificateFromPem: vi.fn(() => ({})),
      privateKeyFromPem: vi.fn(() => ({})),
    },
    pkcs12: { toPkcs12Asn1: vi.fn(() => stubAsn1) },
    asn1: { toDer: vi.fn(() => stubAsn1) },
    md: { sha256: { create: vi.fn() } },
  };
});

const { zipEntriesToBuffer, entryRecords } = vi.hoisted(() => {
  const entryRecords: Record<string, unknown>[] = [];
  const zipEntriesToBuffer = vi.fn((entries: Record<string, unknown>) => {
    entryRecords.push(entries);
    return Promise.resolve(Buffer.from('zip-content'));
  });
  return { zipEntriesToBuffer, entryRecords };
});

vi.mock('../zip-async', () => ({ zipEntriesToBuffer }));

/** Entries passed to the zip writer on the latest call, as [name, content] pairs. */
function zippedEntries(): [string, Uint8Array][] {
  const last = entryRecords.at(-1) ?? {};
  return Object.entries(last) as [string, Uint8Array][];
}

function zippedText(name: string): string {
  const entry = zippedEntries().find(([n]) => n === name);
  return Buffer.from(entry![1]).toString('utf8');
}

import { shell } from 'electron';
import fs from 'fs';

import type { CertBundle } from './certificate-manager';
import { generateDataPackage } from './data-package';

const STUB_CERTS: CertBundle = {
  caCert: '-----BEGIN CERTIFICATE-----\nca\n-----END CERTIFICATE-----',
  caKey: '-----BEGIN RSA PRIVATE KEY-----\ncakey\n-----END RSA PRIVATE KEY-----',
  serverCert: '-----BEGIN CERTIFICATE-----\nserver\n-----END CERTIFICATE-----',
  serverKey: '-----BEGIN RSA PRIVATE KEY-----\nserverkey\n-----END RSA PRIVATE KEY-----',
  clientCert: '-----BEGIN CERTIFICATE-----\nclient\n-----END CERTIFICATE-----',
  clientKey: '-----BEGIN RSA PRIVATE KEY-----\nclientkey\n-----END RSA PRIVATE KEY-----',
};

const STUB_SETTINGS = {
  enabled: true,
  port: 8089,
  serverName: 'mesh-client',
  requireClientCert: true,
  autoStart: false,
};

describe('generateDataPackage', () => {
  beforeEach(() => {
    entryRecords.length = 0;
    vi.mocked(fs.writeFileSync).mockClear();
    vi.mocked(fs.renameSync).mockClear();
    vi.mocked(fs.rmSync).mockClear();
    vi.mocked(shell.showItemInFolder).mockClear();
    zipEntriesToBuffer.mockClear();
  });

  it('writes the zip to {userData}/tak-package.zip and returns the path', async () => {
    const result = await generateDataPackage(STUB_CERTS, STUB_SETTINGS);
    expect(result).toBe('/tmp/test-tak/tak-package.zip');
    expect(vi.mocked(fs.rmSync)).toHaveBeenCalledWith('/tmp/test-tak/tak-package.zip.tmp', {
      force: true,
    });
    expect(vi.mocked(fs.writeFileSync)).toHaveBeenCalledWith(
      '/tmp/test-tak/tak-package.zip.tmp',
      expect.any(Buffer),
      { mode: 0o600, flag: 'wx' },
    );
    expect(vi.mocked(fs.chmodSync)).toHaveBeenCalledWith(
      '/tmp/test-tak/tak-package.zip.tmp',
      0o600,
    );
    expect(vi.mocked(fs.renameSync)).toHaveBeenCalledWith(
      '/tmp/test-tak/tak-package.zip.tmp',
      '/tmp/test-tak/tak-package.zip',
    );
    const chmodOrder = vi.mocked(fs.chmodSync).mock.invocationCallOrder[0] ?? 0;
    const renameOrder = vi.mocked(fs.renameSync).mock.invocationCallOrder[0] ?? 0;
    expect(chmodOrder).toBeLessThan(renameOrder);
  });

  it('renames a Windows temp file reported as mode 0o100666', async () => {
    const previous = process.platform;
    Object.defineProperty(process, 'platform', { value: 'win32' });
    vi.mocked(fs.statSync).mockReturnValueOnce({ mode: 0o100666 } as ReturnType<
      typeof fs.statSync
    >);
    try {
      await expect(generateDataPackage(STUB_CERTS, STUB_SETTINGS)).resolves.toBe(
        '/tmp/test-tak/tak-package.zip',
      );
      expect(vi.mocked(fs.renameSync)).toHaveBeenCalledWith(
        '/tmp/test-tak/tak-package.zip.tmp',
        '/tmp/test-tak/tak-package.zip',
      );
    } finally {
      Object.defineProperty(process, 'platform', { value: previous });
    }
  });

  it('leaves the current package in place when chmod of the temp file fails', async () => {
    vi.mocked(fs.chmodSync).mockImplementationOnce(() => {
      throw new Error('chmod denied');
    });
    await expect(generateDataPackage(STUB_CERTS, STUB_SETTINGS)).rejects.toThrow(/chmod denied/);
    expect(vi.mocked(fs.renameSync)).not.toHaveBeenCalled();
  });

  it('calls shell.showItemInFolder with the output path', async () => {
    await generateDataPackage(STUB_CERTS, STUB_SETTINGS);
    expect(vi.mocked(shell.showItemInFolder)).toHaveBeenCalledWith('/tmp/test-tak/tak-package.zip');
  });

  it('still returns the package path when showing the folder fails', async () => {
    vi.mocked(shell.showItemInFolder).mockImplementationOnce(() => {
      throw new Error('native shell failed');
    });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(generateDataPackage(STUB_CERTS, STUB_SETTINGS)).resolves.toBe(
      '/tmp/test-tak/tak-package.zip',
    );
    expect(warnSpy).toHaveBeenCalledWith(
      'mcL0294 [TAK] show data package in folder failed:',
      'native shell failed',
    );

    warnSpy.mockRestore();
  });

  it('ships the CA as a PKCS#12 truststore, not a PEM file', async () => {
    await generateDataPackage(STUB_CERTS, STUB_SETTINGS);
    const names = zippedEntries().map(([name]) => name);
    expect(names).toContain('certs/truststore.p12');
    expect(names).toContain('certs/client.p12');
    expect(names).toContain('MANIFEST/manifest.xml');
    expect(names).not.toContain('certs/ca.pem');
    const truststore = zippedEntries().find(([name]) => name === 'certs/truststore.p12');
    expect(truststore![1]).toBeInstanceOf(Uint8Array);
  });

  it('connection.pref points caLocation at the truststore', async () => {
    await generateDataPackage(STUB_CERTS, STUB_SETTINGS);
    const pref = zippedText('connection.pref');
    expect(pref).toContain(
      '<entry key="caLocation0" class="class java.lang.String">cert/truststore.p12</entry>',
    );
    expect(pref).not.toContain('ca.pem');
  });

  it('connection.pref contains the correct port', async () => {
    await generateDataPackage(STUB_CERTS, { ...STUB_SETTINGS, port: 9999 });
    expect(zippedText('connection.pref')).toContain('9999');
  });

  it('connection.pref connectString uses the LAN IP from networkInterfaces', async () => {
    await generateDataPackage(STUB_CERTS, STUB_SETTINGS);
    expect(zippedText('connection.pref')).toContain('192.168.1.10:8089:ssl');
  });
});
