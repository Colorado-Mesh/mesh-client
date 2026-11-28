import { keyBackupBase64ToBytes, keyBackupBytesToBase64 } from '@/renderer/lib/keyBackupBytes';

export function byteArrayToJson(arr: Uint8Array): number[] {
  return Array.from(arr);
}

export function jsonToByteArray(value: unknown): Uint8Array | null {
  if (value instanceof Uint8Array) return value;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^[0-9a-fA-F]{32}$/.test(trimmed)) {
      const out = new Uint8Array(16);
      for (let i = 0; i < 16; i++) {
        out[i] = parseInt(trimmed.slice(i * 2, i * 2 + 2), 16);
      }
      return out;
    }
    try {
      const decoded = keyBackupBase64ToBytes(trimmed);
      return decoded.length > 0 ? decoded : null;
    } catch {
      // catch-no-log-ok invalid base64/hex for optional meshcore key fields
      return null;
    }
  }
  if (!Array.isArray(value)) return null;
  if (!value.every((b) => typeof b === 'number' && Number.isInteger(b) && b >= 0 && b <= 255)) {
    return null;
  }
  return Uint8Array.from(value);
}

export function parseMeshcorePublicKey(value: unknown): Uint8Array | null {
  const bytes = jsonToByteArray(value);
  return bytes?.length === 32 ? bytes : null;
}

export function secretToJson(secret: Uint8Array): string {
  return keyBackupBytesToBase64(secret);
}
