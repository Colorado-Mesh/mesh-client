import { keyBackupBase64ToBytes, keyBackupBytesToBase64 } from './keyBackupBytes';

/** Base64 helpers shared by Security / Admin key fields (same codec as key backup). */
export const bytesToBase64 = keyBackupBytesToBase64;
export const base64ToBytes = keyBackupBase64ToBytes;

export function isValidBase64Key(b64: string): boolean {
  try {
    const bytes = base64ToBytes(b64);
    return bytes.length === 32;
  } catch (e: unknown) {
    console.debug('[renderer/lib/securityKeyBytes] catch:', e);
    return false;
  }
}
