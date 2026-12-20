import type { UpdateErrorPayload, UpdateManifestErrorCode } from '@/shared/updateManifestProtocol';

import { asAppTranslationKey } from './i18nKeys';
import type { Translate } from './translateTypes';

const ERROR_KEYS: Record<UpdateManifestErrorCode, string> = {
  MANIFEST_FETCH_FAILED: 'updateStatus.verificationErrors.unavailable',
  MANIFEST_INVALID: 'updateStatus.verificationErrors.blocked',
  MANIFEST_SIGNATURE_INVALID: 'updateStatus.verificationErrors.blocked',
  MANIFEST_TRUST_INVALID: 'updateStatus.verificationErrors.blocked',
  MANIFEST_EXPIRED: 'updateStatus.verificationErrors.expired',
  MANIFEST_ROLLBACK: 'updateStatus.verificationErrors.rollback',
  MANIFEST_STATE_UNREADABLE: 'updateStatus.verificationErrors.blocked',
  MANIFEST_STATE_PERSIST_FAILED: 'updateStatus.verificationErrors.blocked',
  UPDATE_NOT_VERIFIED: 'updateStatus.verificationErrors.blocked',
  UPDATE_VERSION_MISMATCH: 'updateStatus.verificationErrors.blocked',
  DOWNLOADED_FILE_UNVERIFIED: 'updateStatus.verificationErrors.blocked',
};

/** Renderer-side copy for typed update verification failures; legacy updater errors keep their message. */
export function resolveUpdateErrorMessage(t: Translate, info: UpdateErrorPayload): string {
  if (info.code) {
    return t(asAppTranslationKey(ERROR_KEYS[info.code]));
  }
  return info.message.trim() || t('updateStatus.updateError');
}
