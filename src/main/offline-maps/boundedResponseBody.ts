import { sanitizeLogMessage } from '../log-service';

/**
 * Read a fetch Response body in chunks, cancelling as soon as the cumulative size exceeds
 * `maxBytes`. Returns `null` for empty, oversized, or unreadable bodies (no silent truncate).
 */
export async function readBoundedResponseBody(
  response: Response,
  maxBytes: number,
): Promise<Buffer | null> {
  const reader = response.body?.getReader();
  if (!reader) {
    const buf = Buffer.from(await response.arrayBuffer());
    if (buf.byteLength === 0 || buf.byteLength > maxBytes) return null;
    return buf;
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      total += value.length;
      if (total > maxBytes) {
        await reader.cancel().catch((e: unknown) => {
          console.debug(
            '[main/offline-maps/boundedResponseBody] catch:',
            sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
          );
        });
        return null;
      }
      chunks.push(value);
    }
  } catch {
    try {
      await reader.cancel();
    } catch (e: unknown) {
      console.debug(
        '[main/offline-maps/boundedResponseBody] catch:',
        sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );
    }
    return null;
  }
  if (total === 0) return null;
  return Buffer.concat(chunks, total);
}
