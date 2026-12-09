import { generateKeyPair, randomBytes, X509Certificate } from 'node:crypto';

import { app } from 'electron';
import fs from 'fs';
import * as forge from 'node-forge';

import { joinUnderRoot } from '../../shared/pathUnderRoot';
import { MS_PER_HOUR } from '../../shared/timeConstants';
import { sanitizeLogMessage } from '../sanitize-log-message';

export interface CertBundle {
  caCert: string;
  caKey: string;
  serverCert: string;
  serverKey: string;
  clientCert: string;
  clientKey: string;
}

/** Identity baked into the local TAK server certificate (CN + SAN). */
export interface TakServerIdentity {
  serverName: string;
  ipAddresses: string[];
}

interface ForgeAltName {
  type: number;
  value?: string;
  ip?: string;
}

interface ForgeSanExtension {
  name: string;
  altNames?: ForgeAltName[];
}

interface ForgeCertField {
  value?: unknown;
}

export function getCertsDir(): string {
  return joinUnderRoot(app.getPath('userData'), 'tak-certs');
}

function isIpv4Literal(value: string): boolean {
  const parts = value.split('.');
  if (parts.length !== 4) return false;
  return parts.every((part) => {
    if (!/^\d{1,3}$/.test(part)) return false;
    const n = Number(part);
    return n >= 0 && n <= 255;
  });
}

function buildServerAltNames(identity: TakServerIdentity): ForgeAltName[] {
  const altNames: ForgeAltName[] = [];
  const name = identity.serverName.trim();
  if (name) {
    if (isIpv4Literal(name)) {
      altNames.push({ type: 7, ip: name });
    } else {
      altNames.push({ type: 2, value: name });
    }
  }
  const seenIps = new Set(altNames.filter((a) => a.type === 7 && a.ip).map((a) => a.ip!));
  for (const ip of identity.ipAddresses) {
    const trimmed = ip.trim();
    if (!trimmed || !isIpv4Literal(trimmed) || seenIps.has(trimmed)) continue;
    seenIps.add(trimmed);
    altNames.push({ type: 7, ip: trimmed });
  }
  return altNames;
}

// Native OpenSSL keygen (fast, off the main thread via libuv) instead of pure-JS forge keygen.
// PEMs are re-parsed into forge keys because X.509/CSR/PKCS#12 building still uses node-forge.
function generateKeyPairAsync(): Promise<forge.pki.rsa.KeyPair> {
  return new Promise((resolve, reject) => {
    generateKeyPair(
      'rsa',
      {
        modulusLength: 2048,
        publicKeyEncoding: { type: 'spki', format: 'pem' },
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      },
      (err, publicKeyPem, privateKeyPem) => {
        if (err) {
          reject(err);
          return;
        }
        try {
          resolve({
            publicKey: forge.pki.publicKeyFromPem(publicKeyPem),
            privateKey: forge.pki.privateKeyFromPem(privateKeyPem),
          });
        } catch (parseErr) {
          // catch-no-log-ok forwarded to the caller through reject()
          reject(parseErr instanceof Error ? parseErr : new Error(String(parseErr)));
        }
      },
    );
  });
}

/**
 * Generate a positive non-zero 8-byte ASN.1 DER serial number hex string (RFC 5280 §4.1.2.2).
 * Clears the MSB of byte 0 so node-forge never encodes a negative two's-complement INTEGER.
 */
export function generatePositiveSerialHex(): string {
  const bytes = randomBytes(8);
  bytes[0] = bytes[0] & 0x7f || 0x01;
  return bytes.toString('hex');
}

