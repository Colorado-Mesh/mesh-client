import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  MESHCORE_ROOM_DEFAULT_GUEST_PASSWORD,
  MESHCORE_ROOM_LOGIN_ABORT_MESSAGE,
  MESHCORE_ROOM_LOGIN_NO_ROUTE_MESSAGE,
  MESHCORE_ROOM_PERM_READ_ONLY,
  meshcoreAbortablePromise,
  meshcoreApplyRoomSession,
  meshcoreBeginRoomLoginOperation,
  meshcoreCancelRoomLogin,
  meshcoreClearAllRoomSessions,
  meshcoreEndRoomLoginOperation,
  meshcoreGetRoomSession,
  meshcoreIsRoomLoggedIn,
  meshcoreIsRoomLoginAbortError,
  meshcoreLoggedInRoomSessions,
  meshcoreRoomCanPost,
  meshcoreRoomCliRequiresAdmin,
  meshcoreRoomEffectiveGuestPassword,
  meshcoreRoomLogin,
  meshcoreRoomLoginErrorIsAuthFailure,
  meshcoreRoomLoginErrorIsNoRoute,
  meshcoreRoomLoginFailureMessage,
  meshcoreRoomLogout,
  meshcoreRoomTryAdminLogin,
  meshcoreRoomTryEnsureCanPost,
  meshcoreRoomTryRelogin,
  meshcoreSyncRoomSessionMirror,
  meshcoreTryRemoteServerLogin,
} from './meshcoreRoomSession';

vi.mock('./meshcoreRoomLoginRpc', () => ({
  MESHCORE_ROOM_LOGIN_ABORT_MESSAGE: 'Room login cancelled',
  MESHCORE_ROOM_LOGIN_REJECTED_MESSAGE: 'room login rejected (wrong password or ACL denied)',
  runMeshcoreRoomLogin: vi.fn(),
}));

vi.mock('./meshcoreRoomLogoutRpc', () => ({
  runMeshcoreRoomLogout: vi.fn(),
}));

import {
  MESHCORE_RADIO_ERR_NOT_FOUND,
  MESHCORE_RADIO_ERR_TABLE_FULL,
  MeshcoreRadioRejectedError,
} from './meshcoreRadioErr';
import { MESHCORE_ROOM_LOGIN_REJECTED_MESSAGE, runMeshcoreRoomLogin } from './meshcoreRoomLoginRpc';
import { runMeshcoreRoomLogout } from './meshcoreRoomLogoutRpc';

const mockRunMeshcoreRoomLogin = vi.mocked(runMeshcoreRoomLogin);
const mockRunMeshcoreRoomLogout = vi.mocked(runMeshcoreRoomLogout);
/** `new Uint8Array(32)` used by these tests. */
const ZERO_PUBKEY_HEX = '00'.repeat(32);

