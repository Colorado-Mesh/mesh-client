import { describe, expect, it } from 'vitest';

import {
  classifyMeshcoreBleTimeoutStage,
  extractGattBleErrorCode,
  gattBleErrorI18nKey,
  isBlePairingError,
  isMeshcoreMissingServicesErrorMessage,
  isMeshcoreRetryableBleErrorMessage,
  isMeshcoreSetupAbortError,
  isMeshcoreTcpTransportDeadError,
  isReticulumSidecarResolveErrorMessage,
  MESHCORE_SETUP_ABORT_MESSAGE,
  rethrowMeshcoreSetupAbortFromTcpDead,
  shouldClearMeshcoreBleSelectionForError,
} from './bleConnectErrors';

describe('extractGattBleErrorCode', () => {
  it('reads code from object and prefixed message', () => {
    expect(extractGattBleErrorCode({ code: 'mac_conflict' })).toBe('mac_conflict');
    expect(extractGattBleErrorCode(new Error('write_failed: boom'))).toBe('write_failed');
    expect(gattBleErrorI18nKey('sidecar_down')).toBe('connectionPanel.errors.ble.sidecar_down');
    expect(gattBleErrorI18nKey('not_a_code')).toBeNull();
  });
});

describe('isMeshcoreMissingServicesErrorMessage', () => {
  it('matches noble missing requested services message', () => {
    expect(isMeshcoreMissingServicesErrorMessage('Could not find all requested services')).toBe(
      true,
    );
  });

  it('matches main-process missing required BLE characteristics message', () => {
    expect(
      isMeshcoreMissingServicesErrorMessage('Failed to find required BLE characteristics'),
    ).toBe(true);
  });

  it('does not match unrelated BLE errors', () => {
    expect(isMeshcoreMissingServicesErrorMessage('Bluetooth adapter is not powered on')).toBe(
      false,
    );
  });
});

describe('classifyMeshcoreBleTimeoutStage', () => {
  it('keeps existing timeout classification for known timeout messages', () => {
    expect(classifyMeshcoreBleTimeoutStage('BLE characteristic discovery timed out')).toBe(
      'ipc-open',
    );
  });

  it('classifies sidecar GATT connect_timeout (BlueZ D-Bus no reply) as an IPC-open timeout', () => {
    expect(classifyMeshcoreBleTimeoutStage('connect_timeout: Timeout waiting for reply')).toBe(
      'ipc-open',
    );
    expect(classifyMeshcoreBleTimeoutStage('connect_timeout: connect timed out')).toBe('ipc-open');
  });

  it.each([
    'sidecar_down: RETICULUM_RNS_PATCH_APPLY_FAILED: patch failed',
    'connect_timeout: RETICULUM_RNS_PATCH_APPLY_FAILED: patch failed',
    'RETICULUM_CARGO_MISSING: cargo not found, build timed out',
  ])('treats sidecar resolve failures as non-timeout, non-retryable (%s)', (message) => {
    expect(isReticulumSidecarResolveErrorMessage(message)).toBe(true);
    expect(classifyMeshcoreBleTimeoutStage(message)).toBe('unknown');
    expect(isMeshcoreRetryableBleErrorMessage(message)).toBe(false);
  });

  it('does not classify other sidecar GATT codes as timeouts', () => {
    expect(classifyMeshcoreBleTimeoutStage('pairing_required: Authentication Failed')).toBe(
      'unknown',
    );
  });

  it('does not classify missing services as a timeout', () => {
    expect(classifyMeshcoreBleTimeoutStage('Could not find all requested services')).toBe(
      'unknown',
    );
  });
});

describe('shouldClearMeshcoreBleSelectionForError', () => {
  it('matches main-process missing characteristics errors', () => {
    expect(
      shouldClearMeshcoreBleSelectionForError(
        new Error('Failed to find required BLE characteristics'),
      ),
    ).toBe(true);
  });

  it('matches translated MeshCore missing-services keys', () => {
    expect(shouldClearMeshcoreBleSelectionForError('meshcore.errors.bleMissingServices')).toBe(
      true,
    );
  });

  it('does not match unrelated BLE failures', () => {
    expect(shouldClearMeshcoreBleSelectionForError('Bluetooth adapter is not powered on')).toBe(
      false,
    );
  });
});

