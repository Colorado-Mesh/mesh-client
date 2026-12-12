// @vitest-environment jsdom
/**
 * Room BBS login must recover an evicted/missing radio contact the same way repeater
 * login and Room Status/Ping already do: re-add it, then retry SendLogin once.
 */
import { describe, expect, it } from 'vitest';

import { extractUseCallbackBody, loadRuntimeSource } from '../lib/sourceContractTestHelpers';

const SOURCE = loadRuntimeSource('useMeshcoreRuntime.ts');

describe('useMeshcoreRuntime room login contact restore', () => {
  it('restores a missing radio contact and retries SendLogin', () => {
    const body = extractUseCallbackBody(SOURCE, 'loginRoom');
    expect(body.length).toBeGreaterThan(0);
    expect(body).toContain('restoreRadioContact');
    expect(body).toContain('addMeshcoreNodeContactToRadio');
    expect(body).toContain('noteRadioContactReadded');
  });

  it('recovers the contact when the sync_since catch-up reset failed', () => {
    const body = extractUseCallbackBody(SOURCE, 'loginRoom');
    expect(body).toContain("'catch-up-reset'");
    expect(body).toContain("=== 'failed'");
  });

  it('fails closed before restore/SendLogin when the saved key binding does not match', () => {
    const body = extractUseCallbackBody(SOURCE, 'loginRoom');
    expect(body).toContain('savedCredentialPublicKeyHex');
    expect(body).toContain('meshcore.errors.roomLogin.keyMismatch');
  });

  it('compares the live key with the stored contact key for manual logins only', () => {
    const body = extractUseCallbackBody(SOURCE, 'loginRoom');
    const unboundAt = body.indexOf('meshcoreRoomMayUseUnboundSavedCredential');
    const manualGuardAt = body.indexOf('Manual logins have no credential binding');
    expect(unboundAt).toBeGreaterThan(-1);
    expect(manualGuardAt).toBeGreaterThan(unboundAt);
    expect(body.slice(manualGuardAt)).toContain('public_key_hex');
    expect(body.slice(manualGuardAt)).toContain('meshcoreIsSyntheticPlaceholderPubKeyHex');
    expect(body.slice(manualGuardAt)).toContain('meshcore.errors.roomLogin.keyMismatch');
  });

  it('migrates unbound saved credentials when store/DB agree with the live key', () => {
    const body = extractUseCallbackBody(SOURCE, 'loginRoom');
    expect(body).toContain('meshcoreRoomMayUseUnboundSavedCredential');
    expect(body).toContain('bindMeshcoreRoomCredentialPublicKey');
    expect(body).toContain('bindSavedCredentialPublicKeyAfterLogin');
    expect(body).toContain('getMeshcoreContactById');
  });

  it('only inherits a saved admin password when its binding matches', () => {
    const body = extractUseCallbackBody(SOURCE, 'loginRoom');
    expect(body).toContain('meshcoreRoomCredentialMatchesPubKey');
    expect(body).toContain('meshcoreRoomRememberedCredential');
  });

  it('captures the live contact key before cache cleanup for deleteNode', () => {
    const body = extractUseCallbackBody(SOURCE, 'deleteNode');
    const captureAt = body.indexOf('livePubKey');
    const cleanupAt = body.indexOf('forgetMeshcoreNodeSessionCaches');
    expect(captureAt).toBeGreaterThan(-1);
    expect(cleanupAt).toBeGreaterThan(captureAt);
  });

  it('passes the saved credential binding on every saved-login path', () => {
    for (const name of [
      'loginRoomWithSaved',
      'loginAllSavedRooms',
      'runRoomSyncSchedulerTickBody',
      'runRoomReconnectSync',
    ]) {
      const body = extractUseCallbackBody(SOURCE, name);
      expect(body).toContain('savedCredential: true');
      expect(body).toContain('savedCredentialPublicKeyHex: cred.publicKeyHex');
    }
  });
});
