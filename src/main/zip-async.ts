import { type Zippable, zipSync } from 'fflate';

/**
 * Compress `entries` (flat path -> bytes) into a zip `Buffer`.
 * fflate's async `zip()` sends an entry of 160_000 bytes or more to a DOM Worker. Electron's
 * main process has no DOM Worker, and that path throws `u8 is not defined`. `zipSync` stays
 * on this thread. Callers still `await` the result.
 */
export function zipEntriesToBuffer(
  entries: Zippable,
  level: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 = 6,
): Promise<Buffer> {
  const data = zipSync(entries, { level });
  return Promise.resolve(Buffer.from(data.buffer, data.byteOffset, data.byteLength));
}