describe('isMeshcoreSetupAbortError', () => {
  it('matches MeshCore setup cancel AbortError', () => {
    expect(
      isMeshcoreSetupAbortError(new DOMException(MESHCORE_SETUP_ABORT_MESSAGE, 'AbortError')),
    ).toBe(true);
  });

  it('rejects other AbortErrors and non-errors', () => {
    expect(
      isMeshcoreSetupAbortError(new DOMException('The user aborted a request.', 'AbortError')),
    ).toBe(false);
    expect(isMeshcoreSetupAbortError(new Error(MESHCORE_SETUP_ABORT_MESSAGE))).toBe(false);
    expect(isMeshcoreSetupAbortError(null)).toBe(false);
  });
});

describe('isMeshcoreTcpTransportDeadError', () => {
  it('matches main-process no-active-socket and IPC invoke wrappers', () => {
    expect(isMeshcoreTcpTransportDeadError('meshcore:tcp-write: no active socket')).toBe(true);
    expect(isMeshcoreTcpTransportDeadError(new Error('meshcore:tcp-write: no active socket'))).toBe(
      true,
    );
    expect(
      isMeshcoreTcpTransportDeadError(
        new Error(
          "Error invoking remote method 'meshcore:tcp-write': Error: meshcore:tcp-write: no active socket",
        ),
      ),
    ).toBe(true);
  });

  it('rejects unrelated errors', () => {
    expect(isMeshcoreTcpTransportDeadError(new Error('getChannels timed out'))).toBe(false);
    expect(isMeshcoreTcpTransportDeadError(null)).toBe(false);
  });
});

describe('rethrowMeshcoreSetupAbortFromTcpDead', () => {
  it('converts TCP-dead errors into setup AbortError', () => {
    expect(() => {
      rethrowMeshcoreSetupAbortFromTcpDead(new Error('meshcore:tcp-write: no active socket'));
    }).toThrow(DOMException);
    try {
      rethrowMeshcoreSetupAbortFromTcpDead(new Error('meshcore:tcp-write: no active socket'));
    } catch (e) {
      expect(isMeshcoreSetupAbortError(e)).toBe(true);
    }
  });

  it('leaves non-TCP errors alone', () => {
    expect(() => {
      rethrowMeshcoreSetupAbortFromTcpDead(new Error('other'));
    }).not.toThrow();
  });
});

describe('isMeshcoreRetryableBleErrorMessage', () => {
  it('treats WinRT unreachable-during-discovery as retryable', () => {
    expect(
      isMeshcoreRetryableBleErrorMessage('Device is unreachable while discovering services'),
    ).toBe(true);
  });

  it('retries a sidecar GATT connect_timeout once', () => {
    expect(isMeshcoreRetryableBleErrorMessage('connect_timeout: Timeout waiting for reply')).toBe(
      true,
    );
  });

  it('does not retry while the Bluetooth stack is latched unresponsive', () => {
    expect(
      isMeshcoreRetryableBleErrorMessage(
        'connect_timeout: connect timed out: Bluetooth stack unresponsive',
      ),
    ).toBe(false);
    expect(
      isMeshcoreRetryableBleErrorMessage(
        'connect_timeout: connect refused: Bluetooth stack unresponsive (1 earlier call(s) still stuck)',
      ),
    ).toBe(false);
    expect(isMeshcoreRetryableBleErrorMessage('Bluetooth stack unresponsive')).toBe(false);
  });

  it('does not treat vague unreachable wording without discovery context as retryable', () => {
    expect(isMeshcoreRetryableBleErrorMessage('Device is unreachable')).toBe(false);
  });

  it('does not treat unrelated adapter errors as GATT discovery flakes', () => {
    expect(isMeshcoreRetryableBleErrorMessage('Bluetooth adapter is not available')).toBe(false);
  });
});

describe('isBlePairingError', () => {
  it('treats in-app pairing authentication_failed as a pairing error', () => {
    expect(isBlePairingError({ code: 'authentication_failed' })).toBe(true);
    expect(isBlePairingError(new Error('authentication_failed: BlueZ rejected the PIN'))).toBe(
      true,
    );
    expect(isBlePairingError(new Error('pairing_required: not paired'))).toBe(true);
    expect(isBlePairingError(new Error('write_failed: boom'))).toBe(false);
  });
});
