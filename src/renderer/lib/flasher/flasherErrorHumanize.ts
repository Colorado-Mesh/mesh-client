import i18n from '@/renderer/lib/i18n';

/** Map flasher serial errors to user-facing i18n keys. */
export function humanizeFlasherError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);

  if (message === 'WEB_SERIAL_UNSUPPORTED') {
    return i18n.t('flasher.errors.webSerialUnsupported');
  }
  if (message === 'NOT_RNODE') {
    return i18n.t('flasher.errors.notRnode');
  }
  if (message === 'ESP32_SYNC_FAILED') {
    return i18n.t('flasher.errors.esp32SyncFailed');
  }
  if (
    message === 'Failed to connect with the device' ||
    message === 'Invalid custom reset sequence'
  ) {
    return i18n.t('flasher.errors.esp32SyncFailed');
  }
  if (message === 'FLASH_TRANSFER_TOO_SMALL') {
    return i18n.t('flasher.errors.flashTransferTooSmall');
  }
  if (message === 'RNODE_COMMAND_TIMEOUT') {
    return i18n.t('flasher.errors.rnodeCommandTimeout');
  }
  if (message === 'ESP32_FLASH_STALLED' || message === 'NRF52_DFU_STALLED') {
    return i18n.t('flasher.errors.esp32FlashStalled');
  }
  if (message === 'ESP32_CHIP_MISMATCH') {
    return i18n.t('flasher.errors.esp32ChipMismatch');
  }
  if (message === 'ESP32_IMAGE_EXCEEDS_FLASH') {
    return i18n.t('flasher.errors.imageExceedsFlash');
  }
  if (message === 'ESP32_FLASH_CANCELLED' || message === 'NRF52_DFU_CANCELLED') {
    return i18n.t('flasher.errors.flashCancelled');
  }
  if (message === 'ESP32_READ_STALLED') {
    return i18n.t('flasher.errors.esp32ReadStalled');
  }
  if (message === 'ESP32_READ_INCOMPLETE') {
    return i18n.t('flasher.errors.esp32ReadIncomplete');
  }
  if (message === 'ESP32_FLASH_SIZE_UNKNOWN') {
    return i18n.t('flasher.errors.esp32FlashSizeUnknown');
  }
  if (message === 'ESP32_FLASH_TOO_LARGE') {
    return i18n.t('flasher.errors.esp32FlashTooLarge');
  }
  if (message === 'ESP32_READ_VERIFY_FAILED') {
    return i18n.t('flasher.errors.esp32ReadVerifyFailed');
  }
  if (message === 'FLASHER_SERIAL_PORT_SELECTION_TIMEOUT') {
    return i18n.t('flasher.errors.portSelectionTimedOut');
  }
  if (message === 'FLASHER_SERIAL_PORT_SELECTION_CANCELLED') {
    return i18n.t('flasher.errors.portSelectionCancelled');
  }
  if (message === 'FLASHER_NO_SERIAL_PORTS') {
    return i18n.t('flasher.errors.noSerialPorts');
  }
  if (message === 'PROVISION_WIPE_REQUIRED') {
    return i18n.t('flasher.errors.provisionWipeRequired');
  }
  if (message === 'PROVISION_VERIFY_FAILED') {
    return i18n.t('flasher.errors.provisionVerifyFailed');
  }
  if (message.includes('MD5 of file does not match')) {
    return i18n.t('flasher.errors.flashMd5Mismatch');
  }
  if (message.toLowerCase().includes('already open')) {
    return i18n.t('flasher.errors.portInUse');
  }
  const lower = message.toLowerCase();
  if (
    lower.includes('failed to open serial port') ||
    lower.includes('access is denied') ||
    lower.includes('access denied') ||
    lower.includes('the device is in use') ||
    lower.includes('the device is not available') ||
    lower.includes('semaphore timeout')
  ) {
    return i18n.t('flasher.errors.portInUse');
  }

  return i18n.t('flasher.errors.generic', { message: i18n.t('flasher.errors.unknown') });
}
