import { keyBackupBase64ToBytes, keyBackupBytesToBase64 } from '@/renderer/lib/keyBackupBytes';

export function byteArrayToJson(arr: Uint8Array): number[] {
  return Array.from(arr);
}

export function jsonToByteArray(value: unknown): Uint8Array | null {
  if (value instanceof Uint8Array) return value;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    // Hex only at the two key sizes the backup carries: 16-byte channel secrets (32 chars) and
    // 32-byte public keys (64 chars). Base64 of a valid key never matches these shapes.
    if (/^(?:[0-9a-fA-F]{32}|[0-9a-fA-F]{64})$/.test(trimmed)) {
      const length = trimmed.length / 2;
      const out = new Uint8Array(length);
      for (let i = 0; i < length; i++) {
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
