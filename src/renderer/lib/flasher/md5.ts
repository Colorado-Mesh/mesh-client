import { md5 } from '@noble/hashes/legacy.js';

import { bytesToHex } from '@/shared/hexBytes';

/** MD5 digest as byte array (matches upstream rnode-flasher Utils.md5 on byte arrays). */
export function md5Bytes(data: number[] | Uint8Array): number[] {
  return Array.from(md5(data instanceof Uint8Array ? data : Uint8Array.from(data)));
}

/** MD5 hex digest of raw bytes (readFlash digest check; esptool-js writeFlash uses its own MD5). */
export function md5HexBytes(data: Uint8Array): string {
  return bytesToHex(md5(data));
}

/** MD5 of a Latin-1 binary string (legacy; prefer md5HexBytes for esptool-js ≥0.6). */
export function md5Latin1String(data: string): string {
  const bytes = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) {
    bytes[i] = data.charCodeAt(i) & 0xff;
  }
  return bytesToHex(md5(bytes));
}
