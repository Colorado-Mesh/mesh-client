import { describe, expect, it } from 'vitest';

import type { UpdateManifestErrorCode } from '@/shared/updateManifestProtocol';

import type { Translate } from './translateTypes';
import { resolveUpdateErrorMessage } from './updateErrorMessage';

const keyEcho = ((key: string) => key) as Translate;

describe('resolveUpdateErrorMessage', () => {
  it.each<[UpdateManifestErrorCode, string]>([
    ['MANIFEST_FETCH_FAILED', 'updateStatus.verificationErrors.unavailable'],
    ['MANIFEST_EXPIRED', 'updateStatus.verificationErrors.expired'],
    ['MANIFEST_ROLLBACK', 'updateStatus.verificationErrors.rollback'],
    ['MANIFEST_INVALID', 'updateStatus.verificationErrors.blocked'],
    ['MANIFEST_SIGNATURE_INVALID', 'updateStatus.verificationErrors.blocked'],
    ['MANIFEST_TRUST_INVALID', 'updateStatus.verificationErrors.blocked'],
    ['MANIFEST_STATE_UNREADABLE', 'updateStatus.verificationErrors.blocked'],
    ['MANIFEST_STATE_PERSIST_FAILED', 'updateStatus.verificationErrors.blocked'],
    ['UPDATE_NOT_VERIFIED', 'updateStatus.verificationErrors.blocked'],
    ['UPDATE_VERSION_MISMATCH', 'updateStatus.verificationErrors.blocked'],
    ['DOWNLOADED_FILE_UNVERIFIED', 'updateStatus.verificationErrors.blocked'],
  ])('maps %s to localized copy', (code, expectedKey) => {
    expect(resolveUpdateErrorMessage(keyEcho, { message: 'raw', code })).toBe(expectedKey);
  });

  it('keeps legacy updater messages when no verification code is present', () => {
    expect(resolveUpdateErrorMessage(keyEcho, { message: 'disk full' })).toBe('disk full');
    expect(resolveUpdateErrorMessage(keyEcho, { message: '   ' })).toBe('updateStatus.updateError');
  });
});
