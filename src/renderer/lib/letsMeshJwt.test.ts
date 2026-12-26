import { Utils, verifyAuthToken } from '@michaelhart/meshcore-decoder';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  CHIMESH_HOST,
  deviceSigningWsPathForHost,
  EASTMESH_HOST,
  generateLetsMeshAuthToken,
  isLetsMeshSettings,
  LETSMESH_HOST_EU,
  LETSMESH_HOST_US,
  letsMeshJwtAudience,
  letsMeshMqttUsernameFromIdentity,
  MESHATSE_HOST,
  MESHCORE_CA_HOST_BACKUP,
  MESHCORE_CA_HOST_PRIMARY,
  MESHCORE_ENC_PK_KEY,
  MESHCORE_IDENTITY_STORAGE_KEY,
  MESHCORE_PUBLIC_KEY_LENGTH,
  meshcoreClientKeyHexFromIdentity,
  meshcoreIdentityHasPrivateKey,
  meshcorePublicKeyBytesFromUnknown,
  MESHMAPPER_HOST,
  MESHMAPPER_HOST_LEGACY_CC,
  migrateMeshmapperServerHost,
  readMeshcoreIdentity,
  readMeshcoreIdentityAsync,
  RFLAB_HOST,
  tryPersistMeshcoreIdentityFromRadioExport,
  tryPersistMeshcorePublicKeyFromRadio,
  WAEV_HOST,
} from './letsMeshJwt';
import { meshcoreSyntheticPlaceholderPubKeyHex } from './meshcoreUtils';
import {
  getCachedSecureSecret,
  MESHCORE_IDENTITY_SECRET_KEY,
  resetSecureSecretCacheForTests,
} from './secureSecretStorage';

// Sample key pair from @michaelhart/meshcore-decoder tests (auth-token.test.ts)
const sampleKeyPair = {
  publicKey: '4852b69364572b52efa1b6bb3e6d0abed4f389a1cbfbb60a9bba2cce649caf0e',
  privateKey:
    '18469d6140447f77de13cd8d761e605431f52269fbff43b0925752ed9e6745435dc6a86d2568af8b70d3365db3f88234760c8ecc645ce469829bc45b65f1d5d5',
};