function certBundleIsValid(bundle: CertBundle, nowMs = Date.now()): boolean {
  try {
    for (const pem of [bundle.caCert, bundle.serverCert, bundle.clientCert]) {
      const x509 = new X509Certificate(pem);
      const notAfterMs = Date.parse(x509.validTo);
      if (!Number.isFinite(notAfterMs) || notAfterMs <= nowMs) return false;
      if (x509.serialNumber.startsWith('-') || /^0+$/.test(x509.serialNumber)) return false;
    }
    return true;
  } catch (e: unknown) {
    console.debug(
      '[main/tak/certificate-manager] catch:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
    return false;
  }
}

function buildCert(
  subject: forge.pki.CertificateField[],
  issuer: forge.pki.CertificateField[],
  publicKey: forge.pki.PublicKey,
  signingKey: forge.pki.rsa.PrivateKey,
  isCA: boolean,
  validityYears: number,
  altNames?: ForgeAltName[],
): forge.pki.Certificate {
  const cert = forge.pki.createCertificate();
  cert.publicKey = publicKey;
  cert.serialNumber = generatePositiveSerialHex();
  const nowMs = Date.now();
  // Backdate notBefore by 1h to tolerate minor EUD clock skew.
  cert.validity.notBefore = new Date(nowMs - MS_PER_HOUR);
  cert.validity.notAfter = new Date(nowMs);
  cert.validity.notAfter.setFullYear(cert.validity.notAfter.getFullYear() + validityYears);
  cert.setSubject(subject);
  cert.setIssuer(issuer);

  const extensions: object[] = [{ name: 'subjectKeyIdentifier' }];
  if (isCA) {
    extensions.push({ name: 'basicConstraints', cA: true });
    extensions.push({ name: 'keyUsage', keyCertSign: true, cRLSign: true });
  } else {
    extensions.push({ name: 'basicConstraints', cA: false });
    extensions.push({
      name: 'keyUsage',
      digitalSignature: true,
      keyEncipherment: true,
    });
    extensions.push({ name: 'extKeyUsage', serverAuth: true, clientAuth: true });
    if (altNames && altNames.length > 0) {
      extensions.push({ name: 'subjectAltName', altNames });
    }
  }
  cert.setExtensions(extensions);
  cert.sign(signingKey, forge.md.sha256.create());
  return cert;
}

/** True when the PEM server cert CN and SAN cover the requested identity. */
export function serverCertMatchesIdentity(
  serverCertPem: string,
  identity: TakServerIdentity,
): boolean {
  try {
    const cert = forge.pki.certificateFromPem(serverCertPem);
    const cnField = cert.subject.getField('CN') as ForgeCertField | null;
    const cn = typeof cnField?.value === 'string' ? cnField.value : '';
    if (cn !== identity.serverName.trim()) return false;

    const san = cert.getExtension('subjectAltName') as ForgeSanExtension | null;
    const altNames = san?.altNames ?? [];
    const dns = new Set(
      altNames.filter((a) => a.type === 2 && typeof a.value === 'string').map((a) => a.value!),
    );
    const ips = new Set(
      altNames.filter((a) => a.type === 7 && typeof a.ip === 'string').map((a) => a.ip!),
    );

    const name = identity.serverName.trim();
    if (name) {
      if (isIpv4Literal(name)) {
        if (!ips.has(name)) return false;
      } else if (!dns.has(name)) {
        return false;
      }
    }

    for (const ip of identity.ipAddresses) {
      const trimmed = ip.trim();
      if (trimmed && isIpv4Literal(trimmed) && !ips.has(trimmed)) return false;
    }
    return true;
  } catch (e: unknown) {
    console.debug(
      '[main/tak/certificate-manager] catch:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );

    return false;
  }
}

/** Owner-only directory. POSIX mode; Windows uses the per-user profile ACL. */
const CERTS_DIR_MODE = 0o700;
/** Owner-only private keys, matching the remote relay key. */
const PRIVATE_KEY_MODE = 0o600;

const PRIVATE_KEY_FIELDS = ['caKey', 'serverKey', 'clientKey'] as const;

function certPaths(certsDir: string) {
  return {
    caCert: joinUnderRoot(certsDir, 'ca-cert.pem'),
    caKey: joinUnderRoot(certsDir, 'ca-key.pem'),
    serverCert: joinUnderRoot(certsDir, 'server-cert.pem'),
    serverKey: joinUnderRoot(certsDir, 'server-key.pem'),
    clientCert: joinUnderRoot(certsDir, 'client-cert.pem'),
    clientKey: joinUnderRoot(certsDir, 'client-key.pem'),
  };
}

function isPrivateKeyField(key: string): key is (typeof PRIVATE_KEY_FIELDS)[number] {
  return (PRIVATE_KEY_FIELDS as readonly string[]).includes(key);
}

/**
 * Restrict a path to `mode`. No-op failure on Windows, where POSIX modes are not
 * enforced and the per-user profile ACL is the protection (same as the DB file).
 */
function chmodOwnerOnly(target: string, mode: number): void {
  try {
    fs.chmodSync(target, mode);
  } catch (err) {
    console.debug(
      '[TAK] chmod failed (non-fatal, expected on Windows):',
      err instanceof Error ? err.message : err,
    ); // log-injection-ok OS-level error from fs.chmodSync, not user input
  }
}

function ensureCertsDir(certsDir: string): void {
  fs.mkdirSync(certsDir, { recursive: true, mode: CERTS_DIR_MODE });
  // mkdir mode is umask-masked and is not applied when the directory already exists.
  chmodOwnerOnly(certsDir, CERTS_DIR_MODE);
}

function tightenPrivateKeys(paths: ReturnType<typeof certPaths>): void {
  for (const field of PRIVATE_KEY_FIELDS) {
    chmodOwnerOnly(paths[field], PRIVATE_KEY_MODE);
  }
}

function readBundle(paths: ReturnType<typeof certPaths>): CertBundle {
  return {
    caCert: fs.readFileSync(paths.caCert, 'utf-8'),
    caKey: fs.readFileSync(paths.caKey, 'utf-8'),
    serverCert: fs.readFileSync(paths.serverCert, 'utf-8'),
    serverKey: fs.readFileSync(paths.serverKey, 'utf-8'),
    clientCert: fs.readFileSync(paths.clientCert, 'utf-8'),
    clientKey: fs.readFileSync(paths.clientKey, 'utf-8'),
  };
}

async function generateAndPersistCerts(identity: TakServerIdentity): Promise<CertBundle> {
  const certsDir = getCertsDir();
  const paths = certPaths(certsDir);
  ensureCertsDir(certsDir);

  const altNames = buildServerAltNames(identity);

  // Generate CA
  const caKeyPair = await generateKeyPairAsync();
  const caSubject: forge.pki.CertificateField[] = [{ name: 'commonName', value: 'mesh-client-ca' }];
  const caCert = buildCert(
    caSubject,
    caSubject,
    caKeyPair.publicKey,
    caKeyPair.privateKey,
    true,
    20,
  );

  // Generate server cert (CN + SAN for EUD hostname checks)
  const serverKeyPair = await generateKeyPairAsync();
  const serverSubject: forge.pki.CertificateField[] = [
    { name: 'commonName', value: identity.serverName },
  ];
  const serverCert = buildCert(
    serverSubject,
    caSubject,
    serverKeyPair.publicKey,
    caKeyPair.privateKey,
    false,
    10,
    altNames,
  );

  // Generate client cert
  const clientKeyPair = await generateKeyPairAsync();
  const clientSubject: forge.pki.CertificateField[] = [
    { name: 'commonName', value: 'atak-client' },
  ];
  const clientCert = buildCert(
    clientSubject,
    caSubject,
    clientKeyPair.publicKey,
    caKeyPair.privateKey,
    false,
    10,
  );

  const bundle: CertBundle = {
    caCert: forge.pki.certificateToPem(caCert),
    caKey: forge.pki.privateKeyToPem(caKeyPair.privateKey),
    serverCert: forge.pki.certificateToPem(serverCert),
    serverKey: forge.pki.privateKeyToPem(serverKeyPair.privateKey),
    clientCert: forge.pki.certificateToPem(clientCert),
    clientKey: forge.pki.privateKeyToPem(clientKeyPair.privateKey),
  };

  const tmpPaths = Object.fromEntries(
    Object.entries(paths).map(([k, v]) => [k, v + '.tmp']),
  ) as typeof paths;
  try {
    await Promise.all(
      Object.entries(tmpPaths).map(([key, tmpPath]) =>
        fs.promises.writeFile(tmpPath, bundle[key as keyof CertBundle], {
          encoding: 'utf-8',
          ...(isPrivateKeyField(key) ? { mode: PRIVATE_KEY_MODE } : {}),
        }),
      ),
    );
    for (const [key, tmpPath] of Object.entries(tmpPaths)) {
      if (isPrivateKeyField(key)) chmodOwnerOnly(tmpPath, PRIVATE_KEY_MODE);
      await fs.promises.rename(tmpPath, paths[key as keyof typeof paths]);
    }
    // chmod after write so umask-masked creates and pre-existing loose keys end owner-only.
    tightenPrivateKeys(paths);
  } catch (e) {
    await Promise.all(
      Object.values(tmpPaths).map((tmpPath) => fs.promises.rm(tmpPath, { force: true })),
    );
    throw e;
  }

  return bundle;
}

/**
 * One trimmed `serverName` for the certificate CN/SAN and the on-disk match.
 * A padded name must not disagree with `serverCertMatchesIdentity` and rotate the PKI.
 */
function resolveServerIdentity(identity: TakServerIdentity): TakServerIdentity {
  return { ...identity, serverName: identity.serverName.trim() };
}

/**
 * Load on-disk certs when they match `identity`; otherwise generate (or regenerate)
 * so CN + SAN cover `serverName` and every LAN IP the data package will dial.
 */
export async function loadOrGenerateCerts(identity: TakServerIdentity): Promise<CertBundle> {
  const resolved = resolveServerIdentity(identity);
  const certsDir = getCertsDir();
  const paths = certPaths(certsDir);

  const allExist = Object.values(paths).every((p) => fs.existsSync(p));
  if (allExist) {
    const bundle = readBundle(paths);
    if (serverCertMatchesIdentity(bundle.serverCert, resolved) && certBundleIsValid(bundle)) {
      // Upgrade path: keys written before owner-only modes stay on disk until identity changes.
      ensureCertsDir(certsDir);
      tightenPrivateKeys(paths);
      return bundle;
    }
    console.debug(
      '[TAK] On-disk certificate bundle mismatched, expired, or invalid; regenerating for current LAN IP / server name',
    );
    return regenerateCerts(resolved);
  }

  return generateAndPersistCerts(resolved);
}

export async function regenerateCerts(identity: TakServerIdentity): Promise<CertBundle> {
  const resolved = resolveServerIdentity(identity);
  const certsDir = getCertsDir();
  if (fs.existsSync(certsDir)) {
    for (const file of fs.readdirSync(certsDir)) {
      fs.rmSync(joinUnderRoot(certsDir, file));
    }
  }
  return generateAndPersistCerts(resolved);
}
