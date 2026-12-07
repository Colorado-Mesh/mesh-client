import { decodeQR } from 'qr/decode.js';

/** Reject blobs larger than this before decode (compressed image bomb guard). */
export const QR_DECODE_MAX_BYTES = 12 * 1024 * 1024;

/** Cap decoded bitmap dimensions before getImageData. */
const QR_DECODE_MAX_DIMENSION = 2048;

/** `decodeQR` throws (not returns null) when a frame holds no readable QR; treat that as "none". */
function tryDecodeRgba(width: number, height: number, data: Uint8ClampedArray): string | null {
  try {
    return decodeQR({ width, height, data }).trim() || null;
  } catch {
    // catch-no-log-ok expected on every camera frame without a QR code; logging would flood.
    return null;
  }
}

/** Copy of an RGBA buffer with R, G and B inverted (alpha untouched) for light-on-dark codes. */
function invertRgb(data: Uint8ClampedArray): Uint8ClampedArray {
  const inverted = new Uint8ClampedArray(data.length);
  for (let i = 0; i + 3 < data.length; i += 4) {
    inverted[i] = 255 - data[i];
    inverted[i + 1] = 255 - data[i + 1];
    inverted[i + 2] = 255 - data[i + 2];
    inverted[i + 3] = data[i + 3]!;
  }
  return inverted;
}

/**
 * Decode a QR payload from ImageData (canvas / video frame).
 * Returns null when no code is found (expected while scanning). Tries the frame as-is, then an
 * RGB-inverted copy so dark-mode / inverted-polarity codes still scan.
 */
export function decodeQrFromImageData(imageData: ImageData): string | null {
  const { width, height, data } = imageData;
  return tryDecodeRgba(width, height, data) ?? tryDecodeRgba(width, height, invertRgb(data));
}

function assertDecodableBlob(blob: Blob): void {
  if (blob.size > QR_DECODE_MAX_BYTES) {
    throw new Error('qr_image_too_large');
  }
}

/** Draw a File/Blob image onto a canvas and decode the first QR found. */
export async function decodeQrFromBlob(blob: Blob): Promise<string | null> {
  assertDecodableBlob(blob);
  const bitmap = await createImageBitmap(blob);
  try {
    const scale = Math.min(1, QR_DECODE_MAX_DIMENSION / Math.max(bitmap.width, bitmap.height, 1));
    const width = Math.max(1, Math.floor(bitmap.width * scale));
    const height = Math.max(1, Math.floor(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0, width, height);
    return decodeQrFromImageData(ctx.getImageData(0, 0, width, height));
  } finally {
    bitmap.close();
  }
}

export async function decodeQrFromFile(file: File): Promise<string | null> {
  return decodeQrFromBlob(file);
}