describe('letsMeshJwt', () => {
  beforeAll(async () => {
    await Utils.derivePublicKey(sampleKeyPair.privateKey);
  });

  beforeEach(() => {
    localStorage.clear();
    resetSecureSecretCacheForTests();
  });

  it('letsMeshMqttUsernameFromIdentity uses v1_<uppercase public key>', () => {
    expect(
      letsMeshMqttUsernameFromIdentity({
        public_key: sampleKeyPair.publicKey,
      }),
    ).toBe(`v1_${sampleKeyPair.publicKey.toUpperCase()}`);
  });

  it('meshcoreClientKeyHexFromIdentity gives the uppercase public key or null', () => {
    expect(meshcoreClientKeyHexFromIdentity({ public_key: sampleKeyPair.publicKey })).toBe(
      sampleKeyPair.publicKey.toUpperCase(),
    );
    const bytes = Array.from({ length: 32 }, (_, i) => i);
    expect(meshcoreClientKeyHexFromIdentity({ public_key: bytes })).toBe(
      bytes
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('')
        .toUpperCase(),
    );
    expect(meshcoreClientKeyHexFromIdentity({ public_key: 'not a key' })).toBeNull();
    expect(meshcoreClientKeyHexFromIdentity(null)).toBeNull();
  });

  it('isLetsMeshSettings matches US and EU hosts', () => {
    expect(isLetsMeshSettings(LETSMESH_HOST_US)).toBe(true);
    expect(isLetsMeshSettings(LETSMESH_HOST_EU)).toBe(true);
    expect(isLetsMeshSettings('mqtt.example.com')).toBe(false);
  });

  it('isLetsMeshSettings matches MeshMapper host', () => {
    expect(isLetsMeshSettings(MESHMAPPER_HOST)).toBe(true);
    expect(MESHMAPPER_HOST).toBe('mqtt.meshmapper.net');
  });

  it('isLetsMeshSettings still matches legacy MeshMapper .cc host', () => {
    expect(isLetsMeshSettings(MESHMAPPER_HOST_LEGACY_CC)).toBe(true);
  });

  it('isLetsMeshSettings matches the newly added device-signing hosts', () => {
    expect(isLetsMeshSettings(WAEV_HOST)).toBe(true);
    expect(isLetsMeshSettings(MESHATSE_HOST)).toBe(true);
    expect(isLetsMeshSettings(MESHCORE_CA_HOST_PRIMARY)).toBe(true);
    expect(isLetsMeshSettings(MESHCORE_CA_HOST_BACKUP)).toBe(true);
    expect(isLetsMeshSettings(EASTMESH_HOST)).toBe(true);
    expect(isLetsMeshSettings(RFLAB_HOST)).toBe(true);
    expect(isLetsMeshSettings(CHIMESH_HOST)).toBe(true);
    expect(WAEV_HOST).toBe('mqtt.waev.app');
    expect(MESHATSE_HOST).toBe('meshcore-mqtt.meshat.se');
    expect(MESHCORE_CA_HOST_PRIMARY).toBe('mqtt1.meshcore.ca');
    expect(MESHCORE_CA_HOST_BACKUP).toBe('mqtt2.meshcore.ca');
    expect(EASTMESH_HOST).toBe('mqtt2.eastmesh.au');
    expect(RFLAB_HOST).toBe('mqtt.rflab.io');
    expect(CHIMESH_HOST).toBe('mqtt.chimesh.org');
  });

  it('migrateMeshmapperServerHost rewrites .cc to .net', () => {
    expect(migrateMeshmapperServerHost('mqtt.meshmapper.cc')).toBe(MESHMAPPER_HOST);
    expect(migrateMeshmapperServerHost(' mqtt.meshmapper.cc ')).toBe(MESHMAPPER_HOST);
    expect(migrateMeshmapperServerHost(MESHMAPPER_HOST)).toBe(MESHMAPPER_HOST);
    expect(migrateMeshmapperServerHost(LETSMESH_HOST_US)).toBe(LETSMESH_HOST_US);
  });

  it('letsMeshJwtAudience uses trimmed MQTT server hostname as aud', () => {
    expect(letsMeshJwtAudience(LETSMESH_HOST_US)).toBe(LETSMESH_HOST_US);
    expect(letsMeshJwtAudience(LETSMESH_HOST_EU)).toBe(LETSMESH_HOST_EU);
    expect(letsMeshJwtAudience(' mqtt.example.com ')).toBe('mqtt.example.com');
  });

  it.each([
    [WAEV_HOST],
    [MESHATSE_HOST],
    [MESHCORE_CA_HOST_PRIMARY],
    [MESHCORE_CA_HOST_BACKUP],
    [EASTMESH_HOST],
    [RFLAB_HOST],
    [CHIMESH_HOST],
  ])('letsMeshJwtAudience returns the broker host itself for %s', (host) => {
    expect(letsMeshJwtAudience(host)).toBe(host);
  });

  it.each([
    [LETSMESH_HOST_US, '/ws'],
    [LETSMESH_HOST_EU, '/ws'],
    [MESHMAPPER_HOST, '/ws'],
    [MESHMAPPER_HOST_LEGACY_CC, '/ws'],
    [WAEV_HOST, '/mqtt'],
    [MESHATSE_HOST, '/mqtt'],
    [MESHCORE_CA_HOST_PRIMARY, '/mqtt'],
    [MESHCORE_CA_HOST_BACKUP, '/mqtt'],
    [EASTMESH_HOST, '/mqtt'],
    [RFLAB_HOST, '/mqtt'],
    [CHIMESH_HOST, '/mqtt'],
  ])('deviceSigningWsPathForHost maps %s to %s', (host, wsPath) => {
    expect(deviceSigningWsPathForHost(host)).toBe(wsPath);
  });

  it('deviceSigningWsPathForHost returns null for unknown hosts', () => {
    expect(deviceSigningWsPathForHost('mqtt.example.com')).toBeNull();
  });

  it.each([[WAEV_HOST], [RFLAB_HOST], [CHIMESH_HOST]])(
    'generateLetsMeshAuthToken stamps aud to the connect host for %s',
    async (host) => {
      const identity = {
        public_key: sampleKeyPair.publicKey,
        private_key: sampleKeyPair.privateKey,
      };
      const { token } = await generateLetsMeshAuthToken(identity, host);
      const verified = await verifyAuthToken(token, sampleKeyPair.publicKey);
      expect(verified?.aud).toBe(host);
    },
  );

  it('generateLetsMeshAuthToken produces verifyAuthToken-valid tokens (full private key)', async () => {
    const identity = {
      public_key: sampleKeyPair.publicKey,
      private_key: sampleKeyPair.privateKey,
    };
    const { token, expiresAt } = await generateLetsMeshAuthToken(identity, LETSMESH_HOST_US);
    expect(typeof expiresAt).toBe('number');
    expect(expiresAt).toBeGreaterThan(Date.now());
    const verified = await verifyAuthToken(token, sampleKeyPair.publicKey);
    expect(verified).not.toBeNull();
    expect(verified?.publicKey.toUpperCase()).toBe(sampleKeyPair.publicKey.toUpperCase());
    expect(verified?.aud).toBe(LETSMESH_HOST_US);
  });

  it('generateLetsMeshAuthToken works with 32-byte seed + public key (NaCl-style)', async () => {
    const seedOnly = sampleKeyPair.privateKey.slice(0, 64);
    const identity = {
      public_key: sampleKeyPair.publicKey,
      private_key: seedOnly,
    };
    const { token, expiresAt } = await generateLetsMeshAuthToken(identity, LETSMESH_HOST_EU);
    expect(typeof expiresAt).toBe('number');
    expect(expiresAt).toBeGreaterThan(Date.now());
    const verified = await verifyAuthToken(token, sampleKeyPair.publicKey);
    expect(verified).not.toBeNull();
    expect(verified?.aud).toBe(LETSMESH_HOST_EU);
  });

  it('tryPersistMeshcoreIdentityFromRadioExport stores NaCl-style seed for JWT path', async () => {
    const pub = Uint8Array.from(
      sampleKeyPair.publicKey.match(/.{2}/g)!.map((byte) => parseInt(byte, 16)),
    );
    const seedHex = sampleKeyPair.privateKey.slice(0, 64);
    const priv = Uint8Array.from(seedHex.match(/.{2}/g)!.map((byte) => parseInt(byte, 16)));
    expect(await tryPersistMeshcoreIdentityFromRadioExport(pub, priv)).toBe(true);
    const id = readMeshcoreIdentity();
    expect(Array.isArray(id?.public_key)).toBe(true);
    expect((id?.public_key as number[]).length).toBe(MESHCORE_PUBLIC_KEY_LENGTH);
    expect(id?.private_key).toBeUndefined();
    expect(localStorage.getItem(MESHCORE_IDENTITY_STORAGE_KEY)).not.toContain('private_key');
    const full = await readMeshcoreIdentityAsync();
    expect(Array.isArray(full?.private_key)).toBe(true);
    expect((full?.private_key as number[]).length).toBe(MESHCORE_PUBLIC_KEY_LENGTH);
    localStorage.removeItem(MESHCORE_IDENTITY_STORAGE_KEY);
    localStorage.removeItem(MESHCORE_ENC_PK_KEY);
  });

  it('tryPersistMeshcoreIdentityFromRadioExport persists full 64-byte private key', async () => {
    const pub = Uint8Array.from(
      sampleKeyPair.publicKey.match(/.{2}/g)!.map((byte) => parseInt(byte, 16)),
    );
    const priv = Uint8Array.from(
      sampleKeyPair.privateKey.match(/.{2}/g)!.map((byte) => parseInt(byte, 16)),
    );
    expect(await tryPersistMeshcoreIdentityFromRadioExport(pub, priv)).toBe(true);
    expect(readMeshcoreIdentity()?.private_key).toBeUndefined();
    expect(((await readMeshcoreIdentityAsync())?.private_key as number[]).length).toBe(64);
    localStorage.removeItem(MESHCORE_IDENTITY_STORAGE_KEY);
    localStorage.removeItem(MESHCORE_ENC_PK_KEY);
  });

  it('tryPersistMeshcoreIdentityFromRadioExport rejects synthetic placeholder pubkey', async () => {
    const hex = meshcoreSyntheticPlaceholderPubKeyHex(0xabc);
    const pub = Uint8Array.from(hex.match(/.{2}/g)!.map((b) => parseInt(b, 16)));
    const priv = new Uint8Array(32).fill(1);
    expect(await tryPersistMeshcoreIdentityFromRadioExport(pub, priv)).toBe(false);
    expect(localStorage.getItem(MESHCORE_IDENTITY_STORAGE_KEY)).toBeNull();
  });

  it('tryPersistMeshcoreIdentityFromRadioExport rejects invalid private length', async () => {
    const pub = Uint8Array.from(
      sampleKeyPair.publicKey.match(/.{2}/g)!.map((byte) => parseInt(byte, 16)),
    );
    const priv = new Uint8Array(16);
    expect(await tryPersistMeshcoreIdentityFromRadioExport(pub, priv)).toBe(false);
  });

  it('tryPersistMeshcoreIdentityFromRadioExport logs and returns false when secure storage throws', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const persist = vi.mocked(window.electronAPI.secureSecrets.set);
    persist.mockRejectedValueOnce(new Error('secure store failed'));
    const pub = Uint8Array.from(
      sampleKeyPair.publicKey.match(/.{2}/g)!.map((byte) => parseInt(byte, 16)),
    );
    const priv = Uint8Array.from(
      sampleKeyPair.privateKey.match(/.{2}/g)!.map((byte) => parseInt(byte, 16)),
    );
    expect(await tryPersistMeshcoreIdentityFromRadioExport(pub, priv)).toBe(false);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('[letsMeshJwt] tryPersistMeshcoreIdentityFromRadioExport failed'),
    );
    expect(warnSpy.mock.calls[0]?.[0]).toContain('secure store failed');
    warnSpy.mockRestore();
  });

  it('restores the prior private key when public metadata persistence fails', async () => {
    const pubA = Uint8Array.from(
      sampleKeyPair.publicKey.match(/.{2}/g)!.map((byte) => parseInt(byte, 16)),
    );
    const privA = Uint8Array.from(
      sampleKeyPair.privateKey.match(/.{2}/g)!.map((byte) => parseInt(byte, 16)),
    );
    expect(await tryPersistMeshcoreIdentityFromRadioExport(pubA, privA)).toBe(true);
    const previousSecret = getCachedSecureSecret(MESHCORE_IDENTITY_SECRET_KEY);
    const previousMetadata = localStorage.getItem(MESHCORE_IDENTITY_STORAGE_KEY);
    const pubB = Uint8Array.from(pubA);
    pubB[0] = (pubB[0] + 1) & 0xff;
    const privB = Uint8Array.from(privA);
    privB[0] = (privB[0] + 1) & 0xff;
    const originalSet = localStorage.setItem.bind(localStorage);
    let failMetadata = true;
    const setItem = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
      if (key === MESHCORE_IDENTITY_STORAGE_KEY && failMetadata) {
        failMetadata = false;
        throw new Error('metadata write failed');
      }
      originalSet(key, value);
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    expect(await tryPersistMeshcoreIdentityFromRadioExport(pubB, privB)).toBe(false);

    expect(failMetadata).toBe(false);
    setItem.mockRestore();
    warn.mockRestore();
    expect(getCachedSecureSecret(MESHCORE_IDENTITY_SECRET_KEY)).toBe(previousSecret);
    expect(localStorage.getItem(MESHCORE_IDENTITY_STORAGE_KEY)).toBe(previousMetadata);
  });

  it('tryPersistMeshcorePublicKeyFromRadio stores public key only', async () => {
    const pub = Uint8Array.from(
      sampleKeyPair.publicKey.match(/.{2}/g)!.map((byte) => parseInt(byte, 16)),
    );
    expect(await tryPersistMeshcorePublicKeyFromRadio(pub)).toBe(true);
    const id = readMeshcoreIdentity();
    expect((id?.public_key as number[]).length).toBe(MESHCORE_PUBLIC_KEY_LENGTH);
    expect(id?.private_key).toBeUndefined();
    localStorage.removeItem(MESHCORE_IDENTITY_STORAGE_KEY);
  });

  it('tryPersistMeshcorePublicKeyFromRadio clears stale private key when pubkey changes', async () => {
    const pubA = Uint8Array.from(
      sampleKeyPair.publicKey.match(/.{2}/g)!.map((byte) => parseInt(byte, 16)),
    );
    const priv = Uint8Array.from(
      sampleKeyPair.privateKey.match(/.{2}/g)!.map((byte) => parseInt(byte, 16)),
    );
    expect(await tryPersistMeshcoreIdentityFromRadioExport(pubA, priv)).toBe(true);
    expect(meshcoreIdentityHasPrivateKey()).toBe(true);

    const pubB = Uint8Array.from(pubA);
    pubB[0] = (pubB[0] + 1) & 0xff;
    expect(await tryPersistMeshcorePublicKeyFromRadio(pubB)).toBe(true);
    expect(meshcoreIdentityHasPrivateKey()).toBe(false);
    localStorage.removeItem(MESHCORE_IDENTITY_STORAGE_KEY);
    localStorage.removeItem(MESHCORE_ENC_PK_KEY);
  });

  it('tryPersistMeshcorePublicKeyFromRadio leaves private key intact when metadata write fails', async () => {
    const pubA = Uint8Array.from(
      sampleKeyPair.publicKey.match(/.{2}/g)!.map((byte) => parseInt(byte, 16)),
    );
    const priv = Uint8Array.from(
      sampleKeyPair.privateKey.match(/.{2}/g)!.map((byte) => parseInt(byte, 16)),
    );
    expect(await tryPersistMeshcoreIdentityFromRadioExport(pubA, priv)).toBe(true);
    const previousSecret = getCachedSecureSecret(MESHCORE_IDENTITY_SECRET_KEY);
    const previousMetadata = localStorage.getItem(MESHCORE_IDENTITY_STORAGE_KEY);
    const pubB = Uint8Array.from(pubA);
    pubB[0] = (pubB[0] + 1) & 0xff;
    const originalSet = localStorage.setItem.bind(localStorage);
    let failMetadata = true;
    const setItem = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
      if (key === MESHCORE_IDENTITY_STORAGE_KEY && failMetadata) {
        failMetadata = false;
        throw new Error('metadata write failed');
      }
      originalSet(key, value);
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    expect(await tryPersistMeshcorePublicKeyFromRadio(pubB)).toBe(false);

    expect(failMetadata).toBe(false);
    setItem.mockRestore();
    warn.mockRestore();
    // Metadata is written before private retirement, so a failed write never touches the secret.
    expect(getCachedSecureSecret(MESHCORE_IDENTITY_SECRET_KEY)).toBe(previousSecret);
    expect(localStorage.getItem(MESHCORE_IDENTITY_STORAGE_KEY)).toBe(previousMetadata);
    expect(meshcoreIdentityHasPrivateKey()).toBe(true);
  });

  it('tryPersistMeshcorePublicKeyFromRadio rejects synthetic placeholder pubkey', async () => {
    const hex = meshcoreSyntheticPlaceholderPubKeyHex(0xabc);
    const pub = Uint8Array.from(hex.match(/.{2}/g)!.map((b) => parseInt(b, 16)));
    expect(await tryPersistMeshcorePublicKeyFromRadio(pub)).toBe(false);
    expect(localStorage.getItem(MESHCORE_IDENTITY_STORAGE_KEY)).toBeNull();
  });

  it('meshcorePublicKeyBytesFromUnknown accepts number[], 64-hex, and base64', () => {
    const fromHex = meshcorePublicKeyBytesFromUnknown(sampleKeyPair.publicKey);
    expect(fromHex).not.toBeNull();
    expect(fromHex!.length).toBe(MESHCORE_PUBLIC_KEY_LENGTH);
    const asNumbers = Array.from(fromHex!);
    expect(meshcorePublicKeyBytesFromUnknown(asNumbers)).toEqual(fromHex);
    const b64 = btoa(String.fromCharCode(...asNumbers));
    expect(meshcorePublicKeyBytesFromUnknown(b64)).toEqual(fromHex);
    expect(meshcorePublicKeyBytesFromUnknown('not-a-key')).toBeNull();
  });
});
