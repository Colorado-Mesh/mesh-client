import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  bindMeshcoreRoomCredentialPublicKey,
  getMeshcoreRoomCredential,
  meshcoreRoomCredentialMatchesPubKey,
  meshcoreRoomHasSavedGuestCredential,
  meshcoreRoomMayUseUnboundSavedCredential,
  meshcoreRoomNormalizeTrustedPubKeyHex,
  setMeshcoreRoomCredential,
  subscribeMeshcoreRoomCredentialChanges,
} from './meshcoreRoomCredentialStorage';
import {
  getCachedSecureSecret,
  meshcoreRoomSecretKey,
  resetSecureSecretCacheForTests,
  setSecureSecret,
} from './secureSecretStorage';

describe('meshcoreRoomCredentialStorage', () => {
  beforeEach(() => {
    localStorage.clear();
    resetSecureSecretCacheForTests();
  });

  it('persists guest and admin passwords per room node', async () => {
    await setMeshcoreRoomCredential(0x1001, {
      guestPassword: 'hello',
      adminPassword: 'secret',
    });
    const cred = getMeshcoreRoomCredential(0x1001);
    expect(cred?.guestPassword).toBe('hello');
    expect(cred?.adminPassword).toBe('secret');
    expect(getCachedSecureSecret(meshcoreRoomSecretKey(0x1001))).toContain('secret');
    expect(localStorage.length).toBe(0);
  });

  it('persists the full room public key binding', async () => {
    const publicKeyHex = 'ab'.repeat(32);
    await setMeshcoreRoomCredential(0x3001, { guestPassword: 'hello', publicKeyHex });
    const cred = getMeshcoreRoomCredential(0x3001);
    expect(cred).toEqual({ guestPassword: 'hello', publicKeyHex });
    expect(meshcoreRoomCredentialMatchesPubKey(cred, new Uint8Array(32).fill(0xab))).toBe(true);
    expect(meshcoreRoomCredentialMatchesPubKey(cred, new Uint8Array(32))).toBe(false);
  });

  it('normalizes trusted pubkey hex and rejects synthetic/malformed', () => {
    expect(meshcoreRoomNormalizeTrustedPubKeyHex('AB'.repeat(32))).toBe('ab'.repeat(32));
    expect(meshcoreRoomNormalizeTrustedPubKeyHex('not-a-key')).toBeUndefined();
    // Chat-stub placeholder keys start with the "MCHT" marker (4d434854).
    const synthetic = `4d434854${'00'.repeat(28)}`;
    expect(meshcoreRoomNormalizeTrustedPubKeyHex(synthetic)).toBeUndefined();
  });

  it('allows unbound saved credentials only when every trusted key matches the live key', () => {
    const live = new Uint8Array(32).fill(0xab);
    const matching = 'ab'.repeat(32);
    const other = 'cd'.repeat(32);
    expect(meshcoreRoomMayUseUnboundSavedCredential(live, [matching])).toBe(true);
    expect(meshcoreRoomMayUseUnboundSavedCredential(live, [matching, matching])).toBe(true);
    expect(meshcoreRoomMayUseUnboundSavedCredential(live, [matching, undefined])).toBe(true);
    expect(meshcoreRoomMayUseUnboundSavedCredential(live, [])).toBe(false);
    expect(meshcoreRoomMayUseUnboundSavedCredential(live, [undefined, null])).toBe(false);
    expect(meshcoreRoomMayUseUnboundSavedCredential(live, [matching, other])).toBe(false);
    expect(meshcoreRoomMayUseUnboundSavedCredential(live, [other])).toBe(false);
    expect(meshcoreRoomMayUseUnboundSavedCredential(new Uint8Array(16), [matching])).toBe(false);
  });

  it('binds a public key onto an existing unbound credential after saved login', async () => {
    await setMeshcoreRoomCredential(0x3003, { guestPassword: 'hello', adminPassword: 'ops' });
    expect(await bindMeshcoreRoomCredentialPublicKey(0x3003, 'AB'.repeat(32))).toBe(true);
    expect(getMeshcoreRoomCredential(0x3003)).toEqual({
      guestPassword: 'hello',
      adminPassword: 'ops',
      publicKeyHex: 'ab'.repeat(32),
    });
    expect(await bindMeshcoreRoomCredentialPublicKey(0x3003, 'ab'.repeat(32))).toBe(false);
  });

  it('drops a malformed public key binding instead of trusting it', async () => {
    await setSecureSecret(
      meshcoreRoomSecretKey(0x3002),
      JSON.stringify({ guestPassword: 'hello', publicKeyHex: 'not-a-key' }),
    );
    expect(getMeshcoreRoomCredential(0x3002)).toEqual({ guestPassword: 'hello' });
    expect(
      meshcoreRoomCredentialMatchesPubKey(getMeshcoreRoomCredential(0x3002), new Uint8Array(32)),
    ).toBe(false);
  });

  it('persists admin-only credentials without guest password', async () => {
    await setMeshcoreRoomCredential(0x1003, { guestPassword: '', adminPassword: 'admin-only' });
    expect(getMeshcoreRoomCredential(0x1003)).toEqual({
      guestPassword: '',
      adminPassword: 'admin-only',
    });
  });

  it('preserves guest when updating admin password', async () => {
    await setMeshcoreRoomCredential(0x1004, {
      guestPassword: 'hello',
      adminPassword: 'a',
    });
    await setMeshcoreRoomCredential(0x1004, {
      guestPassword: 'hello',
      adminPassword: 'b',
    });
    expect(getMeshcoreRoomCredential(0x1004)).toEqual({
      guestPassword: 'hello',
      adminPassword: 'b',
    });
  });

  it('persists remembered blank guest password', async () => {
    await setMeshcoreRoomCredential(0x1005, { guestPassword: '', adminPassword: '' });
    expect(getMeshcoreRoomCredential(0x1005)).toEqual({ guestPassword: '' });
  });

  it('reads explicit empty guestPassword from secure storage', async () => {
    await setSecureSecret(meshcoreRoomSecretKey(0x2003), JSON.stringify({ guestPassword: '' }));
    expect(getMeshcoreRoomCredential(0x2003)).toEqual({ guestPassword: '' });
  });

  it('rejects empty objects without guestPassword or adminPassword', async () => {
    await setSecureSecret(meshcoreRoomSecretKey(0x2004), JSON.stringify({}));
    expect(getMeshcoreRoomCredential(0x2004)).toBeUndefined();
  });

  it('clears credential when set to null', async () => {
    await setMeshcoreRoomCredential(0x1002, { guestPassword: 'hello' });
    await setMeshcoreRoomCredential(0x1002, null);
    expect(getMeshcoreRoomCredential(0x1002)).toBeUndefined();
  });

  it('meshcoreRoomHasSavedGuestCredential requires the guestPassword key', async () => {
    await setMeshcoreRoomCredential(0x1010, { guestPassword: '' });
    expect(meshcoreRoomHasSavedGuestCredential(0x1010)).toBe(true);
    await setMeshcoreRoomCredential(0x1011, { adminPassword: 'ops' });
    expect(meshcoreRoomHasSavedGuestCredential(0x1011)).toBe(false);
  });

  it('notifies subscribers when credentials are set or cleared', async () => {
    const cb = vi.fn();
    const unsub = subscribeMeshcoreRoomCredentialChanges(cb);
    await setMeshcoreRoomCredential(0x1012, { guestPassword: 'hello' });
    expect(cb).toHaveBeenCalledTimes(1);
    await setMeshcoreRoomCredential(0x1012, null);
    expect(cb).toHaveBeenCalledTimes(2);
    unsub();
    await setMeshcoreRoomCredential(0x1012, { guestPassword: 'again' });
    expect(cb).toHaveBeenCalledTimes(2);
  });

  it('rejects legacy empty password objects', async () => {
    await setSecureSecret(meshcoreRoomSecretKey(0x2001), JSON.stringify({ password: '' }));
    expect(getMeshcoreRoomCredential(0x2001)).toBeUndefined();
  });

  it('preserves adminPassword when falling back to legacy password field', async () => {
    await setSecureSecret(
      meshcoreRoomSecretKey(0x2002),
      JSON.stringify({ password: 'guest', adminPassword: 'admin' }),
    );
    expect(getMeshcoreRoomCredential(0x2002)).toEqual({
      guestPassword: 'guest',
      adminPassword: 'admin',
    });
  });
});
