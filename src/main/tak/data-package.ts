import { app, shell } from 'electron';
import { strToU8 } from 'fflate';
import fs from 'fs';
import * as forge from 'node-forge';
import path from 'path';

import type { TAKSettings } from '../../shared/tak-types';
import { sanitizeLogMessage } from '../sanitize-log-message';
import { zipEntriesToBuffer } from '../zip-async';
import type { CertBundle } from './certificate-manager';
import { getLanIp } from './lan-ip';

const PKCS12_PASSWORD = 'atakatak';
/** Alias ATAK shows for the CA entry inside the truststore. */
const TRUSTSTORE_FRIENDLY_NAME = 'mesh-client-ca';
const TRUSTSTORE_FILE = 'truststore.p12';
const CLIENT_CERT_FILE = 'client.p12';

function toP12Buffer(p12Asn1: forge.asn1.Asn1): Buffer {
  return Buffer.from(forge.asn1.toDer(p12Asn1).getBytes(), 'binary');
}

/**
 * ATAK, iTAK and WinTAK load `caLocation` as a password-protected PKCS#12 truststore.
 * A PEM CA fails to parse there, leaves the truststore empty, and the EUD rejects the
 * server certificate ("remote host's certificate not trusted; check truststore").
 * Android's PKCS#12 provider only exposes a keyless certificate as a trusted entry when it
 * carries a friendlyName alias; the password protects the SHA-1 MAC.
 */
function buildTruststoreP12(caCert: forge.pki.Certificate): Buffer {
  return toP12Buffer(
    forge.pkcs12.toPkcs12Asn1(null, [caCert], PKCS12_PASSWORD, {
      friendlyName: TRUSTSTORE_FRIENDLY_NAME,
    }),
  );
}

function buildManifestXml(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<MissionPackageManifest version="2">
  <Configuration>
    <Parameter name="uid" value="mesh-client-tak-package"/>
    <Parameter name="name" value="Mesh Client TAK Server"/>
    <Parameter name="onReceiveImport" value="true"/>
    <Parameter name="onReceiveDelete" value="false"/>
  </Configuration>
  <Contents>
    <Content ignore="false" zipEntry="certs/${TRUSTSTORE_FILE}"/>
    <Content ignore="false" zipEntry="certs/${CLIENT_CERT_FILE}"/>
    <Content ignore="false" zipEntry="connection.pref"/>
  </Contents>
</MissionPackageManifest>`;
}

function buildPrefXml(ip: string, port: number): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<preferences>
  <preference version="1" name="cot_streams">
    <entry key="count" class="class java.lang.Integer">1</entry>
    <entry key="description0" class="class java.lang.String">Mesh Client</entry>
    <entry key="enabled0" class="class java.lang.Boolean">true</entry>
    <entry key="connectString0" class="class java.lang.String">${ip}:${port}:ssl</entry>
    <entry key="caLocation0" class="class java.lang.String">cert/${TRUSTSTORE_FILE}</entry>
    <entry key="certificateLocation0" class="class java.lang.String">cert/${CLIENT_CERT_FILE}</entry>
    <entry key="clientPassword0" class="class java.lang.String">${PKCS12_PASSWORD}</entry>
    <entry key="caPassword0" class="class java.lang.String">${PKCS12_PASSWORD}</entry>
  </preference>
</preferences>`;
}

/**
 * POSIX must be exactly 0600. Windows Node reports a regular file as 0o100666
 * and chmod does not narrow those bits, so that mode is the restricted result.
 */
export function takPackageTempModeOk(statMode: number, platform: NodeJS.Platform): boolean {
  if (platform === 'win32') {
    return statMode === 0o100666 || (statMode & 0o777) === 0o666;
  }
  return (statMode & 0o777) === 0o600;
}

export async function generateDataPackage(
  certs: CertBundle,
  settings: TAKSettings,
): Promise<string> {
  const ip = getLanIp();

  // Build PKCS12 client bundle
  const clientCert = forge.pki.certificateFromPem(certs.clientCert);
  const clientKey = forge.pki.privateKeyFromPem(certs.clientKey);
  const caCert = forge.pki.certificateFromPem(certs.caCert);

  const p12Asn1 = forge.pkcs12.toPkcs12Asn1(clientKey, [clientCert, caCert], PKCS12_PASSWORD, {
    algorithm: '3des',
  });
  const p12Buffer = toP12Buffer(p12Asn1);
  const truststoreBuffer = buildTruststoreP12(caCert);

  const buf = await zipEntriesToBuffer({
    'MANIFEST/manifest.xml': strToU8(buildManifestXml()),
    [`certs/${TRUSTSTORE_FILE}`]: truststoreBuffer,
    [`certs/${CLIENT_CERT_FILE}`]: p12Buffer,
    'connection.pref': strToU8(buildPrefXml(ip, settings.port)),
  });
  const outputPath = path.join(app.getPath('userData'), 'tak-package.zip');
  const tmpPath = outputPath + '.tmp';
  try {
    fs.rmSync(tmpPath, { force: true });
    fs.writeFileSync(tmpPath, buf, { mode: 0o600, flag: 'wx' });
    fs.chmodSync(tmpPath, 0o600);
    if (!takPackageTempModeOk(fs.statSync(tmpPath).mode, process.platform)) {
      throw new Error('TAK data package temp file is not mode 0600');
    }
    fs.renameSync(tmpPath, outputPath);
  } catch (e) {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch (e: unknown) {
      console.debug(
        '[main/tak/data-package] catch:',
        sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );
    }
    throw new Error(
      `Failed to write TAK data package: ${e instanceof Error ? e.message : String(e)}`,
    );
  }

  try {
    shell.showItemInFolder(outputPath);
  } catch (e) {
    console.warn(
      'mcL0294 [TAK] show data package in folder failed:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
  }
  return outputPath;
}
