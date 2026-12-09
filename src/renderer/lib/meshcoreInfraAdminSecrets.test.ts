// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { bytesToHex } from '@/shared/hexBytes';

import {
  clearMeshcorePubKeyRegistry,
  registerMeshcorePubKey,
} from './meshcore/meshcorePubKeyRegistry';
import {
  clearAllRoomEphemeralAdminPasswords,
  forgetAdminPassword,
  hasResolvableAdminPassword,
  listSavedAdminPasswords,
  resolveRoomAdminPassword,
  setAdminPassword,
} from './meshcoreInfraAdminSecrets';
import {
  getMeshcoreRepeaterCredential,
  setMeshcoreRepeaterCredential,
} from './meshcoreRepeaterCredentialStorage';
import { clearAllMeshcoreRepeaterEphemeralPasswords } from './meshcoreRepeaterSession';
import {
  getMeshcoreRoomCredential,
  setMeshcoreRoomCredential,
} from './meshcoreRoomCredentialStorage';
import { getMeshcoreRoomSyncConfig, setMeshcoreRoomSyncConfig } from './meshcoreRoomSyncStorage';
import { listCachedSecureSecretKeys } from './secureSecretStorage';

describe('meshcoreInfraAdminSecrets', () => {
  beforeEach(() => {
    localStorage.clear();
    clearMeshcorePubKeyRegistry();
    clearAllMeshcoreRepeaterEphemeralPasswords();
    clearAllRoomEphemeralAdminPasswords();
    vi.mocked(window.electronAPI.appSettings.set).mockClear();
  });

  it('persists repeater admin only under repeater credential prefix', async () => {
    await setAdminPassword(0x10, 'Repeater', 'rep-secret', { persist: true });
    expect(getMeshcoreRepeaterCredential(0x10)?.password).toBe('rep-secret');
    expect(getMeshcoreRoomCredential(0x10)).toBeUndefined();
    expect(listCachedSecureSecretKeys()).toContain('meshcore:repeater:16');
    expect(listCachedSecureSecretKeys()).not.toContain('meshcore:room:16');
    expect(JSON.stringify(localStorage)).not.toContain('rep-secret');
  });

  it('persists room admin only under room credential prefix', async () => {
    await setAdminPassword(0x20, 'Room', 'room-admin', { persist: true });
    expect(getMeshcoreRoomCredential(0x20)?.adminPassword).toBe('room-admin');
    expect(getMeshcoreRepeaterCredential(0x20)).toBeUndefined();
    expect(listCachedSecureSecretKeys()).toContain('meshcore:room:32');
    expect(listCachedSecureSecretKeys()).not.toContain('meshcore:repeater:32');
    expect(JSON.stringify(localStorage)).not.toContain('room-admin');
  });

  it('room setAdminPassword does not invent a guest password when none was saved', async () => {
    await setAdminPassword(0x21, 'Room', 'room-admin', { persist: true });
    expect(getMeshcoreRoomCredential(0x21)).toEqual({ adminPassword: 'room-admin' });
    await setMeshcoreRoomCredential(0x23, { adminPassword: 'old' });
    await setAdminPassword(0x23, 'Room', 'new-admin', { persist: true });
    expect(getMeshcoreRoomCredential(0x23)).toEqual({ adminPassword: 'new-admin' });
  });

  it('room setAdminPassword keeps an intentional blank guest password', async () => {
    await setMeshcoreRoomCredential(0x24, { guestPassword: '', adminPassword: 'old' });
    await setAdminPassword(0x24, 'Room', 'new-admin', { persist: true });
    expect(getMeshcoreRoomCredential(0x24)).toEqual({
      guestPassword: '',
      adminPassword: 'new-admin',
    });
  });

  it('room setAdminPassword keeps guest and sync/auto-login when patching admin', async () => {
    await setMeshcoreRoomCredential(0x30, {
      guestPassword: 'hello',
      adminPassword: 'old',
    });
    await setMeshcoreRoomSyncConfig(0x30, {
      enabled: true,
      intervalMinutes: 60,
      autoLoginOnConnect: true,
    });
    await setAdminPassword(0x30, 'Room', 'new-admin', { persist: true });
    expect(getMeshcoreRoomCredential(0x30)).toEqual({
      guestPassword: 'hello',
      adminPassword: 'new-admin',
    });
    expect(getMeshcoreRoomSyncConfig(0x30)).toMatchObject({
      enabled: true,
      autoLoginOnConnect: true,
    });
  });

  it('room forgetAdmin clears adminPassword and keeps guest + sync', async () => {
    await setMeshcoreRoomCredential(0x31, {
      guestPassword: 'hello',
      adminPassword: 'admin',
    });
    await setMeshcoreRoomSyncConfig(0x31, {
      enabled: true,
      intervalMinutes: 120,
      autoLoginOnConnect: true,
    });
    await forgetAdminPassword(0x31, 'Room');
    expect(getMeshcoreRoomCredential(0x31)).toEqual({ guestPassword: 'hello' });
    expect(getMeshcoreRoomSyncConfig(0x31)).toMatchObject({
      enabled: true,
      autoLoginOnConnect: true,
    });
  });

  it('room forgetAdmin keeps remembered blank guest password', async () => {
    await setMeshcoreRoomCredential(0x32, {
      guestPassword: '',
      adminPassword: 'admin',
    });
    await forgetAdminPassword(0x32, 'Room');
    expect(getMeshcoreRoomCredential(0x32)).toEqual({ guestPassword: '' });
  });

  it('hasResolvableAdminPassword is true for persisted room admin without BBS session', async () => {
    expect(hasResolvableAdminPassword(0x40, 'Room')).toBe(false);
    await setAdminPassword(0x40, 'Room', 'admin', { persist: true });
    expect(hasResolvableAdminPassword(0x40, 'Room')).toBe(true);
  });

  it('listSavedAdminPasswords returns mixed kinds', async () => {
    await setMeshcoreRepeaterCredential(0x11, { password: 'a' });
    await setMeshcoreRoomCredential(0x22, { guestPassword: 'g', adminPassword: 'b' });
    await setMeshcoreRoomCredential(0x33, { guestPassword: 'guest-only' });
    expect(listSavedAdminPasswords()).toEqual([
      { nodeId: 0x11, kind: 'Repeater' },
      { nodeId: 0x22, kind: 'Room' },
    ]);
  });

  it('setAdminPassword binds a newly saved room admin to the room key', async () => {
    const pubKey = new Uint8Array(32).fill(0xab);
    registerMeshcorePubKey(0x41, pubKey);
    await setAdminPassword(0x41, 'Room', 'bound-admin', { persist: true });
    expect(getMeshcoreRoomCredential(0x41)).toMatchObject({
      adminPassword: 'bound-admin',
      publicKeyHex: bytesToHex(pubKey).toLowerCase(),
    });
    expect(resolveRoomAdminPassword(0x41, undefined, { pubKey })).toBe('bound-admin');
  });

  it('resolveRoomAdminPassword prefers session then ephemeral then bound persisted', async () => {
    const pubKey = new Uint8Array(32).fill(0xab);
    await setMeshcoreRoomCredential(0x50, {
      adminPassword: 'persisted',
      publicKeyHex: bytesToHex(pubKey).toLowerCase(),
    });
    expect(resolveRoomAdminPassword(0x50, undefined, { pubKey })).toBe('persisted');
    expect(resolveRoomAdminPassword(0x50, 'session')).toBe('session');
    await setAdminPassword(0x50, 'Room', 'ephemeral', { persist: false });
    expect(resolveRoomAdminPassword(0x50, undefined, { pubKey })).toBe('ephemeral');
  });

  it('resolveRoomAdminPassword rejects unbound and mismatched saved admin', async () => {
    await setMeshcoreRoomCredential(0x51, { adminPassword: 'legacy' });
    expect(resolveRoomAdminPassword(0x51)).toBe('');
    await setMeshcoreRoomCredential(0x52, {
      adminPassword: 'other-key',
      publicKeyHex: '11'.repeat(32),
    });
    expect(resolveRoomAdminPassword(0x52, undefined, { pubKey: new Uint8Array(32) })).toBe('');
  });
});
