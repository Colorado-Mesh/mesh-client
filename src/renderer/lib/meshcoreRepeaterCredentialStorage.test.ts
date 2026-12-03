// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';

import {
  getMeshcoreRepeaterCredential,
  listMeshcoreRepeaterCredentialNodeIds,
  patchMeshcoreRepeaterCredential,
  readMeshcoreRepeaterCredentialMap,
  setMeshcoreRepeaterCredential,
  setMeshcoreRepeaterReadOnlyPassword,
} from './meshcoreRepeaterCredentialStorage';
import {
  getCachedSecureSecret,
  meshcoreRepeaterSecretKey,
  resetSecureSecretCacheForTests,
} from './secureSecretStorage';

describe('meshcoreRepeaterCredentialStorage', () => {
  beforeEach(() => {
    localStorage.clear();
    resetSecureSecretCacheForTests();
  });

  it('persists admin password per repeater node', async () => {
    await setMeshcoreRepeaterCredential(0x1001, { password: 'secret' });
    const cred = getMeshcoreRepeaterCredential(0x1001);
    expect(cred?.password).toBe('secret');
    expect(getCachedSecureSecret(meshcoreRepeaterSecretKey(0x1001))).toContain('secret');
    expect(localStorage.length).toBe(0);
  });

  it('clears credential when set to null', async () => {
    await setMeshcoreRepeaterCredential(0x1002, { password: 'hello' });
    await setMeshcoreRepeaterCredential(0x1002, null);
    expect(getMeshcoreRepeaterCredential(0x1002)).toBeUndefined();
  });

  it('lists stored node ids and reads map', async () => {
    await setMeshcoreRepeaterCredential(0x10, { password: 'a' });
    await setMeshcoreRepeaterCredential(0x20, { password: 'b' });
    expect(listMeshcoreRepeaterCredentialNodeIds().sort((a, b) => a - b)).toEqual([0x10, 0x20]);
    expect(readMeshcoreRepeaterCredentialMap().get(0x10)?.password).toBe('a');
  });

  it('keeps the v1.19 read-only password beside the admin password', async () => {
    await setMeshcoreRepeaterCredential(0x30, { password: 'admin' });
    await setMeshcoreRepeaterReadOnlyPassword(0x30, 'ro-secret');
    expect(getMeshcoreRepeaterCredential(0x30)).toEqual({
      password: 'admin',
      readOnlyPassword: 'ro-secret',
    });
  });

  it('stores a read-only-only credential and keeps it when a later admin password is patched', async () => {
    await setMeshcoreRepeaterReadOnlyPassword(0x31, 'ro-secret');
    expect(getMeshcoreRepeaterCredential(0x31)?.password).toBe('');
    await patchMeshcoreRepeaterCredential(0x31, { password: 'admin' });
    expect(getMeshcoreRepeaterCredential(0x31)).toEqual({
      password: 'admin',
      readOnlyPassword: 'ro-secret',
    });
  });

  it('clears only the read-only password when set blank', async () => {
    await setMeshcoreRepeaterCredential(0x32, { password: 'admin' });
    await setMeshcoreRepeaterReadOnlyPassword(0x32, 'ro-secret');
    await setMeshcoreRepeaterReadOnlyPassword(0x32, '');
    expect(getMeshcoreRepeaterCredential(0x32)).toEqual({ password: 'admin' });
    await patchMeshcoreRepeaterCredential(0x32, { password: '' });
    expect(getMeshcoreRepeaterCredential(0x32)).toBeUndefined();
  });
});
