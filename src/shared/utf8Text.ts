/**
 * UTF-8 helpers for text that crosses a MeshCore radio boundary.
 *
 * v1.19 firmware rejects a text payload unless it is valid UTF-8, contains no C0 control
 * characters other than tab, line feed and carriage return, and (for contact names) fits the
 * 32-byte field with a terminating NUL. C1 controls (U+0080–U+009F) are valid UTF-8 and are
 * accepted by the firmware, so they are left alone.
 */

const encoder = new TextEncoder();

/** Replace unpaired UTF-16 surrogates with U+FFFD so `TextEncoder` cannot emit invalid bytes. */
function toWellFormedFallback(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        // Slice keeps the pair intact without relying on indexed access being defined
        // under `noUncheckedIndexedAccess` (strict-shared typecheck).
        out += text.slice(i, i + 2);
        i++;
      } else {
        out += '\uFFFD';
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      out += '\uFFFD';
    } else {
      out += text[i];
    }
  }
  return out;
}

function isRejectedControl(code: number): boolean {
  return code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d;
}

/**
 * Make text safe for MeshCore v1.19 `isValidUtf8TextAndPadding`: drop C0 controls (except tab,
 * LF, CR) and normalize unpaired surrogates. Idempotent.
 */
export function sanitizeMeshcoreOutgoingText(text: string): string {
  const wellFormed = toWellFormedFallback(text);
  let out = '';
  for (const ch of wellFormed) {
    if (ch.length === 1 && isRejectedControl(ch.charCodeAt(0))) continue;
    out += ch;
  }
  return out;
}

/**
 * Truncate to at most `maxBytes` UTF-8 bytes without splitting a code point. Used for the
 * firmware's fixed name fields (contact names keep one byte for the terminating NUL).
 */
export function truncateUtf8Bytes(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return '';
  const wellFormed = toWellFormedFallback(text);
  if (encoder.encode(wellFormed).length <= maxBytes) return wellFormed;
  let out = '';
  let used = 0;
  for (const ch of wellFormed) {
    const bytes = encoder.encode(ch).length;
    if (used + bytes > maxBytes) break;
    out += ch;
    used += bytes;
  }
  return out;
}

/** Wire byte length, matching the firmware's frame budget. */
export function utf8ByteLength(text: string): number {
  return encoder.encode(text).length;
}
