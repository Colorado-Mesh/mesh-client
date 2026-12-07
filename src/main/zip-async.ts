import { zip, type Zippable } from 'fflate';

/**
 * Compress `entries` (flat path -> bytes) into a zip `Buffer` on a fflate worker thread, so large
 * exports (support bundles, wardrive, TAK packages) do not block the main-process event loop.
 * Rejects if compression fails; callers decide how to surface it.
 */
export function zipEntriesToBuffer(
  entries: Zippable,
  level: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 = 6,
): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    zip(entries, { level }, (err, data) => {
      if (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
        return;
      }
      resolve(Buffer.from(data.buffer, data.byteOffset, data.byteLength));
    });
  });
}
