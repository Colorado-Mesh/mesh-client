/**
 * @vitest-environment jsdom
 */
import { encodeQR } from 'qr';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  decodeQrFromBlob,
  decodeQrFromImageData,
  QR_DECODE_MAX_BYTES,
} from './decodeQrFromImageSource';

function fakeImageData(
  width: number,
  height: number,
  data?: Uint8ClampedArray<ArrayBuffer>,
): ImageData {
  return {
    data: data ?? new Uint8ClampedArray(width * height * 4),
    width,
    height,
    colorSpace: 'srgb',
  };
}

/** Render a real QR as RGBA pixels (`scale` px per module, 4-module quiet zone). */
function qrImageData(text: string, options: { inverted?: boolean } = {}): ImageData {
  const modules = encodeQR(text, 'raw', { ecc: 'medium', border: 4 });
  const scale = 6;
  const size = modules.length * scale;
  const data = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const dark = modules[Math.floor(y / scale)][Math.floor(x / scale)];
      const value = dark !== (options.inverted === true) ? 0 : 255;
      const i = (y * size + x) * 4;
      data[i] = value;
      data[i + 1] = value;
      data[i + 2] = value;
      data[i + 3] = 255;
    }
  }
  return fakeImageData(size, size, data);
}

describe('decodeQrFromImageData', () => {
  it('decodes a real QR code and trims the payload', () => {
    expect(decodeQrFromImageData(qrImageData('  lxm://contact/abcd  '))).toBe('lxm://contact/abcd');
  });

  it('decodes an inverted-polarity (light on dark) QR code', () => {
    expect(decodeQrFromImageData(qrImageData('meshcore://channel/add', { inverted: true }))).toBe(
      'meshcore://channel/add',
    );
  });

  it('returns null for blank and tiny frames instead of throwing', () => {
    expect(decodeQrFromImageData(fakeImageData(64, 64))).toBeNull();
    expect(decodeQrFromImageData(fakeImageData(1, 1))).toBeNull();
  });
});

describe('decodeQrFromBlob', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('rejects oversized blobs before decoding', async () => {
    const blob = { size: QR_DECODE_MAX_BYTES + 1 } as Blob;
    await expect(decodeQrFromBlob(blob)).rejects.toThrow('qr_image_too_large');
  });

  it('decodes via createImageBitmap and closes the bitmap', async () => {
    const close = vi.fn();
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue({ width: 4, height: 4, close }));
    const qr = qrImageData('ok');
    const getImageData = vi.fn().mockReturnValue(qr);
    const drawImage = vi.fn();
    const getContext = vi.fn().mockReturnValue({ drawImage, getImageData });
    vi.spyOn(document, 'createElement').mockReturnValue({
      width: 0,
      height: 0,
      getContext,
    } as unknown as HTMLCanvasElement);

    const text = await decodeQrFromBlob(
      new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }),
    );
    expect(text).toBe('ok');
    expect(close).toHaveBeenCalled();
  });
});