describe('meshcoreRoomSession', () => {
  afterEach(() => {
    vi.useRealTimers();
    mockRunMeshcoreRoomLogin.mockClear();
    mockRunMeshcoreRoomLogout.mockClear();
    meshcoreClearAllRoomSessions();
  });

  it('mirrors a pop-out login set without keeping passwords', () => {
    meshcoreApplyRoomSession(0xabc, {
      guestPassword: 'hello',
      adminPassword: 'secret',
      role: 'readwrite',
    });
    expect(meshcoreLoggedInRoomSessions()).toEqual([{ nodeId: 0xabc, role: 'readwrite' }]);
    meshcoreClearAllRoomSessions();
    expect(meshcoreSyncRoomSessionMirror(meshcoreLoggedInRoomSessions())).toBe(false);
    expect(
      meshcoreSyncRoomSessionMirror([
        { nodeId: 0xabc, role: 'readwrite' },
        { nodeId: 0xdef, role: 'readonly' },
      ]),
    ).toBe(true);
    expect(meshcoreIsRoomLoggedIn(0xabc)).toBe(true);
    expect(meshcoreRoomCanPost(0xabc)).toBe(true);
    expect(meshcoreRoomCanPost(0xdef)).toBe(false);
    expect(meshcoreGetRoomSession(0xabc)?.guestPassword).toBe('');
    expect(meshcoreSyncRoomSessionMirror([{ nodeId: 0xdef, role: 'readonly' }])).toBe(true);
    expect(meshcoreIsRoomLoggedIn(0xabc)).toBe(false);
    expect(meshcoreIsRoomLoggedIn(0xdef)).toBe(true);
  });

  it('tracks read-only session and blocks posting', () => {
    meshcoreClearAllRoomSessions();
    meshcoreApplyRoomSession(0xabc, {
      guestPassword: '',
      adminPassword: '',
      role: 'readonly',
    });
    expect(meshcoreIsRoomLoggedIn(0xabc)).toBe(true);
    expect(meshcoreRoomCanPost(0xabc)).toBe(false);
  });

  it('meshcoreRoomEffectiveGuestPassword trims without substituting hello', () => {
    expect(meshcoreRoomEffectiveGuestPassword('')).toBe('');
    expect(meshcoreRoomEffectiveGuestPassword('  ')).toBe('');
    expect(meshcoreRoomEffectiveGuestPassword('  secret  ')).toBe('secret');
    expect(meshcoreRoomEffectiveGuestPassword(MESHCORE_ROOM_DEFAULT_GUEST_PASSWORD)).toBe('hello');
  });

  it('meshcoreRoomLoginFailureMessage distinguishes blank vs hello guest', () => {
    const rejected = new Error('room login rejected (wrong password or ACL denied)');
    expect(meshcoreRoomLoginFailureMessage(rejected, '')).toEqual({
      key: 'meshcore.errors.roomLogin.rejectedBlankGuest',
    });
    expect(meshcoreRoomLoginFailureMessage(rejected, 'hello')).toEqual({
      key: 'meshcore.errors.roomLogin.rejectedDefaultGuest',
    });
    expect(meshcoreRoomLoginFailureMessage(rejected, 'other')).toEqual({
      key: 'meshcore.errors.roomLogin.rejectedCheckPassword',
    });
  });

  it('allows posting for readwrite session', () => {
    meshcoreClearAllRoomSessions();
    meshcoreApplyRoomSession(0xabc, {
      guestPassword: 'hello',
      adminPassword: '',
      role: 'readwrite',
    });
    expect(meshcoreRoomCanPost(0xabc)).toBe(true);
  });

  it('login stores session on success', async () => {
    meshcoreClearAllRoomSessions();
    mockRunMeshcoreRoomLogin.mockResolvedValue({ permissions: 2 });
    const conn = {
      on: vi.fn(),
      off: vi.fn(),
      once: vi.fn(),
      sendToRadioFrame: vi.fn(),
    };
    const pubKey = new Uint8Array(32);
    await meshcoreRoomLogin(conn, 42, pubKey, 'hello', {
      guestPassword: 'hello',
      adminPassword: '',
    });
    expect(meshcoreIsRoomLoggedIn(42)).toBe(true);
    expect(meshcoreRoomCanPost(42)).toBe(true);
  });

  it('login maps legacy reserved=0 (non-guest) to read-write when ACL byte absent', async () => {
    meshcoreClearAllRoomSessions();
    // Companion data[6]: 0 = not guest (read-write or read-only ACL); without permissions, treat as RW.
    mockRunMeshcoreRoomLogin.mockResolvedValue({ reserved: 0 });
    const conn = {
      on: vi.fn(),
      off: vi.fn(),
      once: vi.fn(),
      sendToRadioFrame: vi.fn(),
    };
    const pubKey = new Uint8Array(32);
    await meshcoreRoomLogin(conn, 42, pubKey, 'hello', {
      guestPassword: 'hello',
      adminPassword: '',
    });
    expect(meshcoreGetRoomSession(42)?.role).toBe('readwrite');
    expect(meshcoreRoomCanPost(42)).toBe(true);
  });

  it('login maps legacy reserved=2 (guest hint) to read-only when ACL byte absent', async () => {
    meshcoreClearAllRoomSessions();
    mockRunMeshcoreRoomLogin.mockResolvedValue({ reserved: 2 });
    const conn = {
      on: vi.fn(),
      off: vi.fn(),
      once: vi.fn(),
      sendToRadioFrame: vi.fn(),
    };
    const pubKey = new Uint8Array(32);
    await meshcoreRoomLogin(conn, 42, pubKey, '', {
      guestPassword: '',
      adminPassword: '',
    });
    expect(meshcoreGetRoomSession(42)?.role).toBe('readonly');
    expect(meshcoreRoomCanPost(42)).toBe(false);
  });

  it('login prefers permissions ACL over legacy reserved flag', async () => {
    meshcoreClearAllRoomSessions();
    // reserved=0 looks like RW legacy; permissions=0 is true guest ACL.
    mockRunMeshcoreRoomLogin.mockResolvedValue({ permissions: 0, reserved: 0 });
    const conn = {
      on: vi.fn(),
      off: vi.fn(),
      once: vi.fn(),
      sendToRadioFrame: vi.fn(),
    };
    const pubKey = new Uint8Array(32);
    await meshcoreRoomLogin(conn, 42, pubKey, 'hello', {
      guestPassword: 'hello',
      adminPassword: '',
    });
    expect(meshcoreGetRoomSession(42)?.role).toBe('readonly');
    expect(meshcoreRoomCanPost(42)).toBe(false);
  });

  it('login prefers permissions over reserved when both present', async () => {
    meshcoreClearAllRoomSessions();
    mockRunMeshcoreRoomLogin.mockResolvedValue({ permissions: 3, reserved: 0 });
    const conn = {
      on: vi.fn(),
      off: vi.fn(),
      once: vi.fn(),
      sendToRadioFrame: vi.fn(),
    };
    const pubKey = new Uint8Array(32);
    await meshcoreRoomLogin(conn, 42, pubKey, 'hello', {
      guestPassword: 'hello',
      adminPassword: 'admin',
    });
    expect(meshcoreGetRoomSession(42)?.role).toBe('admin');
  });

  it('login with permissions=2 grants read-write (hello guest password)', async () => {
    meshcoreClearAllRoomSessions();
    mockRunMeshcoreRoomLogin.mockResolvedValue({ permissions: 2, reserved: 0 });
    const conn = {
      on: vi.fn(),
      off: vi.fn(),
      once: vi.fn(),
      sendToRadioFrame: vi.fn(),
    };
    const pubKey = new Uint8Array(32);
    await meshcoreRoomLogin(conn, 42, pubKey, 'hello', {
      guestPassword: 'hello',
      adminPassword: '',
    });
    expect(meshcoreGetRoomSession(42)?.role).toBe('readwrite');
    expect(meshcoreRoomCanPost(42)).toBe(true);
  });

  it('login maps permissions=1 (PERM_ACL_READ_ONLY) to read-only', async () => {
    meshcoreClearAllRoomSessions();
    mockRunMeshcoreRoomLogin.mockResolvedValue({ permissions: MESHCORE_ROOM_PERM_READ_ONLY });
    const conn = {
      on: vi.fn(),
      off: vi.fn(),
      once: vi.fn(),
      sendToRadioFrame: vi.fn(),
    };
    const pubKey = new Uint8Array(32);
    await meshcoreRoomLogin(conn, 42, pubKey, 'hello', {
      guestPassword: 'hello',
      adminPassword: '',
    });
    expect(meshcoreGetRoomSession(42)?.role).toBe('readonly');
    expect(meshcoreRoomCanPost(42)).toBe(false);
  });

  it('skips relogin when already logged in without forceRelogin', async () => {
    meshcoreClearAllRoomSessions();
    mockRunMeshcoreRoomLogin.mockResolvedValue({ permissions: 2 });
    const conn = {
      on: vi.fn(),
      off: vi.fn(),
      once: vi.fn(),
      sendToRadioFrame: vi.fn(),
    };
    const pubKey = new Uint8Array(32);
    meshcoreApplyRoomSession(42, {
      guestPassword: 'hello',
      adminPassword: '',
      role: 'readwrite',
    });

    await meshcoreRoomLogin(conn, 42, pubKey, 'hello', {
      guestPassword: 'hello',
      adminPassword: '',
    });

    expect(mockRunMeshcoreRoomLogin).not.toHaveBeenCalled();
    expect(meshcoreGetRoomSession(42)?.role).toBe('readwrite');
  });

  it('meshcoreRoomCliRequiresAdmin detects ACL mutation tokens', () => {
    expect(meshcoreRoomCliRequiresAdmin('allow.read.only on')).toBe(true);
    expect(meshcoreRoomCliRequiresAdmin('allow.read.only off')).toBe(true);
    expect(meshcoreRoomCliRequiresAdmin('setperm 01 3')).toBe(true);
    expect(meshcoreRoomCliRequiresAdmin('get acl')).toBe(false);
    expect(meshcoreRoomCliRequiresAdmin('clock')).toBe(false);
  });

  it('forceRelogin upgrades an existing read-only session to admin', async () => {
    meshcoreClearAllRoomSessions();
    mockRunMeshcoreRoomLogin.mockResolvedValue({ permissions: 3 });
    const conn = {
      on: vi.fn(),
      off: vi.fn(),
      once: vi.fn(),
      sendToRadioFrame: vi.fn(),
    };
    const pubKey = new Uint8Array(32);
    meshcoreApplyRoomSession(42, {
      guestPassword: '',
      adminPassword: '',
      role: 'readonly',
    });

    await meshcoreRoomLogin(conn, 42, pubKey, 'password', {
      guestPassword: '',
      adminPassword: 'password',
      forceRelogin: true,
    });

    expect(mockRunMeshcoreRoomLogin).toHaveBeenCalledTimes(1);
    expect(meshcoreGetRoomSession(42)?.role).toBe('admin');
  });

  it('forceRelogin upgrades an existing guest session to admin', async () => {
    meshcoreClearAllRoomSessions();
    mockRunMeshcoreRoomLogin.mockResolvedValue({ permissions: 3 });
    const conn = {
      on: vi.fn(),
      off: vi.fn(),
      once: vi.fn(),
      sendToRadioFrame: vi.fn(),
    };
    const pubKey = new Uint8Array(32);
    meshcoreApplyRoomSession(42, {
      guestPassword: 'hello',
      adminPassword: '',
      role: 'readwrite',
    });

    await meshcoreRoomLogin(conn, 42, pubKey, 'password', {
      guestPassword: 'hello',
      adminPassword: 'password',
      forceRelogin: true,
    });

    expect(mockRunMeshcoreRoomLogin).toHaveBeenCalledTimes(1);
    expect(meshcoreGetRoomSession(42)?.role).toBe('admin');
  });

  it('login throws a helpful message on timeout', async () => {
    meshcoreClearAllRoomSessions();
    mockRunMeshcoreRoomLogin.mockRejectedValue(new Error('timeout'));
    const conn = {
      on: vi.fn(),
      off: vi.fn(),
      once: vi.fn(),
      sendToRadioFrame: vi.fn(),
    };
    const pubKey = new Uint8Array(32);
    await expect(meshcoreRoomLogin(conn, 42, pubKey, '', {})).rejects.toThrow(
      /meshcore\.errors\.roomLogin\.timedOutBlankGuest/,
    );
  });

  it('retries login up to two times with backoff', async () => {
    vi.useFakeTimers();
    meshcoreClearAllRoomSessions();
    mockRunMeshcoreRoomLogin
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce({ permissions: 2 });
    const conn = {
      on: vi.fn(),
      off: vi.fn(),
      once: vi.fn(),
      sendToRadioFrame: vi.fn(),
    };
    const pubKey = new Uint8Array(32);
    const loginPromise = meshcoreRoomLogin(conn, 42, pubKey, 'hello', {});
    await vi.advanceTimersByTimeAsync(2_000);
    await loginPromise;
    expect(mockRunMeshcoreRoomLogin).toHaveBeenCalledTimes(2);
    expect(meshcoreIsRoomLoggedIn(42)).toBe(true);
  });

  it('restores a missing radio contact once, then retries login', async () => {
    meshcoreClearAllRoomSessions();
    mockRunMeshcoreRoomLogin
      .mockRejectedValueOnce(
        new MeshcoreRadioRejectedError('radio rejected room login', MESHCORE_RADIO_ERR_NOT_FOUND),
      )
      .mockResolvedValueOnce({ permissions: 2 });
    const conn = {
      on: vi.fn(),
      off: vi.fn(),
      once: vi.fn(),
      sendToRadioFrame: vi.fn(),
    };
    const pubKey = new Uint8Array(32);
    const restoreRadioContact = vi.fn().mockResolvedValue(undefined);

    await meshcoreRoomLogin(conn, 42, pubKey, 'hello', {
      guestPassword: 'hello',
      adminPassword: '',
      restoreRadioContact,
    });

    expect(restoreRadioContact).toHaveBeenCalledTimes(1);
    expect(mockRunMeshcoreRoomLogin).toHaveBeenCalledTimes(2);
    expect(meshcoreIsRoomLoggedIn(42)).toBe(true);
  });

  it('does not restore a contact on a wrong-password rejection', async () => {
    vi.useFakeTimers();
    meshcoreClearAllRoomSessions();
    mockRunMeshcoreRoomLogin.mockRejectedValue(new Error(MESHCORE_ROOM_LOGIN_REJECTED_MESSAGE));
    const conn = {
      on: vi.fn(),
      off: vi.fn(),
      once: vi.fn(),
      sendToRadioFrame: vi.fn(),
    };
    const pubKey = new Uint8Array(32);
    const restoreRadioContact = vi.fn();
    const settled = meshcoreRoomLogin(conn, 42, pubKey, 'hello', {
      guestPassword: 'hello',
      adminPassword: '',
      restoreRadioContact,
    }).then(
      () => undefined,
      (e: unknown) => e,
    );

    await vi.advanceTimersByTimeAsync(2_000);
    const err = await settled;

    expect(err).toBeInstanceOf(Error);
    expect(restoreRadioContact).not.toHaveBeenCalled();
    expect(mockRunMeshcoreRoomLogin).toHaveBeenCalledTimes(2);
  });

  it('surfaces a table-full restore failure without retrying SendLogin', async () => {
    meshcoreClearAllRoomSessions();
    mockRunMeshcoreRoomLogin.mockRejectedValue(
      new MeshcoreRadioRejectedError('radio rejected room login', MESHCORE_RADIO_ERR_NOT_FOUND),
    );
    const conn = {
      on: vi.fn(),
      off: vi.fn(),
      once: vi.fn(),
      sendToRadioFrame: vi.fn(),
    };
    const pubKey = new Uint8Array(32);
    const restoreRadioContact = vi.fn().mockRejectedValue(
      new Error('add failed', {
        cause: new MeshcoreRadioRejectedError('table full', MESHCORE_RADIO_ERR_TABLE_FULL),
      }),
    );

    await expect(
      meshcoreRoomLogin(conn, 42, pubKey, 'hello', {
        guestPassword: 'hello',
        adminPassword: '',
        restoreRadioContact,
      }),
    ).rejects.toThrow(/radioContactTableFull/);

    expect(restoreRadioContact).toHaveBeenCalledTimes(1);
    expect(mockRunMeshcoreRoomLogin).toHaveBeenCalledTimes(1);
  });

  it('aborts during retry backoff without waiting for the delay', async () => {
    vi.useFakeTimers();
    meshcoreClearAllRoomSessions();
    mockRunMeshcoreRoomLogin.mockRejectedValue(new Error('timeout'));
    const conn = {
      on: vi.fn(),
      off: vi.fn(),
      once: vi.fn(),
      sendToRadioFrame: vi.fn(),
    };
    const pubKey = new Uint8Array(32);
    const loginPromise = meshcoreRoomLogin(conn, 42, pubKey, 'hello', {});
    const settled = loginPromise.then(
      () => ({ ok: true as const }),
      (err: unknown) => ({ ok: false as const, err }),
    );
    await Promise.resolve();
    await Promise.resolve();
    meshcoreCancelRoomLogin(42);
    await vi.advanceTimersByTimeAsync(0);
    const result = await settled;
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(meshcoreIsRoomLoginAbortError(result.err)).toBe(true);
    }
    expect(mockRunMeshcoreRoomLogin).toHaveBeenCalledTimes(1);
  });

  it('tryRelogin reuses stored guest password before posting', async () => {
    meshcoreClearAllRoomSessions();
    mockRunMeshcoreRoomLogin.mockResolvedValue({ permissions: 2 });
    const conn = {
      on: vi.fn(),
      off: vi.fn(),
      once: vi.fn(),
      sendToRadioFrame: vi.fn(),
    };
    const pubKey = new Uint8Array(32);
    meshcoreApplyRoomSession(42, {
      guestPassword: 'hello',
      adminPassword: '',
      role: 'readwrite',
    });
    const ok = await meshcoreRoomTryRelogin(conn, 42, pubKey, 'post');
    expect(ok).toBe(true);
    expect(mockRunMeshcoreRoomLogin).toHaveBeenCalledWith(conn, pubKey, 'hello', {
      hopsAway: undefined,
      signal: expect.any(AbortSignal),
    });
  });

  it('tryRelogin post sends blank guest password for a blank readwrite session', async () => {
    meshcoreClearAllRoomSessions();
    mockRunMeshcoreRoomLogin.mockResolvedValue({ permissions: 2 });
    const conn = {
      on: vi.fn(),
      off: vi.fn(),
      once: vi.fn(),
      sendToRadioFrame: vi.fn(),
    };
    const pubKey = new Uint8Array(32);
    meshcoreApplyRoomSession(42, {
      guestPassword: '',
      adminPassword: '',
      role: 'readwrite',
    });
    const ok = await meshcoreRoomTryRelogin(conn, 42, pubKey, 'post');
    expect(ok).toBe(true);
    expect(mockRunMeshcoreRoomLogin).toHaveBeenCalledWith(conn, pubKey, '', {
      hopsAway: undefined,
      signal: expect.any(AbortSignal),
    });
  });

  it('tryRelogin rethrows abort instead of treating it as a failed relogin', async () => {
    meshcoreClearAllRoomSessions();
    mockRunMeshcoreRoomLogin.mockReturnValue(new Promise(() => undefined));
    const conn = {
      on: vi.fn(),
      off: vi.fn(),
      once: vi.fn(),
      sendToRadioFrame: vi.fn(),
    };
    const pubKey = new Uint8Array(32);
    meshcoreApplyRoomSession(42, {
      guestPassword: 'hello',
      adminPassword: '',
      role: 'readwrite',
    });
    const relogin = meshcoreRoomTryRelogin(conn, 42, pubKey, 'post');
    await vi.waitFor(() => {
      expect(mockRunMeshcoreRoomLogin).toHaveBeenCalled();
    });
    meshcoreCancelRoomLogin(42);
    await expect(relogin).rejects.toSatisfy((err: unknown) => meshcoreIsRoomLoginAbortError(err));
  });

  it('tryRelogin admin uses facade admin when session only has guest', async () => {
    meshcoreClearAllRoomSessions();
    const { setMeshcoreRoomCredential } = await import('./meshcoreRoomCredentialStorage');
    const { clearAllRoomEphemeralAdminPasswords } = await import('./meshcoreInfraAdminSecrets');
    clearAllRoomEphemeralAdminPasswords();
    localStorage.clear();
    await setMeshcoreRoomCredential(42, {
      guestPassword: 'hello',
      adminPassword: 'ops-admin',
      publicKeyHex: ZERO_PUBKEY_HEX,
    });
    mockRunMeshcoreRoomLogin.mockResolvedValue({ permissions: 3 });
    const conn = {
      on: vi.fn(),
      off: vi.fn(),
      once: vi.fn(),
      sendToRadioFrame: vi.fn(),
    };
    const pubKey = new Uint8Array(32);
    meshcoreApplyRoomSession(42, {
      guestPassword: 'hello',
      adminPassword: '',
      role: 'readwrite',
    });
    const ok = await meshcoreRoomTryRelogin(conn, 42, pubKey, 'admin');
    expect(ok).toBe(true);
    expect(mockRunMeshcoreRoomLogin).toHaveBeenCalledWith(conn, pubKey, 'ops-admin', {
      hopsAway: undefined,
      signal: expect.any(AbortSignal),
    });
    expect(meshcoreGetRoomSession(42)?.role).toBe('admin');
  });

  it('tryRelogin admin ignores a saved admin bound to another room key', async () => {
    meshcoreClearAllRoomSessions();
    const { setMeshcoreRoomCredential } = await import('./meshcoreRoomCredentialStorage');
    const { clearAllRoomEphemeralAdminPasswords } = await import('./meshcoreInfraAdminSecrets');
    clearAllRoomEphemeralAdminPasswords();
    localStorage.clear();
    await setMeshcoreRoomCredential(42, {
      guestPassword: 'hello',
      adminPassword: 'ops-admin',
      publicKeyHex: '11'.repeat(32),
    });
    meshcoreApplyRoomSession(42, {
      guestPassword: 'hello',
      adminPassword: '',
      role: 'readwrite',
    });
    const conn = {
      on: vi.fn(),
      off: vi.fn(),
      once: vi.fn(),
      sendToRadioFrame: vi.fn(),
    };
    const ok = await meshcoreRoomTryRelogin(conn, 42, new Uint8Array(32), 'admin');
    expect(ok).toBe(false);
    expect(mockRunMeshcoreRoomLogin).not.toHaveBeenCalled();
  });

  it('tryRelogin admin returns false for guest-only session without admin password', async () => {
    meshcoreClearAllRoomSessions();
    const { clearAllRoomEphemeralAdminPasswords } = await import('./meshcoreInfraAdminSecrets');
    clearAllRoomEphemeralAdminPasswords();
    localStorage.clear();
    const conn = {
      on: vi.fn(),
      off: vi.fn(),
      once: vi.fn(),
      sendToRadioFrame: vi.fn(),
    };
    const pubKey = new Uint8Array(32);
    meshcoreApplyRoomSession(42, {
      guestPassword: 'hello',
      adminPassword: '',
      role: 'readwrite',
    });
    const ok = await meshcoreRoomTryRelogin(conn, 42, pubKey, 'admin');
    expect(ok).toBe(false);
    expect(mockRunMeshcoreRoomLogin).not.toHaveBeenCalled();
  });

  it('tryEnsureCanPost logs in from saved credential when no session exists', async () => {
    meshcoreClearAllRoomSessions();
    const { setMeshcoreRoomCredential } = await import('./meshcoreRoomCredentialStorage');
    const { resetSecureSecretCacheForTests } = await import('./secureSecretStorage');
    localStorage.clear();
    resetSecureSecretCacheForTests();
    await setMeshcoreRoomCredential(42, {
      guestPassword: 'saved-guest',
      publicKeyHex: ZERO_PUBKEY_HEX,
    });
    mockRunMeshcoreRoomLogin.mockResolvedValue({ permissions: 2 });
    const conn = {
      on: vi.fn(),
      off: vi.fn(),
      once: vi.fn(),
      sendToRadioFrame: vi.fn(),
    };
    const pubKey = new Uint8Array(32);
    const ok = await meshcoreRoomTryEnsureCanPost(conn, 42, pubKey);
    expect(ok).toBe(true);
    expect(mockRunMeshcoreRoomLogin).toHaveBeenCalledWith(conn, pubKey, 'saved-guest', {
      hopsAway: undefined,
      signal: expect.any(AbortSignal),
    });
    expect(meshcoreRoomCanPost(42)).toBe(true);
  });

  it('tryEnsureCanPost fails closed when the saved credential is bound to another room key', async () => {
    meshcoreClearAllRoomSessions();
    const { setMeshcoreRoomCredential } = await import('./meshcoreRoomCredentialStorage');
    const { resetSecureSecretCacheForTests } = await import('./secureSecretStorage');
    localStorage.clear();
    resetSecureSecretCacheForTests();
    await setMeshcoreRoomCredential(42, {
      guestPassword: 'saved-guest',
      publicKeyHex: '11'.repeat(32),
    });
    const conn = {
      on: vi.fn(),
      off: vi.fn(),
      once: vi.fn(),
      sendToRadioFrame: vi.fn(),
    };
    const ok = await meshcoreRoomTryEnsureCanPost(conn, 42, new Uint8Array(32));
    expect(ok).toBe(false);
    expect(mockRunMeshcoreRoomLogin).not.toHaveBeenCalled();
  });

  it('tryEnsureCanPost fails closed for an unbound legacy saved credential', async () => {
    meshcoreClearAllRoomSessions();
    const { setMeshcoreRoomCredential } = await import('./meshcoreRoomCredentialStorage');
    const { resetSecureSecretCacheForTests } = await import('./secureSecretStorage');
    localStorage.clear();
    resetSecureSecretCacheForTests();
    await setMeshcoreRoomCredential(42, { guestPassword: 'saved-guest' });
    const conn = {
      on: vi.fn(),
      off: vi.fn(),
      once: vi.fn(),
      sendToRadioFrame: vi.fn(),
    };
    const ok = await meshcoreRoomTryEnsureCanPost(conn, 42, new Uint8Array(32));
    expect(ok).toBe(false);
    expect(mockRunMeshcoreRoomLogin).not.toHaveBeenCalled();
  });

  it('tryEnsureCanPost drops a session whose room key no longer matches', async () => {
    meshcoreClearAllRoomSessions();
    localStorage.clear();
    meshcoreApplyRoomSession(42, {
      guestPassword: 'same-secret',
      adminPassword: '',
      role: 'readwrite',
      publicKeyHex: '11'.repeat(32),
    });
    const conn = {
      on: vi.fn(),
      off: vi.fn(),
      once: vi.fn(),
      sendToRadioFrame: vi.fn(),
    };
    const ok = await meshcoreRoomTryEnsureCanPost(conn, 42, new Uint8Array(32));
    expect(ok).toBe(false);
    expect(meshcoreGetRoomSession(42)).toBeUndefined();
    expect(mockRunMeshcoreRoomLogin).not.toHaveBeenCalled();
  });

  it('tryEnsureCanPost returns false with neither session nor credential', async () => {
    meshcoreClearAllRoomSessions();
    localStorage.clear();
    const { resetSecureSecretCacheForTests } = await import('./secureSecretStorage');
    resetSecureSecretCacheForTests();
    const conn = {
      on: vi.fn(),
      off: vi.fn(),
      once: vi.fn(),
      sendToRadioFrame: vi.fn(),
    };
    const pubKey = new Uint8Array(32);
    const ok = await meshcoreRoomTryEnsureCanPost(conn, 42, pubKey);
    expect(ok).toBe(false);
    expect(mockRunMeshcoreRoomLogin).not.toHaveBeenCalled();
  });

  it('tryEnsureCanPost skips saved credential when session auth rejection used the same guest password', async () => {
    meshcoreClearAllRoomSessions();
    const { setMeshcoreRoomCredential } = await import('./meshcoreRoomCredentialStorage');
    const { resetSecureSecretCacheForTests } = await import('./secureSecretStorage');
    localStorage.clear();
    resetSecureSecretCacheForTests();
    await setMeshcoreRoomCredential(42, { guestPassword: 'same-secret' });
    meshcoreApplyRoomSession(42, {
      guestPassword: 'same-secret',
      adminPassword: '',
      role: 'readonly',
    });
    mockRunMeshcoreRoomLogin.mockRejectedValue(new Error(MESHCORE_ROOM_LOGIN_REJECTED_MESSAGE));
    const conn = {
      on: vi.fn(),
      off: vi.fn(),
      once: vi.fn(),
      sendToRadioFrame: vi.fn(),
    };
    const pubKey = new Uint8Array(32);
    const ok = await meshcoreRoomTryEnsureCanPost(conn, 42, pubKey);
    expect(ok).toBe(false);
    // Session attempt only (login retries internally); no second password path with the same secret.
    expect(mockRunMeshcoreRoomLogin.mock.calls.every((c) => c[2] === 'same-secret')).toBe(true);
    expect(mockRunMeshcoreRoomLogin.mock.calls.length).toBeGreaterThan(0);
  });

  it('tryEnsureCanPost tries a different saved guest password after session auth rejection', async () => {
    meshcoreClearAllRoomSessions();
    const { setMeshcoreRoomCredential } = await import('./meshcoreRoomCredentialStorage');
    const { resetSecureSecretCacheForTests } = await import('./secureSecretStorage');
    localStorage.clear();
    resetSecureSecretCacheForTests();
    await setMeshcoreRoomCredential(42, {
      guestPassword: 'saved-other',
      publicKeyHex: ZERO_PUBKEY_HEX,
    });
    meshcoreApplyRoomSession(42, {
      guestPassword: 'stale-session',
      adminPassword: '',
      role: 'readonly',
    });
    mockRunMeshcoreRoomLogin
      .mockRejectedValueOnce(new Error(MESHCORE_ROOM_LOGIN_REJECTED_MESSAGE))
      .mockRejectedValueOnce(new Error(MESHCORE_ROOM_LOGIN_REJECTED_MESSAGE))
      .mockResolvedValue({ permissions: 2 });
    const conn = {
      on: vi.fn(),
      off: vi.fn(),
      once: vi.fn(),
      sendToRadioFrame: vi.fn(),
    };
    const pubKey = new Uint8Array(32);
    const ok = await meshcoreRoomTryEnsureCanPost(conn, 42, pubKey);
    expect(ok).toBe(true);
    expect(mockRunMeshcoreRoomLogin.mock.calls.some((c) => c[2] === 'saved-other')).toBe(true);
  });

  it('tryEnsureCanPost retries saved credential after a transient session login failure', async () => {
    meshcoreClearAllRoomSessions();
    const { setMeshcoreRoomCredential } = await import('./meshcoreRoomCredentialStorage');
    const { resetSecureSecretCacheForTests } = await import('./secureSecretStorage');
    localStorage.clear();
    resetSecureSecretCacheForTests();
    await setMeshcoreRoomCredential(42, {
      guestPassword: 'same-secret',
      publicKeyHex: ZERO_PUBKEY_HEX,
    });
    meshcoreApplyRoomSession(42, {
      guestPassword: 'same-secret',
      adminPassword: '',
      role: 'readonly',
    });
    mockRunMeshcoreRoomLogin
      .mockRejectedValueOnce(new Error('timeout'))
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValue({ permissions: 2 });
    const conn = {
      on: vi.fn(),
      off: vi.fn(),
      once: vi.fn(),
      sendToRadioFrame: vi.fn(),
    };
    const pubKey = new Uint8Array(32);
    const ok = await meshcoreRoomTryEnsureCanPost(conn, 42, pubKey);
    expect(ok).toBe(true);
    expect(meshcoreRoomCanPost(42)).toBe(true);
  });

  it('tryEnsureCanPost ignores admin-only credentials', async () => {
    meshcoreClearAllRoomSessions();
    const { setMeshcoreRoomCredential } = await import('./meshcoreRoomCredentialStorage');
    const { resetSecureSecretCacheForTests } = await import('./secureSecretStorage');
    localStorage.clear();
    resetSecureSecretCacheForTests();
    await setMeshcoreRoomCredential(42, { adminPassword: 'ops-only' });
    const conn = {
      on: vi.fn(),
      off: vi.fn(),
      once: vi.fn(),
      sendToRadioFrame: vi.fn(),
    };
    const pubKey = new Uint8Array(32);
    const ok = await meshcoreRoomTryEnsureCanPost(conn, 42, pubKey);
    expect(ok).toBe(false);
    expect(mockRunMeshcoreRoomLogin).not.toHaveBeenCalled();
  });

  it('cancel before second retry stops after first login attempt', async () => {
    vi.useFakeTimers();
    mockRunMeshcoreRoomLogin.mockRejectedValueOnce(new Error('timeout'));
    const conn = {
      on: vi.fn(),
      off: vi.fn(),
      once: vi.fn(),
      sendToRadioFrame: vi.fn(),
    };
    const pubKey = new Uint8Array(32);
    const loginPromise = meshcoreRoomLogin(conn, 42, pubKey, 'hello', {});
    const settled = loginPromise.then(
      () => ({ ok: true as const }),
      (err: unknown) => ({ ok: false as const, err }),
    );
    await Promise.resolve();
    meshcoreCancelRoomLogin(42);
    await vi.runAllTimersAsync();
    const result = await settled;
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(meshcoreIsRoomLoginAbortError(result.err)).toBe(true);
    }
    expect(mockRunMeshcoreRoomLogin).toHaveBeenCalledTimes(1);
    expect(meshcoreIsRoomLoggedIn(42)).toBe(false);
  });

  it('outer login cancel aborts path-resolve wait before SendLogin', async () => {
    const signal = meshcoreBeginRoomLoginOperation(99);
    let resolveSlow!: (v: string) => void;
    const slow = new Promise<string>((resolve) => {
      resolveSlow = resolve;
    });
    const raced = meshcoreAbortablePromise(slow, signal);
    const settled = raced.then(
      () => ({ ok: true as const }),
      (err: unknown) => ({ ok: false as const, err }),
    );
    meshcoreCancelRoomLogin(99);
    const result = await settled;
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(meshcoreIsRoomLoginAbortError(result.err)).toBe(true);
    }
    resolveSlow('late');
    meshcoreEndRoomLoginOperation(99, signal);
  });

  it('does not apply session when login resolves after cancel', async () => {
    let resolveLogin!: (value: { permissions: number }) => void;
    const loginDeferred = new Promise<{ permissions: number }>((resolve) => {
      resolveLogin = resolve;
    });
    mockRunMeshcoreRoomLogin.mockReturnValue(loginDeferred);
    const conn = {
      on: vi.fn(),
      off: vi.fn(),
      once: vi.fn(),
      sendToRadioFrame: vi.fn(),
    };
    const pubKey = new Uint8Array(32);
    const loginPromise = meshcoreRoomLogin(conn, 42, pubKey, 'hello', {});
    const settled = loginPromise.then(
      () => ({ ok: true as const }),
      (err: unknown) => ({ ok: false as const, err }),
    );
    await Promise.resolve();
    expect(mockRunMeshcoreRoomLogin).toHaveBeenCalledTimes(1);
    meshcoreCancelRoomLogin(42);
    resolveLogin({ permissions: 2 });
    const result = await settled;
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(meshcoreIsRoomLoginAbortError(result.err)).toBe(true);
    }
    expect(meshcoreIsRoomLoggedIn(42)).toBe(false);
  });

  it('exports abort message constant', () => {
    expect(MESHCORE_ROOM_LOGIN_ABORT_MESSAGE).toBe('Room login cancelled');
  });

  it('logout clears session on success', async () => {
    meshcoreClearAllRoomSessions();
    mockRunMeshcoreRoomLogout.mockResolvedValue(undefined);
    meshcoreApplyRoomSession(42, {
      guestPassword: 'hello',
      adminPassword: '',
      role: 'readwrite',
    });
    const conn = {
      on: vi.fn(),
      off: vi.fn(),
      once: vi.fn(),
      sendToRadioFrame: vi.fn(),
    };
    const pubKey = new Uint8Array(32);
    await meshcoreRoomLogout(conn, 42, pubKey);
    expect(mockRunMeshcoreRoomLogout).toHaveBeenCalledWith(conn, pubKey, undefined);
    expect(meshcoreIsRoomLoggedIn(42)).toBe(false);
  });

  it('meshcoreRoomLoginErrorIsAuthFailure detects rejected login errors', () => {
    expect(
      meshcoreRoomLoginErrorIsAuthFailure(
        new Error('room login rejected (wrong password or ACL denied)'),
      ),
    ).toBe(true);
    expect(meshcoreRoomLoginErrorIsAuthFailure(new Error('login timed out'))).toBe(false);
  });

  it('meshcoreRoomLoginErrorIsNoRoute detects missing route errors', () => {
    expect(meshcoreRoomLoginErrorIsNoRoute(new Error(MESHCORE_ROOM_LOGIN_NO_ROUTE_MESSAGE))).toBe(
      true,
    );
    expect(meshcoreRoomLoginErrorIsNoRoute(new Error('login timed out'))).toBe(false);
  });

  it('meshcoreRoomTryAdminLogin uses persisted admin when there is no session', async () => {
    meshcoreClearAllRoomSessions();
    const { setMeshcoreRoomCredential } = await import('./meshcoreRoomCredentialStorage');
    const { clearAllRoomEphemeralAdminPasswords } = await import('./meshcoreInfraAdminSecrets');
    clearAllRoomEphemeralAdminPasswords();
    localStorage.clear();
    await setMeshcoreRoomCredential(55, {
      guestPassword: '',
      adminPassword: 'saved-admin',
      publicKeyHex: ZERO_PUBKEY_HEX,
    });
    mockRunMeshcoreRoomLogin.mockResolvedValue({ permissions: 3 });
    const conn = {
      on: vi.fn(),
      off: vi.fn(),
      once: vi.fn(),
      sendToRadioFrame: vi.fn(),
    };
    const pubKey = new Uint8Array(32);
    await meshcoreRoomTryAdminLogin(conn, 55, pubKey);
    expect(mockRunMeshcoreRoomLogin).toHaveBeenCalled();
    expect(meshcoreGetRoomSession(55)?.role).toBe('admin');
  });

  it('meshcoreRoomTryAdminLogin ignores a saved admin bound to another room key', async () => {
    meshcoreClearAllRoomSessions();
    const { setMeshcoreRoomCredential } = await import('./meshcoreRoomCredentialStorage');
    const { clearAllRoomEphemeralAdminPasswords } = await import('./meshcoreInfraAdminSecrets');
    clearAllRoomEphemeralAdminPasswords();
    localStorage.clear();
    await setMeshcoreRoomCredential(57, {
      adminPassword: 'saved-admin',
      publicKeyHex: '11'.repeat(32),
    });
    mockRunMeshcoreRoomLogin.mockResolvedValue({ permissions: 3 });
    const conn = {
      on: vi.fn(),
      off: vi.fn(),
      once: vi.fn(),
      sendToRadioFrame: vi.fn(),
    };
    await meshcoreRoomTryAdminLogin(conn, 57, new Uint8Array(32));
    expect(mockRunMeshcoreRoomLogin).not.toHaveBeenCalled();
  });

  it('meshcoreRoomTryAdminLogin passes hopsAway into room login RPC opts', async () => {
    meshcoreClearAllRoomSessions();
    const { setMeshcoreRoomCredential } = await import('./meshcoreRoomCredentialStorage');
    const { clearAllRoomEphemeralAdminPasswords } = await import('./meshcoreInfraAdminSecrets');
    clearAllRoomEphemeralAdminPasswords();
    localStorage.clear();
    await setMeshcoreRoomCredential(56, {
      adminPassword: 'saved-admin',
      publicKeyHex: ZERO_PUBKEY_HEX,
    });
    mockRunMeshcoreRoomLogin.mockResolvedValue({ permissions: 3 });
    const conn = {
      on: vi.fn(),
      off: vi.fn(),
      once: vi.fn(),
      sendToRadioFrame: vi.fn(),
    };
    const pubKey = new Uint8Array(32);
    await meshcoreRoomTryAdminLogin(conn, 56, pubKey, { hopsAway: 0, companionTransport: 'ble' });
    expect(mockRunMeshcoreRoomLogin).toHaveBeenCalledWith(conn, pubKey, 'saved-admin', {
      hopsAway: 0,
      companionTransport: 'ble',
      signal: expect.any(AbortSignal),
    });
  });

  it('meshcoreTryRemoteServerLogin for Room does not call repeater login', async () => {
    meshcoreClearAllRoomSessions();
    mockRunMeshcoreRoomLogin.mockResolvedValue({ permissions: 3 });
    const { setMeshcoreRoomCredential } = await import('./meshcoreRoomCredentialStorage');
    await setMeshcoreRoomCredential(66, {
      adminPassword: 'admin',
      publicKeyHex: ZERO_PUBKEY_HEX,
    });
    const conn = {
      on: vi.fn(),
      off: vi.fn(),
      once: vi.fn(),
      sendToRadioFrame: vi.fn(),
    };
    const pubKey = new Uint8Array(32);
    await meshcoreTryRemoteServerLogin(conn, 66, pubKey, 'Room');
    expect(mockRunMeshcoreRoomLogin).toHaveBeenCalled();
  });

  it('meshcoreTryRemoteServerLogin for Room forwards hopsAway including zero', async () => {
    meshcoreClearAllRoomSessions();
    mockRunMeshcoreRoomLogin.mockResolvedValue({ permissions: 3 });
    const { setMeshcoreRoomCredential } = await import('./meshcoreRoomCredentialStorage');
    await setMeshcoreRoomCredential(68, {
      adminPassword: 'admin',
      publicKeyHex: ZERO_PUBKEY_HEX,
    });
    const conn = {
      on: vi.fn(),
      off: vi.fn(),
      once: vi.fn(),
      sendToRadioFrame: vi.fn(),
    };
    const pubKey = new Uint8Array(32);
    await meshcoreTryRemoteServerLogin(conn, 68, pubKey, 'Room', undefined, { hopsAway: 0 });
    expect(mockRunMeshcoreRoomLogin).toHaveBeenCalledWith(
      conn,
      pubKey,
      'admin',
      expect.objectContaining({ hopsAway: 0 }),
    );
  });

  it('meshcoreTryRemoteServerLogin for Room skips login when session already exists', async () => {
    meshcoreClearAllRoomSessions();
    meshcoreApplyRoomSession(67, {
      guestPassword: 'hello',
      adminPassword: '',
      role: 'readwrite',
    });
    const conn = {
      on: vi.fn(),
      off: vi.fn(),
      once: vi.fn(),
      sendToRadioFrame: vi.fn(),
    };
    const pubKey = new Uint8Array(32);
    await meshcoreTryRemoteServerLogin(conn, 67, pubKey, 'Room');
    expect(mockRunMeshcoreRoomLogin).not.toHaveBeenCalled();
    expect(meshcoreGetRoomSession(67)?.role).toBe('readwrite');
  });
});
